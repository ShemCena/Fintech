// SPEC-SEC-02 §3 & SPEC-SEC-01 §6 — Worker-native outbound egress allowlist,
// SSRF/private-IP blocking, open-redirect defense, and deep-link builder.

import { redactStringValue } from "./redactor";

const BLOCKED_EXACT_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata",
]);

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".home.arpa",
];

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class UnsafeEgressError extends Error {
  readonly code: string;
  readonly status = 400;

  constructor(message: string, code = "UNSAFE_WEBHOOK_URL") {
    super(message);
    this.name = "UnsafeEgressError";
    this.code = code;
  }
}

export const WEBHOOK_BACKOFF_SECONDS = [10, 60, 300, 1800, 7200] as const;

export function isRetryableWebhookStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export function computeWebhookRetryDelayMs(
  attempt: number,
  jitterFactor = 0,
): number {
  const clampedIdx = Math.max(
    0,
    Math.min(attempt, WEBHOOK_BACKOFF_SECONDS.length - 1),
  );
  const baseMs = WEBHOOK_BACKOFF_SECONDS[clampedIdx]! * 1000;
  const clampedJitter = Math.max(-0.15, Math.min(0.15, jitterFactor));
  return Math.round(baseMs * (1 + clampedJitter));
}

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) {
      return null;
    }
    num = num * 256 + octet;
  }
  return num >>> 0;
}

function inCidr4(ipNum: number, base: number, prefixBits: number): boolean {
  const mask = prefixBits === 0 ? 0 : (0xffffffff << (32 - prefixBits)) >>> 0;
  return (ipNum & mask) === (base & mask);
}

function isPrivateOrReservedIpv4Num(ipNum: number): boolean {
  return (
    inCidr4(ipNum, 0x00000000, 8) || // 0.0.0.0/8
    inCidr4(ipNum, 0x0a000000, 8) || // 10.0.0.0/8
    inCidr4(ipNum, 0x64400000, 10) || // 100.64.0.0/10 (CGNAT)
    inCidr4(ipNum, 0x7f000000, 8) || // 127.0.0.0/8
    inCidr4(ipNum, 0xa9fe0000, 16) || // 169.254.0.0/16 (metadata/link-local)
    inCidr4(ipNum, 0xac100000, 12) || // 172.16.0.0/12
    inCidr4(ipNum, 0xc0000000, 24) || // 192.0.0.0/24
    inCidr4(ipNum, 0xc0000200, 24) || // 192.0.2.0/24
    inCidr4(ipNum, 0xc0a80000, 16) || // 192.168.0.0/16
    inCidr4(ipNum, 0xc6120000, 15) || // 198.18.0.0/15
    inCidr4(ipNum, 0xc6336400, 24) || // 198.51.100.0/24
    inCidr4(ipNum, 0xcb007100, 24) || // 203.0.113.0/24
    inCidr4(ipNum, 0xe0000000, 4) || // 224.0.0.0/4
    inCidr4(ipNum, 0xf0000000, 4) // 240.0.0.0/4
  );
}

function parseIpv6Hextets(raw: string): number[] | null {
  const withoutZone = raw.split("%")[0] ?? "";
  let working = withoutZone.toLowerCase();

  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.slice(lastColon + 1).includes(".")) {
    const v4Num = ipv4ToUint32(working.slice(lastColon + 1));
    if (v4Num === null) {
      return null;
    }
    const hi = ((v4Num >>> 16) & 0xffff).toString(16);
    const lo = (v4Num & 0xffff).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = working.split("::");
  if (halves.length > 2) {
    return null;
  }

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const out: number[] = [];
    for (const part of side.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) {
        return null;
      }
      out.push(Number.parseInt(part, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parseSide(halves[0]!);
    return groups && groups.length === 8 ? groups : null;
  }
  const left = parseSide(halves[0]!);
  const right = parseSide(halves[1]!);
  if (!left || !right) {
    return null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const hextets = parseIpv6Hextets(ip);
  if (!hextets) {
    return true;
  }
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    if (h6 === 0 && (h7 === 0 || h7 === 1)) return true;
    return isPrivateOrReservedIpv4Num(((h6 << 16) | h7) >>> 0);
  }
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0xffff
  ) {
    return isPrivateOrReservedIpv4Num(((h6 << 16) | h7) >>> 0);
  }
  if (h0 === 0x0064 && h1 === 0xff9b && (h2 === 0 || h2 === 1)) {
    return isPrivateOrReservedIpv4Num(((h6 << 16) | h7) >>> 0);
  }
  if (h0 === 0x2002 && isPrivateOrReservedIpv4Num(((h1 << 16) | h2) >>> 0)) {
    return true;
  }
  if (h0 === 0x2001 && (h1 === 0x0000 || h1 === 0x0db8)) return true;
  if ((h0 & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((h0 & 0xffc0) === 0xfe80 || (h0 & 0xffc0) === 0xfec0) return true;
  if ((h0 & 0xff00) === 0xff00) return true; // ff00::/8
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const normalized = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  if (ipv4ToUint32(normalized) !== null) {
    return isPrivateOrReservedIpv4Num(ipv4ToUint32(normalized)!);
  }
  if (normalized.includes(":")) {
    return isPrivateOrReservedIpv6(normalized);
  }
  return false;
}

export interface EgressValidationOptions {
  allowedOrigins?: readonly string[];
  allowLocalHttpInDev?: boolean;
}

/**
 * Worker-native outbound URL validation (no node:dns dependency).
 * Rejects non-HTTPS, credentials, fragments, internal hostnames, private/reserved IPs,
 * and enforces exact origin allowlisting when provided.
 */
export function assertAllowedOutboundUrl(
  rawUrl: string,
  options: EgressValidationOptions = {},
): URL {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new UnsafeEgressError("Invalid webhook URL");
  }

  if (url.username || url.password) {
    throw new UnsafeEgressError("Webhook URL must not contain credentials");
  }
  if (url.hash) {
    throw new UnsafeEgressError("Webhook URL must not contain a fragment");
  }

  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.$/, "");
  if (!host) {
    throw new UnsafeEgressError("Webhook URL must include a valid host");
  }

  const isLocalDevAllowed =
    options.allowLocalHttpInDev === true &&
    url.protocol === "http:" &&
    (host === "localhost" || host === "127.0.0.1");

  if (url.protocol !== "https:" && !isLocalDevAllowed) {
    throw new UnsafeEgressError("Webhook URL must use https://");
  }

  if (!isLocalDevAllowed) {
    if (
      BLOCKED_EXACT_HOSTNAMES.has(host) ||
      BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
    ) {
      throw new UnsafeEgressError(
        "Webhook URL targets a restricted internal hostname",
      );
    }
    if (isPrivateOrReservedIp(host)) {
      throw new UnsafeEgressError(
        "Webhook URL targets a private or reserved IP address",
      );
    }
    if (!host.includes(".") && !host.includes(":")) {
      throw new UnsafeEgressError("Webhook hostname must be an FQDN");
    }
  }

  if (options.allowedOrigins && options.allowedOrigins.length > 0) {
    const allowedSet = new Set(
      options.allowedOrigins.map((origin) => {
        const parsed = new URL(origin.trim());
        if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
          throw new UnsafeEgressError("Allowed origin must not include path/query");
        }
        return parsed.origin.toLowerCase();
      }),
    );
    if (!allowedSet.has(url.origin.toLowerCase())) {
      throw new UnsafeEgressError(
        "Webhook destination origin is not in ALLOWED_WEBHOOK_ORIGINS",
        "WEBHOOK_ORIGIN_NOT_ALLOWED",
      );
    }
  }

  return url;
}

