# SPEC-SEC-02 — Crypto, Outbound Secret Encryption, Worker-Native Egress & Redaction

| Metadata | Value |
|---|---|
| **Status** | Phase 1 Technical Specification (Implementation-Ready) |
| **Owner** | `fintech-security-ux` |
| **Decisions** | `FD-001`, `FD-002`, `FD-004`, `FD-005` |
| **Scope** | Sandbox F0–F3 + F4 Multi-KEK / KMS Rotation Seam |
| **Cross-Specs** | `SPEC-F0-integration-events.md`, `SPEC-CRM-M4-seam.md`, `SPEC-SEC-01-auth-rbac-mfa.md` |

> **Hard Runtime Constraints:** Web Crypto (`crypto.subtle`) for all Cloudflare Workers cryptographic operations (no native OpenSSL add-ons). All multi-statement D1 writes use `db.batch([...])` exclusively — never `db.transaction()`.

---

## 1. Outbound Webhook Secret Encryption (AES-256-GCM Single-KEK)

### 1.1 Problem Statement
In AutoApply CRM `src/db/schema/integrations.ts`, `webhook_endpoints.signing_secret_hash` stores a one-way SHA-256 hash — safe against DB read leaks, **unusable** for computing outbound `HMAC-SHA256` signatures.

### 1.2 Additive Schema (Fintech & CRM M4 Seam)

```ts
// Columns on webhook_endpoints (additive migration; preserve secret_prefix)
signingSecretCiphertext: text("signing_secret_ciphertext").notNull(), // base64url(iv[12] || ciphertext || tag[16])
signingSecretKeyVersion: integer("signing_secret_key_version").notNull().default(1),
previousSecretCiphertext: text("previous_secret_ciphertext"), // non-null during 24h dual-secret rotation window
previousSecretKeyVersion: integer("previous_secret_key_version"),
previousSecretExpiresAt: integer("previous_secret_expires_at", { mode: "timestamp_ms" }),
secretPrefix: text("secret_prefix").notNull(), // e.g. "whsec_a1b2c3d4" (display-only)
```

*(Deprecate `signing_secret_hash` cleanly after migration: do not drop in the same release as code switch; keep nullable during expand/contract.)*

### 1.3 Web Crypto Envelope Contract (`src/lib/secret-box.ts`)

- **Env var (`src/lib/env.ts`):** `WEBHOOK_SIGNING_KEK` — base64-encoded 32-byte (`256-bit`) random key. Validate exact decoded byte length `=== 32` at startup (fail-closed in prod/test). Optional `WEBHOOK_SIGNING_KEK_VERSION` integer (default `1`).
- **AAD binding (prevents ciphertext swapping across tenants/endpoints!):**
  `aad = utf8("${tenantId}:${endpointId}:v${keyVersion}")`
- **Encrypt (`sealSecret(plaintext, ctx)`):**
  1. Generate fresh `12-byte` CSPRNG IV via `crypto.getRandomValues(new Uint8Array(12))`.
  2. Encrypt with `crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: 128 }, kek, utf8(plaintext))`.
  3. Pack `iv (12B) || ciphertext_with_tag` and encode `base64url`.
- **Decrypt (`openSecret(ciphertextB64, ctx)`):**
  1. Split first `12B` as IV, remaining bytes as `ciphertext_with_tag`.
  2. Decrypt with matching `keyVersion` KEK and exact `aad`; any tamper or wrong tenant/endpoint throws `AppError(500, "SECRET_DECRYPT_FAILED")` (never logs plaintext or ciphertext).
- **Zero exposure:** Plaintext secret generated as `whsec_${base64url(32B)}` is returned **once** on `POST /webhooks` and `POST /webhooks/:id/rotate-secret`. Never returned by any `GET`, never logged, never stored in audit diffs.
- **Rotation flow (24h overlap):**
  1. `POST /webhooks/:id/rotate-secret` (requires `integration:manage` + `requireRecentAuth(300)`).
  2. Atomic `db.batch()`: move current ciphertext/version into `previous_secret_*` with `previous_secret_expires_at = now + 86_400_000`, write newly sealed secret into `signing_secret_*`, update `secret_prefix`, emit `webhook.secret_rotated` audit row.
  3. **Outbound** immediately signs with the new secret (optionally attaching `v1=<newSig>,v0=<prevSig>` during transition if configured); **Inbound** verifies against current secret, then `previousSecret` if `now < previousSecretExpiresAt`.
- **F4 Seam (Deferred):** `KeyProvider` interface (`getKey(version: number): Promise<CryptoKey>`) enables plugging in Cloudflare Secrets Store / external KMS / HSM multi-KEK re-wrapping without altering callers.

---

## 2. Raw-Body HMAC-SHA256 Signing & Inbound Verification

### 2.1 Canonical Headers

