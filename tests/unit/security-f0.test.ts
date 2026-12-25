import { describe, expect, it } from "vitest";
import {
  bytesToHex,
  hmacSha256Hex,
  randomBytes,
  sha256Hex,
  timingSafeEqualHex,
  verifyWebhookSignature,
} from "@/lib/crypto";
import {
  assertAllowedOutboundUrl,
  buildCrmFinancialDeepLink,
  buildFintechAccountDeepLink,
  computeWebhookRetryDelayMs,
  isPrivateOrReservedIp,
  isRetryableWebhookStatus,
  safeRedirectPath,
  UnsafeEgressError,
} from "@/lib/egress";
import { isSensitiveAuditKey, REDACTED, redactAuditDiff, redactStringValue } from "@/lib/redactor";
import {
  createStaticKeyProvider,
  generateWebhookSigningSecret,
  openSecret,
  sealSecret,
  SecretDecryptError,
} from "@/lib/secret-box";
import {
  buildCreateApiKeyStatement,
  buildRevokeApiKeyStatement,
  canManageRole,
  createApiKeySchema,
  generateApiKeyMaterial,
  hasPermission,
  requirePermission,
  requireRecentAuth,
  requireRoleManagement,
  requireTenantActor,
  verifyIntegrationApiKey,
  type FintechActor,
} from "@/modules/auth-rbac";
import { buildAuditInsertStatement } from "@/modules/audit-compliance";
import {
  buildIdempotencyInsertStatement,
  hashIdempotencyPayload,
  lookupIdempotencyKey,
} from "@/modules/idempotency";
import type { BatchableStatement, BatchResultItem, DbBatchPort } from "@/db/batch";
import { createNodeSqliteAdapter } from "@/db/adapters/node-sqlite";
import fs from "node:fs";
import path from "node:path";

const KEK_V1 = bytesToHex(randomBytes(32));
const KEK_V2 = bytesToHex(randomBytes(32));
const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const ENDPOINT_A = "33333333-3333-4333-8333-333333333333";
const USER_A = "44444444-4444-4444-8444-444444444444";

function makeMigratedMemoryPort(): { port: DbBatchPort; close: () => void } {
  const adapter = createNodeSqliteAdapter(":memory:");
  const migrationPath = path.resolve(
    process.cwd(),
    "src/db/migrations/0000_f0_f1_core.sql",
  );
  if (fs.existsSync(migrationPath)) {
    const sqlText = fs.readFileSync(migrationPath, "utf8");
    adapter.client.exec(sqlText);
  }
  return { port: adapter.port, close: () => adapter.close() };
}

function makeFakeBatch(firstRow: unknown = null): {
  batch: DbBatchPort;
  executed: BatchableStatement[];
} {
  const executed: BatchableStatement[] = [];
  const batch: DbBatchPort = {
    driver: "node-sqlite",
    async executeBatch(stmts): Promise<readonly BatchResultItem[]> {
      executed.push(...stmts);
      return stmts.map(() => ({ changes: 1, lastInsertRowid: 1 }));
    },
    async queryAll<T>(): Promise<T[]> {
      return [];
    },
    async queryFirst<T>(): Promise<T | null> {
      return firstRow as T | null;
    },
  };
  return { batch, executed };
}

function makeActor(overrides: Partial<FintechActor> = {}): FintechActor {
  return {
    sessionId: "sess-1",
    userId: USER_A,
    name: "Test User",
    tenantId: TENANT_A,
    membershipId: "mem-1",
    role: "FINANCE",
    twoFactorEnabled: false,
    lastStepUpAtMs: null,
    revokedAtMs: null,
    ...overrides,
  };
}

