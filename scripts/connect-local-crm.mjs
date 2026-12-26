#!/usr/bin/env node
/**
 * Idempotent local dev helper to connect AutoApply CRM (:3000) <-> AutoApply Fintech (:3001).
 *
 * Usage:
 *   node scripts/connect-local-crm.mjs --dry-run   # default: inspect plan without writing DBs
 *   node scripts/connect-local-crm.mjs --apply     # register/update matching webhook_endpoints rows
 *
 * Optional flags:
 *   --crm-dir <path>         (default: ../AutoApply)
 *   --fintech-dir <path>     (default: cwd)
 *   --crm-url <url>          (default: http://localhost:3000/api/webhooks/fintech)
 *   --fintech-url <url>      (default: http://localhost:3001/api/webhooks/crm)
 *   --crm-tenant-id <uuid>   (default: first tenant in CRM DB)
 *   --fintech-tenant-id <id> (default: first tenant in Fintech DB)
 *
 * Security invariants:
 *   - Never prints signing secrets, ciphertexts, or KEK values.
 *   - Fails closed if WEBHOOK_SIGNING_KEK is missing or invalid in either repo's .env.local.
 *   - Encrypts secrets with AES-256-GCM matching each repo's exact secret-box.ts format:
 *       Fintech:   base64url(iv[12] || cipherWithTag)
 *       AutoApply: v<keyVersion>.<base64url(iv[12])>.<base64url(cipherWithTag)>
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const IV_LENGTH_BYTES = 12;
const KEY_LENGTH_BYTES = 32;
const TAG_LENGTH_BITS = 128;
const KEY_VERSION = 1;

const FINTECH_TO_CRM_EVENTS = [
  "fintech.account.created",
  "fintech.account.status_changed",
  "fintech.kyc.status_changed",
  "fintech.volume.rolled_up",
  "fintech.payout_method.updated",
  "fintech.milestone.reached",
];

const CRM_TO_FINTECH_EVENTS = [
  "crm.deal.closed_won",
  "crm.company.updated",
  "crm.account.disconnected",
];

function parseArgs(argv) {
  const opts = {
    apply: false,
    dryRun: true,
    fintechDir: process.cwd(),
    crmDir: path.resolve(process.cwd(), "..", "AutoApply"),
    crmWebhookUrl: "http://localhost:3000/api/webhooks/fintech",
    fintechWebhookUrl: "http://localhost:3001/api/webhooks/crm",
    crmTenantId: null,
    fintechTenantId: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") {
      opts.apply = true;
      opts.dryRun = false;
    } else if (arg === "--dry-run") {
      opts.apply = false;
      opts.dryRun = true;
    } else if (arg === "--crm-dir" && argv[i + 1]) {
      opts.crmDir = path.resolve(argv[++i]);
    } else if (arg === "--fintech-dir" && argv[i + 1]) {
      opts.fintechDir = path.resolve(argv[++i]);
    } else if (arg === "--crm-url" && argv[i + 1]) {
      opts.crmWebhookUrl = argv[++i];
    } else if (arg === "--fintech-url" && argv[i + 1]) {
      opts.fintechWebhookUrl = argv[++i];
    } else if (arg === "--crm-tenant-id" && argv[i + 1]) {
      opts.crmTenantId = argv[++i];
    } else if (arg === "--fintech-tenant-id" && argv[i + 1]) {
      opts.fintechTenantId = argv[++i];
    }
  }
  return opts;
}

function readEnvFile(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`Missing env file: ${filePath}`);
  }
  const map = new Map();
  const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    map.set(key, val);
  }
  return map;
}

function bytesToBase64Url(bytes) {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function decodeKekBytes(rawKek, label) {
  const trimmed = (rawKek ?? "").trim();
  if (!trimmed) {
    throw new Error(
      `WEBHOOK_SIGNING_KEK is missing in ${label} .env.local. ` +
        `Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`,
    );
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Uint8Array.from(Buffer.from(trimmed, "hex"));
  }
  const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const decoded = Buffer.from(normalized + "=".repeat(padLen), "base64");
  if (decoded.length !== KEY_LENGTH_BYTES) {
    throw new Error(
      `WEBHOOK_SIGNING_KEK in ${label} must be 64-char hex or 32-byte base64url (got ${decoded.length} bytes).`,
    );
  }
  return Uint8Array.from(decoded);
}

function resolveSqlitePath(repoDir, databaseUrl, defaultRelPath) {
  const raw = (databaseUrl ?? "").trim();
  if (!raw) return path.resolve(repoDir, defaultRelPath);
  const stripped = raw.startsWith("file:") ? raw.slice("file:".length) : raw;
  return path.isAbsolute(stripped)
    ? stripped
    : path.resolve(repoDir, stripped);
}

async function importAesKey(kekBytes) {
  return crypto.subtle.importKey(
    "raw",
    kekBytes,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
}

async function encryptSecretParts(plaintext, kekBytes, ctx) {
  const key = await importAesKey(kekBytes);
  const iv = randomBytes(IV_LENGTH_BYTES);
  const aad = new TextEncoder().encode(
    `${ctx.tenantId}:${ctx.endpointId}:v${ctx.keyVersion}`,
  );
  const encrypted = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: aad,
      tagLength: TAG_LENGTH_BITS,
    },
    key,
    new TextEncoder().encode(plaintext),
  );
  return {
    iv,
    cipherWithTag: new Uint8Array(encrypted),
  };
}

// Matches Fintech src/lib/secret-box.ts: base64url(iv[12] || cipherWithTag)
async function sealFintechSecret(plaintext, kekBytes, ctx) {
  const { iv, cipherWithTag } = await encryptSecretParts(plaintext, kekBytes, ctx);
  const packed = new Uint8Array(iv.length + cipherWithTag.length);
  packed.set(iv, 0);
  packed.set(cipherWithTag, iv.length);
  return bytesToBase64Url(packed);
}

// Matches AutoApply src/lib/secret-box.ts: v<ver>.<base64url(iv)>.<base64url(cipherWithTag)>
async function sealCrmSecret(plaintext, kekBytes, ctx) {
  const { iv, cipherWithTag } = await encryptSecretParts(plaintext, kekBytes, ctx);
  return `v${ctx.keyVersion}.${bytesToBase64Url(iv)}.${bytesToBase64Url(cipherWithTag)}`;
}

function deterministicUuid(seed) {
  const h = createHash("sha256").update(seed, "utf8").digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function findTenantAndUser(db, requestedTenantId, label) {
  const tenantRow = requestedTenantId
    ? db.prepare(`SELECT "id" FROM "tenants" WHERE "id" = ? LIMIT 1`).get(requestedTenantId)
    : db.prepare(`SELECT "id" FROM "tenants" ORDER BY "created_at" ASC LIMIT 1`).get();
  if (!tenantRow?.id) {
    throw new Error(`No tenant found in ${label} database.`);
  }
  const userRow = db
    .prepare(`SELECT "id" FROM "user" ORDER BY "created_at" ASC LIMIT 1`)
    .get();
  if (!userRow?.id) {
    throw new Error(`No user found in ${label} database (required for created_by_user_id).`);
  }
  return { tenantId: tenantRow.id, userId: userRow.id };
}

function findExistingEndpoint(db, tenantId, url) {
  return db
    .prepare(
      `SELECT "id", "secret_prefix", "is_active"
       FROM "webhook_endpoints"
       WHERE "tenant_id" = ? AND "url" = ?
       LIMIT 1`,
    )
    .get(tenantId, url);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const fintechEnvPath = path.join(opts.fintechDir, ".env.local");
  const crmEnvPath = path.join(opts.crmDir, ".env.local");

  const fintechEnv = readEnvFile(fintechEnvPath);
  const crmEnv = readEnvFile(crmEnvPath);

  const fintechKek = decodeKekBytes(
    fintechEnv.get("WEBHOOK_SIGNING_KEK"),
    `Fintech (${fintechEnvPath})`,
  );
  const crmKek = decodeKekBytes(
    crmEnv.get("WEBHOOK_SIGNING_KEK"),
    `CRM (${crmEnvPath})`,
  );

  const fintechDbPath = resolveSqlitePath(
    opts.fintechDir,
    fintechEnv.get("DATABASE_URL"),
    ".data/fintech.sqlite",
  );
  const crmDbPath = resolveSqlitePath(
    opts.crmDir,
    crmEnv.get("DATABASE_URL"),
    ".data/local.sqlite",
  );

  if (!existsSync(fintechDbPath)) {
    throw new Error(`Fintech SQLite DB not found: ${fintechDbPath}`);
  }
  if (!existsSync(crmDbPath)) {
    throw new Error(`CRM SQLite DB not found: ${crmDbPath}`);
  }

  const fintechDb = new DatabaseSync(fintechDbPath, { readOnly: opts.dryRun });
  const crmDb = new DatabaseSync(crmDbPath, { readOnly: opts.dryRun });

  try {
    const fintechRef = findTenantAndUser(fintechDb, opts.fintechTenantId, "Fintech");
    const crmRef = findTenantAndUser(crmDb, opts.crmTenantId, "CRM");

    const existingFintechEp = findExistingEndpoint(
      fintechDb,
      fintechRef.tenantId,
      opts.crmWebhookUrl,
    );
    const existingCrmEp = findExistingEndpoint(
      crmDb,
      crmRef.tenantId,
      opts.fintechWebhookUrl,
    );

    const fintechEndpointId =
      existingFintechEp?.id ??
      deterministicUuid(`fintech->crm:${fintechRef.tenantId}:${opts.crmWebhookUrl}`);
    const crmEndpointId =
      existingCrmEp?.id ??
      deterministicUuid(`crm->fintech:${crmRef.tenantId}:${opts.fintechWebhookUrl}`);

    const secretToken = bytesToBase64Url(randomBytes(32));
    const sharedPlaintext = `whsec_${secretToken}`;
    const secretPrefix = sharedPlaintext.slice(0, 14);
    const secretHash = createHash("sha256")
      .update(sharedPlaintext, "utf8")
      .digest("hex");

    const fintechCiphertext = await sealFintechSecret(sharedPlaintext, fintechKek, {
      tenantId: fintechRef.tenantId,
      endpointId: fintechEndpointId,
      keyVersion: KEY_VERSION,
    });
    const crmCiphertext = await sealCrmSecret(sharedPlaintext, crmKek, {
      tenantId: crmRef.tenantId,
      endpointId: crmEndpointId,
      keyVersion: KEY_VERSION,
    });

    const summary = {
      mode: opts.dryRun ? "dry-run" : "apply",
      keyVersion: KEY_VERSION,
      secretPrefix,
      fintech: {
        dbPath: fintechDbPath,
        tenantId: fintechRef.tenantId,
        endpointId: fintechEndpointId,
        targetUrl: opts.crmWebhookUrl,
        action: existingFintechEp ? "update" : "insert",
        envelopeFormat: "base64url(iv||cipherWithTag)",
      },
      crm: {
        dbPath: crmDbPath,
        tenantId: crmRef.tenantId,
        endpointId: crmEndpointId,
        targetUrl: opts.fintechWebhookUrl,
        action: existingCrmEp ? "update" : "insert",
        envelopeFormat: "v1.<iv>.<cipherWithTag>",
      },
    };

    if (opts.dryRun) {
      console.log(JSON.stringify({ ok: true, applied: false, ...summary }, null, 2));
      return;
    }

    const nowMs = Date.now();

    fintechDb.exec("BEGIN IMMEDIATE;");
    try {
      if (existingFintechEp) {
        fintechDb
          .prepare(
            `UPDATE "webhook_endpoints"
             SET "events_json" = ?,
                 "previous_secret_ciphertext" = "signing_secret_ciphertext",
                 "previous_secret_key_version" = "signing_secret_key_version",
                 "previous_secret_expires_at" = ?,
                 "signing_secret_ciphertext" = ?,
                 "signing_secret_key_version" = ?,
                 "secret_prefix" = ?,
                 "is_active" = 1,
                 "updated_at" = ?
             WHERE "id" = ? AND "tenant_id" = ?`,
          )
          .run(
            JSON.stringify(FINTECH_TO_CRM_EVENTS),
            nowMs + 24 * 60 * 60 * 1000,
            fintechCiphertext,
            KEY_VERSION,
            secretPrefix,
            nowMs,
            fintechEndpointId,
            fintechRef.tenantId,
          );
      } else {
        fintechDb
          .prepare(
            `INSERT INTO "webhook_endpoints" (
               "id", "tenant_id", "name", "url", "events_json",
               "signing_secret_ciphertext", "signing_secret_key_version",
               "secret_prefix", "is_active", "created_by_user_id",
               "created_at", "updated_at"
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
          )
          .run(
            fintechEndpointId,
            fintechRef.tenantId,
            "Local CRM Webhook",
            opts.crmWebhookUrl,
            JSON.stringify(FINTECH_TO_CRM_EVENTS),
            fintechCiphertext,
            KEY_VERSION,
            secretPrefix,
            fintechRef.userId,
            nowMs,
            nowMs,
          );
      }
      fintechDb.exec("COMMIT;");
    } catch (err) {
      fintechDb.exec("ROLLBACK;");
      throw err;
    }

    crmDb.exec("BEGIN IMMEDIATE;");
    try {
      if (existingCrmEp) {
        crmDb
          .prepare(
            `UPDATE "webhook_endpoints"
             SET "events_json" = ?,
                 "signing_secret_hash" = ?,
                 "previous_secret_ciphertext" = "signing_secret_ciphertext",
                 "previous_secret_key_version" = "signing_secret_key_version",
                 "previous_secret_expires_at" = ?,
                 "signing_secret_ciphertext" = ?,
                 "signing_secret_key_version" = ?,
                 "secret_prefix" = ?,
                 "is_active" = 1,
                 "sync_state" = 'connected',
                 "updated_at" = ?
             WHERE "id" = ? AND "tenant_id" = ?`,
          )
          .run(
            JSON.stringify(CRM_TO_FINTECH_EVENTS),
            secretHash,
            nowMs + 24 * 60 * 60 * 1000,
            crmCiphertext,
            KEY_VERSION,
            secretPrefix,
            nowMs,
            crmEndpointId,
            crmRef.tenantId,
          );
      } else {
        crmDb
          .prepare(
            `INSERT INTO "webhook_endpoints" (
               "id", "tenant_id", "name", "url", "events_json",
               "signing_secret_hash", "signing_secret_ciphertext",
               "signing_secret_key_version", "secret_prefix",
               "is_active", "sync_state", "created_by_user_id",
               "created_at", "updated_at"
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'connected', ?, ?, ?)`,
          )
          .run(
            crmEndpointId,
            crmRef.tenantId,
            "Local Fintech Webhook",
            opts.fintechWebhookUrl,
            JSON.stringify(CRM_TO_FINTECH_EVENTS),
            secretHash,
            crmCiphertext,
            KEY_VERSION,
            secretPrefix,
            crmRef.userId,
            nowMs,
            nowMs,
          );
      }
      crmDb.exec("COMMIT;");
    } catch (err) {
      crmDb.exec("ROLLBACK;");
      throw err;
    }

    console.log(JSON.stringify({ ok: true, applied: true, ...summary }, null, 2));
  } finally {
    fintechDb.close();
    crmDb.close();
  }
}

main().catch((err) => {
  console.error(`[connect-local-crm] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
