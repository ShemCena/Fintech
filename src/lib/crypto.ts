// Worker-compatible (Web Crypto) & Node 24 cryptographic helpers.
// Zero raw secrets in logs or error messages.

const HEX_RE = /^[0-9a-fA-F]+$/;

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length === 0 || hex.length % 2 !== 0 || !HEX_RE.test(hex)) {
    throw new Error("Invalid hex encoding");
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length <= 0 || length > 1024) {
    throw new Error("randomBytes length out of bounds");
  }
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

export function generateOpaqueToken(byteLength = 32): string {
  return bytesToBase64Url(randomBytes(byteLength));
}

export function generateRandomHex(byteLength = 4): string {
  return bytesToHex(randomBytes(byteLength));
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Hex(
  secret: string,
  payload: string,
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

export async function hashIp(
  ip: string | null | undefined,
  salt: string,
): Promise<string | null> {
  const normalized = ip?.trim();
  if (!normalized) {
    return null;
  }
  return hmacSha256Hex(salt, normalized);
}

/**
 * Constant-time comparison of two equal-length byte arrays.
 * Always runs in length-dependent time without early exit on mismatch.
 */
export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (
    a.length !== b.length ||
    a.length === 0 ||
    a.length % 2 !== 0 ||
    !HEX_RE.test(a) ||
    !HEX_RE.test(b)
  ) {
    return false;
  }
  return timingSafeEqualBytes(
    hexToBytes(a.toLowerCase()),
    hexToBytes(b.toLowerCase()),
  );
}

export async function verifyWebhookSignature(params: {
  secret: string;
  previousSecret?: string | null;
  previousSecretExpiresAt?: number | Date | null;
  timestampHeader: string;
  signatureHeader: string;
  rawBody: string;
  nowEpochSeconds?: number;
  maxSkewSeconds?: number;
}): Promise<{ ok: true; matched: "current" | "previous" } | { ok: false; code: "WEBHOOK_SIGNATURE_INVALID" | "WEBHOOK_TIMESTAMP_EXPIRED" }> {
  const maxSkew = params.maxSkewSeconds ?? 300;
  const nowSec = params.nowEpochSeconds ?? Math.floor(Date.now() / 1000);

  if (!/^\d{10}$/.test(params.timestampHeader)) {
    return { ok: false, code: "WEBHOOK_SIGNATURE_INVALID" };
  }

  const tsSec = Number(params.timestampHeader);
  if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > maxSkew) {
    return { ok: false, code: "WEBHOOK_TIMESTAMP_EXPIRED" };
  }

  const candidates = params.signatureHeader
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (candidates.length === 0 || candidates.length > 2) {
    return { ok: false, code: "WEBHOOK_SIGNATURE_INVALID" };
  }

  const parsedSigs: string[] = [];
  for (const part of candidates) {
    const match = /^v1=([0-9a-f]{64})$/.exec(part);
    if (!match?.[1]) {
      return { ok: false, code: "WEBHOOK_SIGNATURE_INVALID" };
    }
    parsedSigs.push(match[1]);
  }

  const signedPayload = `${params.timestampHeader}.${params.rawBody}`;
  const expectedCurrent = await hmacSha256Hex(params.secret, signedPayload);
  for (const sig of parsedSigs) {
    if (timingSafeEqualHex(expectedCurrent, sig)) {
      return { ok: true, matched: "current" };
    }
  }

  const prevExpiresMs =
    params.previousSecretExpiresAt instanceof Date
      ? params.previousSecretExpiresAt.getTime()
      : params.previousSecretExpiresAt ?? null;
  if (
    params.previousSecret &&
    prevExpiresMs !== null &&
    nowSec * 1000 < prevExpiresMs
  ) {
    const expectedPrev = await hmacSha256Hex(
      params.previousSecret,
      signedPayload,
    );
    for (const sig of parsedSigs) {
      if (timingSafeEqualHex(expectedPrev, sig)) {
        return { ok: true, matched: "previous" };
      }
    }
  }

  return { ok: false, code: "WEBHOOK_SIGNATURE_INVALID" };
}