describe("SPEC-SEC-01 — RBAC, Tenant Isolation, MFA Step-Up & Scoped API Keys", () => {
  it("SEC01-T1: cross-tenant membership lookup returns 404 NOT_FOUND (no IDOR oracle)", async () => {
    const req = { headers: new Headers() };
    const deps = {
      resolveSession: async () => ({
        sessionId: "s1",
        userId: USER_A,
        name: "Alice",
        twoFactorEnabled: true,
        lastStepUpAtMs: Date.now(),
        revokedAtMs: null,
      }),
      resolveMembership: async (_u: string, tenantId: string) =>
        tenantId === TENANT_A
          ? {
              membershipId: "m1",
              tenantId: TENANT_A,
              role: "FINANCE" as const,
              status: "active" as const,
            }
          : null,
    };

    const okActor = await requireTenantActor(req, TENANT_A, deps);
    expect(okActor.tenantId).toBe(TENANT_A);

    await expect(requireTenantActor(req, TENANT_B, deps)).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });
    await expect(
      requireTenantActor(req, "not-a-uuid", deps),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });
  });

  it("SEC01-T2: enforces 7-role RBAC permissions & ADMIN cannot manage OWNER", () => {
    expect(hasPermission("OWNER", "integration:manage")).toBe(true);
    expect(hasPermission("ADMIN", "integration:manage")).toBe(true);
    expect(hasPermission("FINANCE", "ledger:reverse")).toBe(true);
    expect(hasPermission("FINANCE", "integration:retry")).toBe(true);
    expect(hasPermission("FINANCE", "integration:manage")).toBe(false);
    expect(hasPermission("COMPLIANCE", "kyb:review")).toBe(true);
    expect(hasPermission("COMPLIANCE", "ledger:reverse")).toBe(false);
    expect(hasPermission("OPS", "transfer:initiate")).toBe(true);
    expect(hasPermission("OPS", "transfer:approve")).toBe(false);
    expect(hasPermission("VIEWER", "ledger:read")).toBe(true);
    expect(hasPermission("VIEWER", "transfer:draft")).toBe(false);
    expect(hasPermission("INTEGRATION", "workspace:read")).toBe(false);

    expect(canManageRole("OWNER", "OWNER")).toBe(true);
    expect(canManageRole("ADMIN", "OWNER")).toBe(false);
    expect(canManageRole("ADMIN", "FINANCE")).toBe(true);
    expect(canManageRole("FINANCE", "VIEWER")).toBe(false);

    expect(() =>
      requirePermission(makeActor({ role: "VIEWER" }), "transfer:approve"),
    ).toThrowError(/Missing required permission/);
    expect(() =>
      requireRoleManagement(makeActor({ role: "ADMIN" }), "OWNER"),
    ).toThrowError(/cannot manage/);
  });

  it("SEC01-T4: scoped INTEGRATION API keys reject wildcards/admin scopes & handle revoke/expiry", async () => {
    expect(() =>
      createApiKeySchema.parse({ name: "Bad", scopes: ["*"] }),
    ).toThrow();
    expect(() =>
      createApiKeySchema.parse({ name: "Bad", scopes: ["transfer:approve"] }),
    ).toThrow();
    expect(() =>
      createApiKeySchema.parse({
        name: "Dup",
        scopes: ["fintech:accounts.read", "fintech:accounts.read"],
      }),
    ).toThrow();

    const nowMs = Date.now();
    const material = await generateApiKeyMaterial(
      {
        name: "CRM Sync Key",
        scopes: ["fintech:accounts.read", "fintech:onboarding.create"],
        expiresInDays: 30,
      },
      nowMs,
    );
    expect(material.plaintextToken).toMatch(/^aa_int_[0-9a-f]{8}_[A-Za-z0-9_-]{32,}$/);
    expect(material.keyPrefix).toMatch(/^aa_int_[0-9a-f]{8}$/);
    expect(material.keyHash).toHaveLength(64);
    expect(material.keyHash).not.toContain(material.plaintextToken);

    const createStmt = buildCreateApiKeyStatement({
      material,
      tenantId: TENANT_A,
      name: "CRM Sync Key",
      createdByUserId: USER_A,
      nowMs,
    });
    expect(JSON.stringify(createStmt.params)).not.toContain(material.plaintextToken);

    const activeRow = {
      id: material.id,
      tenant_id: TENANT_A,
      key_prefix: material.keyPrefix,
      key_hash: material.keyHash,
      scopes_json: JSON.stringify(material.scopes),
      expires_at: material.expiresAtMs,
      last_used_at: nowMs,
      revoked_at: null,
    };
    const { batch } = makeFakeBatch(activeRow);
    const actor = await verifyIntegrationApiKey({
      batch,
      authHeader: `Bearer ${material.plaintextToken}`,
      requiredScope: "fintech:accounts.read",
      nowMs,
    });
    expect(actor.role).toBe("INTEGRATION");
    expect(actor.tenantId).toBe(TENANT_A);

    // Missing scope => 403
    await expect(
      verifyIntegrationApiKey({
        batch,
        authHeader: `Bearer ${material.plaintextToken}`,
        requiredScope: "fintech:recon.read",
        nowMs,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    // Revoked => 401
    const revoked = makeFakeBatch({ ...activeRow, revoked_at: nowMs });
    await expect(
      verifyIntegrationApiKey({
        batch: revoked.batch,
        authHeader: `Bearer ${material.plaintextToken}`,
        nowMs,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED", status: 401 });

    // Expired => 401
    const expired = makeFakeBatch({ ...activeRow, expires_at: nowMs - 1 });
    await expect(
      verifyIntegrationApiKey({
        batch: expired.batch,
        authHeader: `Bearer ${material.plaintextToken}`,
        nowMs,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED", status: 401 });

    const revokeStmt = buildRevokeApiKeyStatement({
      tenantId: TENANT_A,
      keyId: material.id,
      nowMs,
    });
    expect(revokeStmt.sql).toMatch(/UPDATE "api_keys"/);
  });

  it("SEC01-T5: requireRecentAuth enforces MFA enrollment & 300s step-up window", () => {
    const nowMs = 1_700_000_000_000;
    // Sandboxunenrolled passes when mfaEnforced=false
    expect(() =>
      requireRecentAuth(
        makeActor({ twoFactorEnabled: false, lastStepUpAtMs: null }),
        { mfaEnforced: false, nowMs },
      ),
    ).not.toThrow();

    // F4 enforced fails when unenrolled
    expect(() =>
      requireRecentAuth(
        makeActor({ twoFactorEnabled: false, lastStepUpAtMs: null }),
        { mfaEnforced: true, nowMs },
      ),
    ).toThrowError(/MFA_ENROLLMENT_REQUIRED/);

    // Enrolled but stale step-up (> 300s) fails even in sandbox
    expect(() =>
      requireRecentAuth(
        makeActor({ twoFactorEnabled: true, lastStepUpAtMs: nowMs - 301_000 }),
        { mfaEnforced: false, nowMs },
      ),
    ).toThrowError(/STEP_UP_REQUIRED/);

    // Enrolled & fresh step-up passes
    expect(() =>
      requireRecentAuth(
        makeActor({ twoFactorEnabled: true, lastStepUpAtMs: nowMs - 60_000 }),
        { mfaEnforced: true, nowMs },
      ),
    ).not.toThrow();
  });

  it("SEC01-T6: safeRedirectPath blocks open redirects & deep-link builders enforce UUID + HTTPS", () => {
    expect(safeRedirectPath("/accounts/123")).toBe("/accounts/123");
    expect(safeRedirectPath("//evil.com")).toBe("/");
    expect(safeRedirectPath("/\\evil.com")).toBe("/");
    expect(safeRedirectPath("https://evil.com")).toBe("/");
    expect(safeRedirectPath("javascript:alert(1)")).toBe("/");

    const ftLink = buildFintechAccountDeepLink({
      fintechAppUrl: "https://fintech.example.com",
      externalAccountId: TENANT_A,
      crmEntity: "company",
      crmId: TENANT_B,
    });
    expect(ftLink).toBe(
      `https://fintech.example.com/accounts/${TENANT_A}?tab=ledger&ref=crm%3Acompany%3A${TENANT_B}`,
    );

    const crmLink = buildCrmFinancialDeepLink({
      crmAppUrl: "https://crm.example.com",
      crmEntity: "deal",
      crmId: TENANT_B,
    });
    expect(crmLink).toBe(
      `https://crm.example.com/deals/${TENANT_B}?tab=financial`,
    );

    expect(() =>
      buildFintechAccountDeepLink({
        fintechAppUrl: "https://fintech.example.com",
        externalAccountId: "bad-id",
        crmEntity: "company",
        crmId: TENANT_B,
      }),
    ).toThrow(UnsafeEgressError);
  });
});

describe("SPEC-SEC-02 — Crypto, SecretBox AAD, HMAC, Egress SSRF & Redaction", () => {
  it("SEC02-T1/T2: AES-256-GCM SecretBox binds AAD and rejects tampered ciphertext", async () => {
    const provider = createStaticKeyProvider({ 1: KEK_V1, 2: KEK_V2 });
    const { plaintext, prefix } = generateWebhookSigningSecret();
    expect(prefix).toMatch(/^whsec_/);

    const ctxA = { tenantId: TENANT_A, endpointId: ENDPOINT_A, keyVersion: 1 };
    const ctxWrongTenant = { tenantId: TENANT_B, endpointId: ENDPOINT_A, keyVersion: 1 };
    const ctxWrongEndpoint = { tenantId: TENANT_A, endpointId: TENANT_B, keyVersion: 1 };

    const sealed = await sealSecret(plaintext, ctxA, provider);
    expect(sealed).not.toContain(plaintext);

    const opened = await openSecret(sealed, ctxA, provider);
    expect(opened).toBe(plaintext);

    await expect(openSecret(sealed, ctxWrongTenant, provider)).rejects.toThrow(
      SecretDecryptError,
    );
    await expect(openSecret(sealed, ctxWrongEndpoint, provider)).rejects.toThrow(
      SecretDecryptError,
    );

    // Flip 1 character inside ciphertext/tag body (avoid unused trailing base64url padding bits)
    const idx = Math.floor(sealed.length / 2);
    const flipped = sealed[idx] === "A" ? "B" : "A";
    const tampered = sealed.slice(0, idx) + flipped + sealed.slice(idx + 1);
    await expect(openSecret(tampered, ctxA, provider)).rejects.toThrow(
      SecretDecryptError,
    );
  });

  it("SEC02-T3/T4: raw-body HMAC verify enforces timestamp skew, tamper resistance & rotation window", async () => {
    const nowSec = 1_700_000_000;
    const rawBody = JSON.stringify({ event_id: "evt_1", amount_minor: "5000" });
    const currentSecret = "whsec_current_secret_value_0123456789";
    const previousSecret = "whsec_previous_secret_value_9876543210";

    const currentSig = `v1=${await hmacSha256Hex(currentSecret, `${nowSec}.${rawBody}`)}`;
    const prevSig = `v1=${await hmacSha256Hex(previousSecret, `${nowSec}.${rawBody}`)}`;

    expect(
      await verifyWebhookSignature({
        secret: currentSecret,
        timestampHeader: String(nowSec),
        signatureHeader: currentSig,
        rawBody,
        nowEpochSeconds: nowSec,
      }),
    ).toEqual({ ok: true, matched: "current" });

    // Whitespace tamper fails
    expect(
      await verifyWebhookSignature({
        secret: currentSecret,
        timestampHeader: String(nowSec),
        signatureHeader: currentSig,
        rawBody: rawBody + " ",
        nowEpochSeconds: nowSec,
      }),
    ).toEqual({ ok: false, code: "WEBHOOK_SIGNATURE_INVALID" });

    // Timestamp 301s old or future fails
    expect(
      await verifyWebhookSignature({
        secret: currentSecret,
        timestampHeader: String(nowSec - 301),
        signatureHeader: currentSig,
        rawBody,
        nowEpochSeconds: nowSec,
      }),
    ).toEqual({ ok: false, code: "WEBHOOK_TIMESTAMP_EXPIRED" });

    // Rotation window accepts previous secret before expiry, rejects after
    expect(
      await verifyWebhookSignature({
        secret: currentSecret,
        previousSecret,
        previousSecretExpiresAt: (nowSec + 60) * 1000,
        timestampHeader: String(nowSec),
        signatureHeader: prevSig,
        rawBody,
        nowEpochSeconds: nowSec,
      }),
    ).toEqual({ ok: true, matched: "previous" });

    expect(
      await verifyWebhookSignature({
        secret: currentSecret,
        previousSecret,
        previousSecretExpiresAt: (nowSec - 1) * 1000,
        timestampHeader: String(nowSec),
        signatureHeader: prevSig,
        rawBody,
        nowEpochSeconds: nowSec,
      }),
    ).toEqual({ ok: false, code: "WEBHOOK_SIGNATURE_INVALID" });

    expect(timingSafeEqualHex("aa".repeat(32), "aa".repeat(32))).toBe(true);
    expect(timingSafeEqualHex("aa".repeat(32), "ab".repeat(32))).toBe(false);
  });

  it("SEC02-T6/T8: egress allowlist blocks HTTP/RFC1918/metadata/IPv6-mapped & retry backoff preserves rules", () => {
    expect(assertAllowedOutboundUrl("https://hooks.acme.com/v1").hostname).toBe(
      "hooks.acme.com",
    );
    for (const bad of [
      "http://hooks.acme.com/v1",
      "https://10.0.0.1/hook",
      "https://172.16.0.1/hook",
      "https://192.168.1.1/hook",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/hook",
      "https://[::ffff:127.0.0.1]/hook",
      "https://metadata.google.internal/computeMetadata/v1",
      "https://user:pass@hooks.acme.com/v1",
      "https://hooks.acme.com/v1#frag",
    ]) {
      expect(() => assertAllowedOutboundUrl(bad)).toThrow(UnsafeEgressError);
    }

    expect(
      assertAllowedOutboundUrl("https://crm.example.com/api/webhooks", {
        allowedOrigins: ["https://crm.example.com"],
      }).origin,
    ).toBe("https://crm.example.com");

    expect(() =>
      assertAllowedOutboundUrl("https://evil.example.com/api/webhooks", {
        allowedOrigins: ["https://crm.example.com"],
      }),
    ).toThrow(UnsafeEgressError);

    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);

    expect(isRetryableWebhookStatus(503)).toBe(true);
    expect(isRetryableWebhookStatus(429)).toBe(true);
    expect(isRetryableWebhookStatus(400)).toBe(false);
    expect(computeWebhookRetryDelayMs(0, 0)).toBe(10_000);
    expect(computeWebhookRetryDelayMs(4, 0)).toBe(7_200_000);
  });

  it("SEC02-T7: redactor scrubs PAN, CVV, IBAN, BIC/SWIFT, DOB, passport & all token prefixes", () => {
    expect(isSensitiveAuditKey("bic")).toBe(true);
    expect(isSensitiveAuditKey("swiftCode")).toBe(true);
    expect(isSensitiveAuditKey("sortCode")).toBe(true);
    expect(isSensitiveAuditKey("dateOfBirth")).toBe(true);
    expect(isSensitiveAuditKey("passportNumber")).toBe(true);
    expect(isSensitiveAuditKey("signingSecretCiphertext")).toBe(true);

    const dirty = {
      pan: "4111111111111111",
      cvv: "123",
      iban: "DE89 3704 0044 0532 0130 00",
      bic: "COBADEFFXXX",
      dob: "1990-01-01",
      passport: "A12345678",
      note: "keys aa_int_a1b2c3d4_AbCdEfGhIjKlMnOpQrStUvWxYz012345 sk_test_1234567890abcd rk_live_1234567890abcd whsec_1234567890",
      safeField: "USD",
    };

    const clean = redactAuditDiff(dirty);
    expect(clean.pan).toBe(REDACTED);
    expect(clean.cvv).toBe(REDACTED);
    expect(clean.iban).toBe(REDACTED);
    expect(clean.bic).toBe(REDACTED);
    expect(clean.dob).toBe(REDACTED);
    expect(clean.passport).toBe(REDACTED);
    expect(clean.safeField).toBe("USD");
    const serialized = JSON.stringify(clean);
    for (const secret of [
      "4111111111111111",
      "DE89 3704 0044 0532 0130 00",
      "COBADEFFXXX",
      "1990-01-01",
      "A12345678",
      "aa_int_a1b2c3d4_",
      "sk_test_1234567890abcd",
      "rk_live_1234567890abcd",
      "whsec_1234567890",
    ]) {
      expect(serialized).not.toContain(secret);
    }

    expect(redactStringValue("Bearer abcdefghijklmnop")).toBe(`Bearer ${REDACTED}`);
    expect(redactStringValue("postgresql://admin:secret@host/db")).toContain(
      `postgresql://${REDACTED}@`,
    );
  });
});

describe("audit-compliance & idempotency helpers", () => {
  it("redacts audit diff and hashes IP before building append-only INSERT", async () => {
    const stmt = await buildAuditInsertStatement(
      {
        tenantId: TENANT_A,
        actorUserId: USER_A,
        actorRole: "FINANCE",
        action: "api_key.created",
        entityType: "api_key",
        entityId: ENDPOINT_A,
        diffSummary: { pan: "4111111111111111", keyPrefix: "aa_int_12345678" },
        correlationId: "corr-1",
        ip: "203.0.113.10",
      },
      "0".repeat(64),
    );
    const paramsJson = JSON.stringify(stmt.params);
    expect(paramsJson).not.toContain("4111111111111111");
    expect(paramsJson).not.toContain("203.0.113.10");
    expect(paramsJson).toContain("aa_int_12345678");
  });

  it("replays identical idempotency key and throws 409 IDEMPOTENCY_CONFLICT on payload mismatch", async () => {
    const nowMs = Date.now();
    const requestPayload = { amountMinor: "1000", currency: "USD" };
    const hash = await hashIdempotencyPayload(requestPayload);
    const insertStmt = buildIdempotencyInsertStatement({
      tenantId: TENANT_A,
      operation: "transfer.create",
      idempotencyKey: "idem-1",
      requestHash: hash,
      responseStatus: 201,
      responseBody: { id: "tr_1" },
      nowMs,
    });
    expect(insertStmt.sql).toMatch(/INSERT INTO "idempotency_keys"/);

    const hit = makeFakeBatch({
      request_hash: hash,
      response_status: 201,
      response_body: JSON.stringify({ id: "tr_1" }),
      expires_at: nowMs + 60_000,
    });

    const replay = await lookupIdempotencyKey({
      batch: hit.batch,
      tenantId: TENANT_A,
      operation: "transfer.create",
      idempotencyKey: "idem-1",
      requestPayload: { currency: "USD", amountMinor: "1000" }, // key-order independent
      nowMs,
    });
    expect(replay).toEqual({ kind: "replay", status: 201, body: { id: "tr_1" } });

    await expect(
      lookupIdempotencyKey({
        batch: hit.batch,
        tenantId: TENANT_A,
        operation: "transfer.create",
        idempotencyKey: "idem-1",
        requestPayload: { amountMinor: "2000", currency: "USD" },
        nowMs,
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT", status: 409 });
  });

  it("hash consistency check uses Web Crypto sha256Hex", async () => {
    const h = await sha256Hex("hello");
    expect(h).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
  });

  it("makeMigratedMemoryPort opens cleanly if migration exists", () => {
    const { port, close } = makeMigratedMemoryPort();
    expect(port.driver).toBe("node-sqlite");
    close();
  });
});
