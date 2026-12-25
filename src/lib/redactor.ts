// SPEC-SEC-02 §4 — Shared PII / PAN / CVV / Bank-credential / Secret redactor.
// Zero raw financial identifiers or tokens in logs, audit diffs, or error strings.

export const REDACTED = "[REDACTED]";

const MAX_DEPTH = 6;
const MAX_ARRAY_LENGTH = 50;
const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const SENSITIVE_EXACT_KEYS = new Set([
  "password",
  "pass",
  "passwd",
  "passwordhash",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "sessiontoken",
  "invitetoken",
  "tokenhash",
  "secret",
  "clientsecret",
  "apikey",
  "apikeyhash",
  "authorization",
  "cookie",
  "setcookie",
  "email",
  "emailnormalized",
  "phone",
  "phonenumber",
  "ip",
  "ipaddress",
  "iphash",
  "ssn",
  "creditcard",
  "cardnumber",
  "cvv",
  "cvc",
  "pan",
  "privatekey",
  "iban",
  "routing",
  "accountnumber",
  "bankaccount",
  "taxid",
  "ein",
  "tin",
  "webhooksecret",
  "signingsecret",
  "signingsecretciphertext",
  "previoussecretciphertext",
  "webhooksigningkek",
  "signature",
  // SPEC-SEC-02 §4.2 Fintech extensions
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
  "licensenumber",
  "beneficialowner",
]);

const SENSITIVE_SUBSTRINGS = [
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "authorization",
  "cookie",
  "email",
  "phone",
  "ipaddress",
  "iphash",
  "ssn",
  "creditcard",
  "privatekey",
  "accountnumber",
  "bankaccount",
  "routingnumber",
  "taxid",
  "cardexpiry",
  "securitycode",
  "passport",
  "nationalid",
  "driverslicense",
  "beneficialowner",
];

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const API_KEY_RE =
  /\b(?:aa_int_[a-f0-9]{8}_[A-Za-z0-9_-]{20,}|whsec_[A-Za-z0-9_-]{8,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/g;
const IBAN_RE = /\b[A-Z]{2}\d{2}[ ]?(?:[A-Z0-9]{4}[ ]?){2,7}[A-Z0-9]{1,4}\b/g;
const CARD_SEQ_RE = /(?<![A-Za-z0-9-])\d(?:[ -]?\d){12,18}(?![A-Za-z0-9-])/g;
const DB_CREDS_RE = /\bpostgres(?:ql)?:\/\/[^@\s]+@/gi;
const IPV6_RE =
  /(?<![A-Za-z0-9_:])(?:(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,7}:|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,5}(?::[0-9a-fA-F]{1,4}){1,2}|(?:[0-9a-fA-F]{1,4}:){1,4}(?::[0-9a-fA-F]{1,4}){1,3}|(?:[0-9a-fA-F]{1,4}:){1,3}(?::[0-9a-fA-F]{1,4}){1,4}|(?:[0-9a-fA-F]{1,4}:){1,2}(?::[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:(?::[0-9a-fA-F]{1,4}){1,6}|:(?::[fF]{4}:(?:\d{1,3}\.){3}\d{1,3}|(?::[0-9a-fA-F]{1,4}){1,7}))(?![A-Za-z0-9_:])/g;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const PHONE_RE =
  /(?<![A-Za-z0-9-])(?:\+\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}|\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4})(?![A-Za-z0-9-])/g;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function isSensitiveAuditKey(key: string): boolean {
  const normalized = normalizeKey(key);
  if (SENSITIVE_EXACT_KEYS.has(normalized)) {
    return true;
  }
  return SENSITIVE_SUBSTRINGS.some((needle) => normalized.includes(needle));
}

export function redactStringValue(value: string): string {
  return value
    .replace(DB_CREDS_RE, (match) => {
      const protocol = match.startsWith("postgresql://")
        ? "postgresql://"
        : "postgres://";
      return `${protocol}${REDACTED}@`;
    })
    .replace(BEARER_RE, `Bearer ${REDACTED}`)
    .replace(JWT_RE, REDACTED)
    .replace(API_KEY_RE, REDACTED)
    .replace(EMAIL_RE, REDACTED)
    .replace(IBAN_RE, (match) => {
      const compact = match.replace(/ /g, "");
      if (compact.length < 15 || compact.length > 34) {
        return match;
      }
      return REDACTED;
    })
    .replace(CARD_SEQ_RE, (match) => {
      const digits = match.replace(/[ -]/g, "");
      if (digits.length < 13 || digits.length > 19) {
        return match;
      }
      return REDACTED;
    })
    .replace(IPV6_RE, REDACTED)
    .replace(IPV4_RE, REDACTED)
    .replace(PHONE_RE, REDACTED);
}

function sanitizeNode(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (value === null) return null;
  if (typeof value === "boolean" || typeof value === "number") {
    return Number.isFinite(value) || typeof value === "boolean" ? value : null;
  }
  if (typeof value === "string") {
    return redactStringValue(value);
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (
    typeof value === "undefined" ||
    typeof value === "function" ||
    typeof value === "symbol"
  ) {
    return undefined;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (depth >= MAX_DEPTH) {
    return "[MAX_DEPTH]";
  }
  if (seen.has(value)) {
    return "[CIRCULAR]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_LENGTH)
      .map((item) => sanitizeNode(item, depth + 1, seen));
  }

  const out: Record<string, unknown> = {};
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      continue;
    }
    const entry = (value as Record<string, unknown>)[key];
    if (typeof entry === "undefined") {
      continue;
    }
    if (isSensitiveAuditKey(key)) {
      out[key] = REDACTED;
      continue;
    }
    const sanitized = sanitizeNode(entry, depth + 1, seen);
    if (typeof sanitized !== "undefined") {
      out[key] = sanitized;
    }
  }
  return out;
}

export function redactAuditDiff(
  input: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {};
  }
  const seen = new WeakSet<object>();
  const result = sanitizeNode(input, 0, seen);
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return {};
  }
  return result as Record<string, unknown>;
}
