// SPEC-SEC-01 §2.3 & §4.1 — Tenant isolation, RBAC permission, and MFA step-up guards.
// Cross-tenant => 404 NOT_FOUND (no IDOR oracle); in-tenant missing perm => 403 FORBIDDEN.

import { z } from "zod";
import { getBatchPort } from "@/db";
import type { DbBatchPort } from "@/db/batch";
import { AppError, getEnv } from "@/modules/core-runtime";
import { getAuth } from "./auth";
import {
  canManageRole,
  hasPermission,
  type FintechPermission,
  type FintechRole,
} from "./permissions";

const uuidSchema = z.uuid();

export interface SessionContext {
  sessionId: string;
  userId: string;
  name: string;
  twoFactorEnabled: boolean;
  lastStepUpAtMs: number | null;
  revokedAtMs: number | null;
}

export interface MembershipLookup {
  membershipId: string;
  tenantId: string;
  role: FintechRole;
  status: "active" | "suspended";
}

export interface FintechActor extends SessionContext {
  tenantId: string;
  membershipId: string;
  role: FintechRole;
}

export interface GuardDeps {
  resolveSession: (headers: Headers) => Promise<SessionContext | null>;
  resolveMembership: (
    userId: string,
    tenantId: string,
  ) => Promise<MembershipLookup | null>;
}

async function defaultResolveSession(
  headers: Headers,
  batch: DbBatchPort = getBatchPort(),
): Promise<SessionContext | null> {
  const result = await getAuth().api.getSession({ headers });
  if (!result?.session || !result?.user) {
    return null;
  }

  const secRow = await batch.queryFirst<{
    two_factor_enabled: number | null;
    last_step_up_at: number | null;
    revoked_at: number | null;
  }>(
    `SELECT u."two_factor_enabled",
            COALESCE(sm."last_step_up_at", us."last_step_up_at") AS "last_step_up_at",
            sm."revoked_at"
     FROM "user" u
     LEFT JOIN "user_security_state" us ON us."user_id" = u."id"
     LEFT JOIN "session_security_meta" sm ON sm."session_id" = ?
     WHERE u."id" = ?
     LIMIT 1`,
    [result.session.id, result.user.id],
  );

  if (secRow?.revoked_at !== null && secRow?.revoked_at !== undefined) {
    return null;
  }

  return {
    sessionId: result.session.id,
    userId: result.user.id,
    name: result.user.name,
    twoFactorEnabled: Boolean(secRow?.two_factor_enabled),
    lastStepUpAtMs: secRow?.last_step_up_at ?? null,
    revokedAtMs: secRow?.revoked_at ?? null,
  };
}

async function defaultResolveMembership(
  userId: string,
  tenantId: string,
  batch: DbBatchPort = getBatchPort(),
): Promise<MembershipLookup | null> {
  const row = await batch.queryFirst<{
    id: string;
    tenant_id: string;
    role: FintechRole;
    status: "active" | "suspended";
  }>(
    `SELECT "id", "tenant_id", "role", "status"
     FROM "memberships"
     WHERE "user_id" = ? AND "tenant_id" = ? AND "status" = 'active'
     LIMIT 1`,
    [userId, tenantId],
  );
  if (!row) {
    return null;
  }
  return {
    membershipId: row.id,
    tenantId: row.tenant_id,
    role: row.role,
    status: row.status,
  };
}

const defaultDeps: GuardDeps = {
  resolveSession: (headers) => defaultResolveSession(headers),
  resolveMembership: (userId, tenantId) =>
    defaultResolveMembership(userId, tenantId),
};

export async function requireSession(
  req: { headers: Headers },
  deps: Pick<GuardDeps, "resolveSession"> = defaultDeps,
): Promise<SessionContext> {
  const session = await deps.resolveSession(req.headers);
  if (!session || session.revokedAtMs !== null) {
    throw new AppError("UNAUTHENTICATED", "Authentication required");
  }
  return session;
}

/**
 * Enforces authenticated tenant membership. Non-member / cross-tenant UUIDs
 * return 404 NOT_FOUND to prevent tenant/resource enumeration (IDOR oracle).
 */
export async function requireTenantActor(
  req: { headers: Headers },
  rawTenantId: string,
  deps: GuardDeps = defaultDeps,
): Promise<FintechActor> {
  const session = await requireSession(req, deps);
  const parsed = uuidSchema.safeParse(rawTenantId);
  if (!parsed.success) {
    throw new AppError("NOT_FOUND", "Workspace not found");
  }
  const membership = await deps.resolveMembership(session.userId, parsed.data);
  if (!membership || membership.status !== "active") {
    throw new AppError("NOT_FOUND", "Workspace not found");
  }
  return {
    ...session,
    tenantId: membership.tenantId,
    membershipId: membership.membershipId,
    role: membership.role,
  };
}

export function requirePermission(
  actor: FintechActor,
  permission: FintechPermission,
): void {
  if (!hasPermission(actor.role, permission)) {
    throw new AppError(
      "FORBIDDEN",
      `Missing required permission: ${permission}`,
    );
  }
}

export function requireRoleManagement(
  actor: FintechActor,
  targetRole: FintechRole,
): void {
  if (!canManageRole(actor.role, targetRole)) {
    throw new AppError(
      "FORBIDDEN",
      "You cannot manage a member with this role",
    );
  }
}

export interface StepUpOptions {
  maxAgeSeconds?: number; // default 300s (5 minutes)
  mfaEnforced?: boolean; // defaults to getEnv().MFA_ENFORCED
  nowMs?: number;
}

/**
 * Enforces MFA enrollment (when `mfaEnforced` is true — mandatory in F4 prod)
 * and recent step-up verification within `maxAgeSeconds` for sensitive mutations.
 */
export function requireRecentAuth(
  actor: FintechActor,
  options: StepUpOptions = {},
): void {
  const maxAgeMs = (options.maxAgeSeconds ?? 300) * 1000;
  const nowMs = options.nowMs ?? Date.now();
  const mfaEnforced = options.mfaEnforced ?? getEnv().MFA_ENFORCED;

  if (mfaEnforced && !actor.twoFactorEnabled) {
    throw new AppError(
      "FORBIDDEN",
      "MFA_ENROLLMENT_REQUIRED: Two-factor authentication must be enabled for this action",
    );
  }

  if (mfaEnforced || actor.twoFactorEnabled) {
    if (
      actor.lastStepUpAtMs === null ||
      nowMs - actor.lastStepUpAtMs > maxAgeMs
    ) {
      throw new AppError(
        "FORBIDDEN",
        "STEP_UP_REQUIRED: Please re-verify with MFA to continue",
      );
    }
  }
}
