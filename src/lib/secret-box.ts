// SPEC-SEC-02 §1 — Web Crypto AES-256-GCM envelope encryption for outbound webhook secrets.
// Uses single KEK in F0-F3 with KeyProvider DI seam for F4 KMS/HSM multi-KEK rotation.

import {
  base64UrlToBytes,
  bytesToBase64Url,
  hexToBytes,
  randomBytes,
} from "./crypto";

const IV_LENGTH_BYTES = 12;
const KEY_LENGTH_BYTES = 32;
const TAG_LENGTH_BITS = 128;

export interface SecretBoxContext {
  tenantId: string;
  endpointId: string;
  keyVersion: number;
}

export interface KeyProvider {
  getKey(version: number): Promise<CryptoKey>;
}

export class SecretDecryptError extends Error {
  readonly code = "SECRET_DECRYPT_FAILED";
  readonly status = 500;

  constructor(message = "Failed to decrypt webhook signing secret") {
    super(message);
    this.name = "SecretDecryptError";
  }
}

/**
 * Decodes a 32-byte AES-256 KEK from either 64-char hex or base64/base64url.
 * Fails closed on any invalid length or encoding.
 */
export function decodeKekBytes(rawKek: string): Uint8Array {
  const trimmed = rawKek.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return hexToBytes(trimmed);
  }
  let decoded: Uint8Array;
  try {
    decoded = base64UrlToBytes(trimmed);
  } catch {
    throw new Error("WEBHOOK_SIGNING_KEK must be 64-char hex or 32-byte base64url");
  }
  if (decoded.length !== KEY_LENGTH_BYTES) {
    throw new Error("WEBHOOK_SIGNING_KEK must decode to exactly 32 bytes");
  }
  return decoded;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function createStaticKeyProvider(
  keysByVersion: Record<number, string>,
): KeyProvider {
  const cache = new Map<number, Promise<CryptoKey>>();

  return {
    getKey(version: number): Promise<CryptoKey> {
      const existing = cache.get(version);
      if (existing) {
        return existing;
      }
      const raw = keysByVersion[version];
      if (!raw) {
        return Promise.reject(
          new SecretDecryptError("Requested KEK version is unavailable"),
        );
      }
      const imported = crypto.subtle.importKey(
        "raw",
        toArrayBuffer(decodeKekBytes(raw)),
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
      cache.set(version, imported);
      return imported;
    },
  };
}

function buildAad(ctx: SecretBoxContext): ArrayBuffer {
  const bytes = new TextEncoder().encode(
    `${ctx.tenantId}:${ctx.endpointId}:v${ctx.keyVersion}`,
  );
  return toArrayBuffer(bytes);
}

export function generateWebhookSigningSecret(): {
  plaintext: string;
  prefix: string;
} {
  const token = bytesToBase64Url(randomBytes(32));
  const plaintext = `whsec_${token}`;
  return {
    plaintext,
    prefix: plaintext.slice(0, 14), // e.g. "whsec_a1b2c3d4"
  };
}

export async function sealSecret(
  plaintext: string,
  ctx: SecretBoxContext,
  keyProvider: KeyProvider,
): Promise<string> {
  const kek = await keyProvider.getKey(ctx.keyVersion);
  const iv = randomBytes(IV_LENGTH_BYTES);
  const encrypted = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: buildAad(ctx),
      tagLength: TAG_LENGTH_BITS,
    },
    kek,
    toArrayBuffer(new TextEncoder().encode(plaintext)),
  );
  const cipherBytes = new Uint8Array(encrypted);
  const packed = new Uint8Array(IV_LENGTH_BYTES + cipherBytes.length);
  packed.set(iv, 0);
  packed.set(cipherBytes, IV_LENGTH_BYTES);
  return bytesToBase64Url(packed);
}

export async function openSecret(
  ciphertextB64: string,
  ctx: SecretBoxContext,
  keyProvider: KeyProvider,
): Promise<string> {
  let packed: Uint8Array;
  try {
    packed = base64UrlToBytes(ciphertextB64);
  } catch {
    throw new SecretDecryptError();
  }
  if (packed.length <= IV_LENGTH_BYTES + 16) {
    throw new SecretDecryptError();
  }
  const iv = packed.subarray(0, IV_LENGTH_BYTES);
  const cipherWithTag = packed.subarray(IV_LENGTH_BYTES);
  try {
    const kek = await keyProvider.getKey(ctx.keyVersion);
    const decrypted = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(iv),
        additionalData: buildAad(ctx),
        tagLength: TAG_LENGTH_BITS,
      },
      kek,
      toArrayBuffer(cipherWithTag),
    );
    return new TextDecoder().decode(decrypted);
  } catch {
    throw new SecretDecryptError();
  }
}
