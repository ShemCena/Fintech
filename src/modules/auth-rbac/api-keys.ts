// SPEC-SEC-01 §5 — Scoped INTEGRATION API keys (`aa_int_<8hex>_<base64url>`).
// Plaintext returned strictly once on creation; stored as unique SHA-256 hash only.

import { z } from "zod";
import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import {
  generateOpaqueToken,
  generateRandomHex,
  sha256Hex,
  timingSafeEqualHex,
} from "@/lib/crypto";
import { AppError } from "@/modules/core-runtime";

export const FINTECH_API_KEY_SCOPES = [
  "fintech:accounts.read",
  "fintech:onboarding.create",
  "fintech:transfers.read",
  "fintech:recon.read",
] as const;

export type FintechApiKeyScope = (typeof FINTECH_API_KEY_SCOPES)[number];

const SCOPE_SET = new Set<string>(FINTECH_API_KEY_SCOPES);

export const createApiKeySchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    scopes: z
      .array(z.string())
      .min(1, "At least one scope is required")
      .max(8)
      .superRefine((scopes, ctx) => {
        const seen = new Set<string>();
        for (const scope of scopes) {
          if (scope === "*" || !SCOPE_SET.has(scope)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Forbidden or unknown INTEGRATION scope: ${scope}`,
            });
          }
          if (seen.has(scope)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Duplicate scope: ${scope}`,
            });
          }
          seen.add(scope);
        }
      }),
    expiresInDays: z.number().int().min(1).max(365).optional(),
  })
  .strict();

export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;

export const API_KEY_TOKEN_RE = /^aa_int_([0-9a-f]{8})_([A-Za-z0-9_-]{32,})$/;
const LAST_USED_THROTTLE_MS = 60_000;

export interface GeneratedApiKey {
  id: string;
  plaintextToken: string;
  keyPrefix: string; // "aa_int_<8hex>"
  keyHash: string; // 64-char SHA-256 hex
  scopes: FintechApiKeyScope[];
  expiresAtMs: number | null;
}

export async function generateApiKeyMaterial(
  input: CreateApiKeyInput,
  nowMs = Date.now(),
): Promise<GeneratedApiKey> {
  const parsed = createApiKeySchema.parse(input);
  const shortHex = generateRandomHex(4);
  const keyPrefix = `aa_int_${shortHex}`;
  const secretPart = generateOpaqueToken(32);
  const plaintextToken = `${keyPrefix}_${secretPart}`;
  const keyHash = await sha256Hex(plaintextToken);
  const expiresAtMs =
    typeof parsed.expiresInDays === "number"
      ? nowMs + parsed.expiresInDays * 86_400_000
      : null;

  return {
    id: crypto.randomUUID(),
    plaintextToken,
    keyPrefix,
    keyHash,
    scopes: parsed.scopes as FintechApiKeyScope[],
    expiresAtMs,
  };
}

export interface ApiKeyDbRow {
  id: string;
  tenant_id: string;
  key_prefix: string;
  key_hash: string;
  scopes_json: string;
  expires_at: number | null;
  last_used_at: number | null;
  revoked_at: number | null;
}

export interface VerifiedApiKeyActor {
  keyId: string;
  tenantId: string;
  keyPrefix: string;
  role: "INTEGRATION";
  scopes: ReadonlySet<FintechApiKeyScope>;
}

export function buildCreateApiKeyStatement(params: {
  material: GeneratedApiKey;
  tenantId: string;
  name: string;
  createdByUserId: string;
  nowMs?: number;
}): BatchableStatement {
  const nowMs = params.nowMs ?? Date.now();
  return {
    sql: `INSERT INTO "api_keys" (
            "id", "tenant_id", "name", "key_prefix", "key_hash",
            "scopes_json", "expires_at", "created_by_user_id", "created_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      params.material.id,
      params.tenantId,
      params.name,
      params.material.keyPrefix,
      params.material.keyHash,
      JSON.stringify(params.material.scopes),
      params.material.expiresAtMs,
      params.createdByUserId,
      nowMs,
    ],
  };
}

export function buildRevokeApiKeyStatement(params: {
  tenantId: string;
  keyId: string;
  nowMs?: number;
}): BatchableStatement {
  const nowMs = params.nowMs ?? Date.now();
  return {
    sql: `UPDATE "api_keys"
          SET "revoked_at" = ?
          WHERE "id" = ? AND "tenant_id" = ? AND "revoked_at" IS NULL`,
    params: [nowMs, params.keyId, params.tenantId],
  };
}

export function parseBearerApiKey(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  const token = match?.[1] ?? null;
  if (!token || !API_KEY_TOKEN_RE.test(token)) {
    return null;
  }
  return token;
}

export async function verifyIntegrationApiKey(params: {
  batch: DbBatchPort;
  authHeader: string | null;
  requiredScope?: FintechApiKeyScope;
  nowMs?: number;
}): Promise<VerifiedApiKeyActor> {
  const nowMs = params.nowMs ?? Date.now();
  const token = parseBearerApiKey(params.authHeader);
  if (!token) {
    throw new AppError("UNAUTHENTICATED", "Valid INTEGRATION API key required");
  }

  const computedHash = await sha256Hex(token);
  const row = await params.batch.queryFirst<ApiKeyDbRow>(
    `SELECT "id", "tenant_id", "key_prefix", "key_hash", "scopes_json",
            "expires_at", "last_used_at", "revoked_at"
     FROM "api_keys"
     WHERE "key_hash" = ?
     LIMIT 1`,
    [computedHash],
  );

  if (!row || !timingSafeEqualHex(row.key_hash, computedHash)) {
    throw new AppError("UNAUTHENTICATED", "Invalid API key");
  }
  if (row.revoked_at !== null) {
    throw new AppError("UNAUTHENTICATED", "API key has been revoked");
  }
  if (row.expires_at !== null && row.expires_at <= nowMs) {
    throw new AppError("UNAUTHENTICATED", "API key has expired");
  }

  let parsedScopes: string[] = [];
  try {
    const raw: unknown = JSON.parse(row.scopes_json);
    if (Array.isArray(raw)) {
      parsedScopes = raw.filter(
        (s): s is string => typeof s === "string" && SCOPE_SET.has(s),
      );
    }
  } catch {
    throw new AppError("UNAUTHENTICATED", "Corrupted API key scope record");
  }

  const scopes = new Set<FintechApiKeyScope>(parsedScopes as FintechApiKeyScope[]);
  if (params.requiredScope && !scopes.has(params.requiredScope)) {
    throw new AppError(
      "FORBIDDEN",
      `API key lacks required scope: ${params.requiredScope}`,
    );
  }

  // Throttle last_used_at writes to avoid D1 write amplification.
  if (
    row.last_used_at === null ||
    nowMs - row.last_used_at >= LAST_USED_THROTTLE_MS
  ) {
    await params.batch.executeBatch([
      {
        sql: `UPDATE "api_keys" SET "last_used_at" = ? WHERE "id" = ?`,
        params: [nowMs, row.id],
      },
    ]);
  }

  return {
    keyId: row.id,
    tenantId: row.tenant_id,
    keyPrefix: row.key_prefix,
    role: "INTEGRATION",
    scopes,
  };
}
