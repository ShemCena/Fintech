import { AppError } from "./errors";

export interface CursorPayload {
  ts: number; // Unix epoch ms
  id: string;
}

export interface PageParams {
  cursor: CursorPayload | null;
  limit: number;
}

export function encodeCursor(payload: CursorPayload): string {
  const json = JSON.stringify({ ts: payload.ts, id: payload.id });
  return Buffer.from(json, "utf8").toString("base64url");
}

export function decodeCursor(raw: string | null | undefined): CursorPayload | null {
  if (!raw) {
    return null;
  }
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    const parsed = JSON.parse(decoded) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as { ts?: unknown }).ts !== "number" ||
      !Number.isInteger((parsed as { ts: number }).ts) ||
      typeof (parsed as { id?: unknown }).id !== "string" ||
      (parsed as { id: string }).id.length === 0 ||
      (parsed as { id: string }).id.length > 128
    ) {
      throw new Error("invalid cursor shape");
    }
    return {
      ts: (parsed as { ts: number }).ts,
      id: (parsed as { id: string }).id,
    };
  } catch {
    throw new AppError("VALIDATION_ERROR", "Invalid pagination cursor.");
  }
}

export function parsePageParams(
  searchParams: URLSearchParams,
  options?: { defaultLimit?: number; maxLimit?: number },
): PageParams {
  const defaultLimit = options?.defaultLimit ?? 25;
  const maxLimit = options?.maxLimit ?? 100;
  const rawLimit = searchParams.get("limit");
  let limit = defaultLimit;
  if (rawLimit !== null && rawLimit !== "") {
    if (!/^[0-9]+$/.test(rawLimit)) {
      throw new AppError("VALIDATION_ERROR", "Pagination limit must be an integer.");
    }
    const parsed = Number.parseInt(rawLimit, 10);
    if (parsed < 1 || parsed > maxLimit) {
      throw new AppError(
        "VALIDATION_ERROR",
        `Pagination limit must be between 1 and ${maxLimit}.`,
      );
    }
    limit = parsed;
  }
  return {
    cursor: decodeCursor(searchParams.get("cursor")),
    limit,
  };
}
