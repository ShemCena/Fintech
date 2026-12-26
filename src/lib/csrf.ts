import { getEnv } from "@/lib/env";
import { AppError } from "@/lib/errors";

export interface MutationGuardOptions {
  requireJsonContentType?: boolean;
}

function parseOrigin(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

function isBearerAuthRequest(req: { headers: Pick<Headers, "get"> }): boolean {
  const auth = req.headers.get("authorization")?.trim() ?? "";
  return /^Bearer\s+\S+/i.test(auth);
}

/**
 * Enforces CSRF, Origin/Referer, Fetch Metadata, and Content-Type invariants
 * on mutating cookie-authenticated Fintech API handlers.
 *
 * Machine-to-machine Bearer API key requests are exempt (they do not rely on
 * ambient browser cookies). Signed inbound webhooks omit calling this guard.
 */
export function assertValidMutationRequest(
  req: { headers: Pick<Headers, "get"> },
  options: MutationGuardOptions = {},
): void {
  if (isBearerAuthRequest(req)) {
    return;
  }

  const { requireJsonContentType = true } = options;

  const secFetchSite = req.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    throw new AppError("FORBIDDEN", "Cross-site state-changing requests are forbidden.", {
      status: 403,
    });
  }

  const env = getEnv();
  const allowedOrigins = new Set<string>([
    new URL(env.BETTER_AUTH_URL).origin,
    new URL(env.FINTECH_APP_URL).origin,
  ]);
  const originHeader = req.headers.get("origin");
  const refererHeader = req.headers.get("referer");
  const secFetchMode = req.headers.get("sec-fetch-mode")?.trim();

  if (originHeader !== null) {
    const parsedOrigin = parseOrigin(originHeader);
    if (!parsedOrigin || !allowedOrigins.has(parsedOrigin)) {
      throw new AppError("FORBIDDEN", "Invalid request origin.", { status: 403 });
    }
  } else if (refererHeader !== null) {
    const parsedRefererOrigin = parseOrigin(refererHeader);
    if (!parsedRefererOrigin || !allowedOrigins.has(parsedRefererOrigin)) {
      throw new AppError("FORBIDDEN", "Invalid request referer.", { status: 403 });
    }
  } else if (secFetchMode) {
    throw new AppError(
      "FORBIDDEN",
      "Browser state-changing requests must include an Origin or Referer header.",
      { status: 403 },
    );
  }

  if (requireJsonContentType) {
    const contentType = req.headers.get("content-type")?.trim().toLowerCase() ?? "";
    const mediaType = contentType.split(";")[0]?.trim() ?? "";
    if (mediaType !== "application/json") {
      throw new AppError(
        "VALIDATION_ERROR",
        "Content-Type must be application/json.",
        { status: 415 },
      );
    }
  }
}