| Header | Format | Purpose |
|---|---|---|
| `Content-Type` | `application/json; charset=utf-8` | Canonical payload encoding |
| `X-Webhook-Id` | UUID v4 (`z.uuid()`) | Replay dedupe key (matches `IntegrationEvent.event_id`) |
| `X-Webhook-Timestamp` | Unix epoch seconds (integer string) | Replay skew guard (`±300s`) |
| `X-Webhook-Signature` | `v1=<64-char-lowercase-hex>` (comma-separated during rotation) | `HMAC-SHA256(secret, "${timestamp}.${rawBody}")` |
| `X-Webhook-Source` | `"fintech"` or `"crm"` | Sender identity hint (still cross-checked against DB binding) |
| `X-Correlation-Id` | UUID v4 | End-to-end distributed trace ID |

### 2.2 Mandatory Inbound Verification Order

Execute strictly in this order **before** any business logic or DB read of domain tables:

1. **Size cap:** Read raw body stream capped at **`262_144` bytes (`256 KiB`)**; reject oversize with `413 PAYLOAD_TOO_LARGE` before buffering unbounded memory.
2. **Header presence & format:** Require `X-Webhook-Id` (`z.uuid()`), `X-Webhook-Timestamp` (`/^\d{10}$/`), `X-Webhook-Signature` (`v1=[0-9a-f]{64}` entries, max 2). Missing/malformed → `401 WEBHOOK_SIGNATURE_INVALID`.
3. **Timestamp skew:** `Math.abs(nowEpochSec - Number(ts)) <= 300`; outside window → `401 WEBHOOK_TIMESTAMP_EXPIRED`.
4. **Raw-body HMAC constant-time verify:** Compute `HMAC-SHA256` over exact UTF-8 bytes of `${ts}.${rawBody}` using decrypted secret(s) (never re-`JSON.stringify` parsed body!). Compare with `timingSafeEqualHex` (constant time, length-checked). Mismatch → `401 WEBHOOK_SIGNATURE_INVALID` + emit redacted `webhook.auth_failed` audit/metric.
5. **Strict Zod `.strict()` schema parse:** Reject unknown keys (`400 PAYLOAD_SCHEMA_INVALID`) — blocks accidental PAN/CVV/bank-number smuggling even from a compromised sender!
6. **Atomic replay dedupe + inbox insert (`db.batch()`):** Insert into `inbox_events` with `UNIQUE(tenant_id, source, event_id)`. If unique constraint fires (duplicate `X-Webhook-Id`), return **`200 OK { status: "duplicate" }`** without re-applying side effects.
7. **Monotonic version guard:** Compare `incoming.aggregate_version` against `sync_cursors.last_applied_version` (see `SPEC-F0-integration-events.md`); stale events return `200 OK { status: "stale_ignored" }`.

---

## 3. Worker-Native Egress & SSRF Defense

### 3.1 Runtime Split (`FD-005`)

| Runtime | Allowed Mechanism | Why |
|---|---|---|
| **Cloudflare Workers (Prod CRM ↔ Fintech)** | **Primary:** Cloudflare **Service Binding** (`env.FINTECH_SERVICE.fetch(...)` / `env.CRM_SERVICE.fetch(...)`). **Fallback (external HTTPS):** Exact origin allowlist (`ALLOWED_WEBHOOK_ORIGINS`, comma-separated `https://host[:port]`, no wildcards). | Workers runtime does not expose native `node:dns`/`node:net` socket IP pinning; Service Bindings bypass public DNS/SSRF entirely. |
| **Node.js (Local Dev / CI / Arbitrary Endpoints)** | Existing `src/lib/ssrf.ts` CIDR/IPv6/mapped-v4/metadata validator **PLUS** IP-pinning patch (below). | Closes DNS-rebinding TOCTOU window between `dns.lookup()` and `fetch()`. |

### 3.2 Shared Outbound Rules (All Runtimes)
- `https:` protocol strictly required (except explicit `http://127.0.0.1` / `localhost` when `NODE_ENV === "development"` AND `ALLOW_LOCAL_WEBHOOKS === "true"`).
- Reject URLs with embedded credentials (`url.username || url.password`), non-443 ports in prod (unless explicitly allowlisted), fragments (`#`), or exact/suffix internal hosts (`.localhost`, `.local`, `.internal`, `.home.arpa`, `metadata.google.internal`).
- **`redirect: "error"`** on every outbound `fetch` (never follow `301/302/307/308` onto internal hosts).
- **Hard timeout:** `AbortSignal.timeout(5_000)` (`5s` connect+read); cap response body read at `8 KiB` for error snippets (passed through `redactStringValue` before storing in `webhook_deliveries.last_error_message`).
- **Node IP-pinning patch (`src/lib/ssrf.ts`):** When dispatching via Node `http/https` or `undici.Agent`, pass a custom `lookup` callback returning the pre-validated `resolvedIps[0]` (and `family`), while keeping original hostname for TLS SNI + `Host` header certificate verification.

### 3.3 Retry & Backoff Policy (Preserves `Idempotency-Key` & `X-Webhook-Id`)

