export type LogLevel = "debug" | "info" | "warn" | "error";

const REDACTED = "[REDACTED]";

const SENSITIVE_KEY_RE =
  /password|secret|token|apikey|api_key|authorization|cookie|pan|cvv|cvc|cardexpiry|securitycode|pin|iban|routing|accountnumber|bankaccount|bic|swift|sortcode|bsb|transitnumber|institutionnumber|taxid|ein|tin|ssn|dob|dateofbirth|passport|nationalid|driverslicense|email|phone|ip$/i;

const SECRET_VALUE_RES = [
  /\b(whsec|sk_live|sk_test|pk_live|pk_test|rk_live|rk_test|aa_int|ft_int)_[A-Za-z0-9_-]{8,}\b/g,
  /\b(sk-|ghp_|AIza|AKIA)[A-Za-z0-9_-]{12,}\b/g,
  /\b(?:\d[ -]*?){13,19}\b/g,
];

function sanitizeString(value: string): string {
  let out = value;
  for (const re of SECRET_VALUE_RES) {
    out = out.replace(re, REDACTED);
  }
  return out;
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 6) {
    return "[TRUNCATED]";
  }
  if (typeof value === "string") {
    return sanitizeString(value);
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1));
  }
  if (value && typeof value === "object") {
    const clean: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      clean[key] = SENSITIVE_KEY_RE.test(key)
        ? REDACTED
        : sanitizeValue(entry, depth + 1);
    }
    return clean;
  }
  return value;
}

export function log(
  level: LogLevel,
  message: string,
  meta?: Record<string, unknown>,
): void {
  const payload = {
    ts: new Date().toISOString(),
    level,
    msg: sanitizeString(message),
    ...(meta ? (sanitizeValue(meta) as Record<string, unknown>) : {}),
  };
  const line = JSON.stringify(payload);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  debug: (msg: string, meta?: Record<string, unknown>) => log("debug", msg, meta),
  info: (msg: string, meta?: Record<string, unknown>) => log("info", msg, meta),
  warn: (msg: string, meta?: Record<string, unknown>) => log("warn", msg, meta),
  error: (msg: string, meta?: Record<string, unknown>) => log("error", msg, meta),
};
