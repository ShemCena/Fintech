// SPEC-SEC-01 §2 — Fintech 7-role RBAC permission matrix & hierarchy checks.

export const FINTECH_ROLES = [
  "OWNER",
  "ADMIN",
  "FINANCE",
  "COMPLIANCE",
  "OPS",
  "VIEWER",
  "INTEGRATION",
] as const;

export type FintechRole = (typeof FINTECH_ROLES)[number];

export const FINTECH_PERMISSIONS = [
  "workspace:read",
  "workspace:update",
  "member:read",
  "member:manage",
  "audit:read",
  "account:read",
  "account:write",
  "account:freeze",
  "ledger:read",
  "ledger:post_adjustment",
  "ledger:reverse",
  "transfer:read",
  "transfer:draft",
  "transfer:initiate",
  "transfer:approve",
  "transfer:cancel",
  "limit:read",
  "limit:manage",
  "kyb:read",
  "kyb:review",
  "recon:read",
  "recon:run",
  "recon:resolve",
  "integration:read",
  "integration:manage",
  "integration:retry",
] as const;

export type FintechPermission = (typeof FINTECH_PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<
  FintechRole,
  ReadonlySet<FintechPermission>
> = {
  OWNER: new Set<FintechPermission>(FINTECH_PERMISSIONS),
  ADMIN: new Set<FintechPermission>(FINTECH_PERMISSIONS),
  FINANCE: new Set<FintechPermission>([
    "workspace:read",
    "member:read",
    "audit:read",
    "account:read",
    "account:write",
    "ledger:read",
    "ledger:post_adjustment",
    "ledger:reverse",
    "transfer:read",
    "transfer:draft",
    "transfer:initiate",
    "transfer:approve",
    "transfer:cancel",
    "limit:read",
    "kyb:read",
    "recon:read",
    "recon:run",
    "recon:resolve",
    "integration:read",
    "integration:retry",
  ]),
  COMPLIANCE: new Set<FintechPermission>([
    "workspace:read",
    "member:read",
    "audit:read",
    "account:read",
    "account:freeze",
    "ledger:read",
    "transfer:read",
    "transfer:approve",
    "limit:read",
    "kyb:read",
    "kyb:review",
    "recon:read",
  ]),
  OPS: new Set<FintechPermission>([
    "workspace:read",
    "member:read",
    "audit:read",
    "account:read",
    "ledger:read",
    "transfer:read",
    "transfer:draft",
    "transfer:initiate",
    "transfer:cancel",
    "limit:read",
    "kyb:read",
    "recon:read",
    "integration:read",
    "integration:retry",
  ]),
  VIEWER: new Set<FintechPermission>([
    "workspace:read",
    "member:read",
    "account:read",
    "ledger:read",
    "transfer:read",
    "kyb:read",
  ]),
  // Machine-only role: human permissions NEVER granted; checked strictly via API key scopes.
  INTEGRATION: new Set<FintechPermission>([]),
};

export function hasPermission(
  role: FintechRole,
  permission: FintechPermission,
): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

/**
 * Privilege hierarchy:
 * - Only OWNER and ADMIN may manage members.
 * - ADMIN may never invite, promote, modify, suspend, or remove an OWNER.
 */
export function canManageRole(
  actorRole: FintechRole,
  targetRole: FintechRole,
): boolean {
  if (actorRole === "OWNER") {
    return true;
  }
  if (actorRole === "ADMIN") {
    return targetRole !== "OWNER";
  }
  return false;
}