- Retries **reuse the exact original `X-Webhook-Id` and `Idempotency-Key`** — never mint a fresh ID on timeout/5xx retry!
- Schedule: `10s -> 60s -> 5m -> 30m -> 2h` (5 attempts max with `±15%` jitter).
- Retryable: network timeout, `408`, `429` (respect `Retry-After` up to `30m`), `5xx`.
- Non-retryable (immediate `failed` / DLQ): `400`, `401`, `403`, `404`, `413`, `422`, redirect error, TLS/SSRF violation.

---

## 4. Zero PAN / CVV / Bank-Credential Leakage & Redactor Extension

### 4.1 Hard Data Boundary (CRM Ingest Allowlist)

CRM `external_account_summaries` webhook ingest (`crm.financial_sync.write`) accepts **ONLY** (Zod `.strict()`):
- Opaque IDs (`fintech_account_id`, `crm_company_id`, `crm_deal_id`), `account_status`, `kyc_status`, `kyc_tier`.
- Masked instrument label matching `/^[A-Z]{2,8}\s••\d{4}$/` (e.g. `ACH ••4821`) — optional.
- Integer minor-unit string aggregates (`settled_volume_minor`, `currency`, `minor_unit_exponent`).
- Milestone codes (`first_funding`, `kyc_approved`, `volume_10k`, etc.) and ISO 8601 timestamps.
- **Forbidden (never sent, never stored, rejected `400` if present):** PAN, CVV/CVC, full bank account number, routing/sort/IBAN/SWIFT/BIC, SSN/TIN/EIN, DOB, passport/national ID, driver's license, beneficial owner docs, raw webhook payload bodies.

### 4.2 Redactor Additions (Share between Fintech & AutoApply CRM `src/modules/audit/redactor.ts`)

Add to `SENSITIVE_EXACT_KEYS` / `SENSITIVE_SUBSTRINGS`:
```ts
const FINTECH_EXTRA_SENSITIVE_KEYS = [
  "bic",
  "swift",
  "swiftcode",
  "sortcode",
  "bsb",
  "transitnumber",
  "institutionnumber",
  "cardexpiry",
  "expirydate",
  "securitycode",
  "pin",
  "dob",
  "dateofbirth",
  "passport",
  "passportnumber",
  "nationalid",
  "driverslicense",
  "licenseNumber", // normalized lowercase: "licensenumber"
  "beneficialowner",
  "signingsecretciphertext",
  "previoussecretciphertext",
  "webhooksigningkek",
] as const;
```

Extend `API_KEY_RE` to also catch:
```ts
/\b(?:aa_int_[a-f0-9]{8}_[A-Za-z0-9_-]{20,}|whsec_[A-Za-z0-9_-]{8,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/g
```

- Enforce `MAX_DEPTH = 6`, `MAX_ARRAY_LENGTH = 50`, strip `__proto__`/`constructor`/`prototype`.
- Logger and audit writer **both** pass every string and object through `redactAuditDiff` / `redactStringValue` before serializing.

---

## 5. Binary Acceptance Tests

| Test ID | Assertion (Pass/Fail) |
|---|---|
| `SEC02-T1` | `openSecret(sealSecret(s, ctxA), ctxB)` with different `tenantId` or `endpointId` throws `SECRET_DECRYPT_FAILED` (AAD binding verified). |
| `SEC02-T2` | Tampering 1 bit of `signing_secret_ciphertext` throws `SECRET_DECRYPT_FAILED`; `GET /webhooks` returns `secretPrefix` only and `0` ciphertext/plaintext fields. |
| `SEC02-T3` | Dual-secret rotation: inbound accepts both new and previous signature before `previousSecretExpiresAt` and rejects previous signature after expiry. |
| `SEC02-T4` | Inbound webhook rejects: missing signature (`401`), tampered whitespace in JSON body (`401`), timestamp `301s` old or future (`401`), `257 KiB` body (`413`), unknown key `pan` (`400`). |
| `SEC02-T5` | Duplicate `X-Webhook-Id` returns `200 { status: "duplicate" }` with `0` extra DB mutations; stale `aggregate_version` returns `200 { status: "stale_ignored" }`. |
| `SEC02-T6` | Outbound dispatch rejects `http://`, RFC1918 (`10.0.0.1`, `172.16.0.1`, `192.168.1.1`), loopback (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`), `169.254.169.254`, non-allowlisted origins, and `302` redirect to `127.0.0.1`. |
| `SEC02-T7` | Synthetic payload containing `pan`, `cvv`, `iban`, `bic`, `swift`, `sortCode`, `dob`, `passport`, `aa_int_...`, `sk_test_...`, `rk_live_...`, `whsec_...` yields `0` raw matches after `redactAuditDiff()` and `logger.info()`. |
| `SEC02-T8` | Simulated `503` retry keeps exact identical `X-Webhook-Id` and `Idempotency-Key` across all retry attempts; `400` goes straight to DLQ (`0` retries). |
