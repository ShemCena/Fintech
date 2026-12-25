import { NextResponse } from "next/server";
import { CORRELATION_HEADER } from "./correlation";
import { AppError } from "./errors";

export const MAX_JSON_BODY_BYTES = 262_144; // 256 KiB

export function jsonOk<T>(
  data: T,
  correlationId: string,
  options?: { status?: number; headers?: HeadersInit },
) {
  const res = NextResponse.json(
    { data, correlationId },
    { status: options?.status ?? 200, headers: options?.headers },
  );
  res.headers.set(CORRELATION_HEADER, correlationId);
  return res;
}

export async function readBoundedText(
  req: Request,
  maxBytes: number = MAX_JSON_BODY_BYTES,
): Promise<string> {
  const lenHeader = req.headers.get("content-length");
  if (lenHeader !== null) {
    const declared = Number.parseInt(lenHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new AppError("PAYLOAD_TOO_LARGE", "Request body exceeds size limit.");
    }
  }
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new AppError("PAYLOAD_TOO_LARGE", "Request body exceeds size limit.");
  }
  return text;
}

export async function readJsonBody(
  req: Request,
  maxBytes: number = MAX_JSON_BODY_BYTES,
): Promise<unknown> {
  const raw = await readBoundedText(req, maxBytes);
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new AppError("VALIDATION_ERROR", "Request body must be valid JSON.");
  }
}

export function requireIdempotencyKey(req: Request): string {
  const key = req.headers.get("idempotency-key")?.trim() ?? "";
  if (key.length < 8 || key.length > 128 || /\s/.test(key)) {
    throw new AppError(
      "VALIDATION_ERROR",
      "A valid Idempotency-Key header (8-128 non-whitespace chars) is required.",
    );
  }
  return key;
}