export interface ServiceBindingLike {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

/**
 * Dispatches an outbound webhook via Cloudflare Service Binding when available,
 * otherwise strict allowlisted HTTPS fetch with redirect: "error" and 5s timeout.
 */
export async function safeOutboundFetch(
  rawUrl: string,
  init: RequestInit = {},
  options: EgressValidationOptions & {
    serviceBinding?: ServiceBindingLike;
    timeoutMs?: number;
  } = {},
): Promise<Response> {
  const url = assertAllowedOutboundUrl(rawUrl, options);
  const fetcher = options.serviceBinding
    ? options.serviceBinding.fetch.bind(options.serviceBinding)
    : fetch;

  return fetcher(url.toString(), {
    ...init,
    redirect: "error",
    signal: init.signal ?? AbortSignal.timeout(options.timeoutMs ?? 5_000),
  });
}

export async function readRedactedErrorSnippet(
  response: Response,
  maxBytes = 8_192,
): Promise<string> {
  if (!response.body) {
    return "";
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const slice = value.subarray(0, maxBytes - total);
      chunks.push(slice);
      total += slice.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.length;
  }
  return redactStringValue(new TextDecoder().decode(combined));
}

/**
 * Prevents open redirects (`//evil.com`, `/\evil.com`, `https://evil.com`, `javascript:`).
 */
export function safeRedirectPath(
  raw: string | null | undefined,
  fallback = "/",
): string {
  if (!raw || typeof raw !== "string") {
    return fallback;
  }
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed) ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

export function buildFintechAccountDeepLink(params: {
  fintechAppUrl: string;
  externalAccountId: string;
  crmEntity: "company" | "deal";
  crmId: string;
  allowLocalHttpInDev?: boolean;
}): string {
  if (!UUID_RE.test(params.externalAccountId) || !UUID_RE.test(params.crmId)) {
    throw new UnsafeEgressError("Deep-link IDs must be valid UUIDs", "INVALID_DEEP_LINK_ID");
  }
  const base = assertAllowedOutboundUrl(params.fintechAppUrl, {
    allowLocalHttpInDev: params.allowLocalHttpInDev,
  });
  const url = new URL(`/accounts/${params.externalAccountId}`, base.origin);
  url.searchParams.set("tab", "ledger");
  url.searchParams.set("ref", `crm:${params.crmEntity}:${params.crmId}`);
  return url.toString();
}

export function buildCrmFinancialDeepLink(params: {
  crmAppUrl: string;
  crmEntity: "company" | "deal";
  crmId: string;
  allowLocalHttpInDev?: boolean;
}): string {
  if (!UUID_RE.test(params.crmId)) {
    throw new UnsafeEgressError("Deep-link ID must be a valid UUID", "INVALID_DEEP_LINK_ID");
  }
  const base = assertAllowedOutboundUrl(params.crmAppUrl, {
    allowLocalHttpInDev: params.allowLocalHttpInDev,
  });
  const segment = params.crmEntity === "company" ? "companies" : "deals";
  const url = new URL(`/${segment}/${params.crmId}`, base.origin);
  url.searchParams.set("tab", "financial");
  return url.toString();
}
