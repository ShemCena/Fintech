import { NextResponse } from "next/server";
import { ZodError } from "zod";
import type { IntegrationErrorCode } from "@contracts/v1";
import { logger } from "./logger";
import { redactStringValue } from "./redactor";

export type AppErrorCode = IntegrationErrorCode;

const STATUS_BY_CODE: Record<AppErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
  STALE_VERSION: 409,
  LIMIT_EXCEEDED: 422,
  APPROVAL_REQUIRED: 409,
  INVALID_TRANSITION: 409,
  SIGNATURE_INVALID: 401,
  TIMESTAMP_EXPIRED: 401,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
};

export interface ErrorDetail {
  path: string;
  message: string;
}

export class AppError extends Error {
  public readonly code: AppErrorCode;
  public readonly status: number;
  public readonly details?: ErrorDetail[];

  constructor(
    code: AppErrorCode,
    message: string,
    options?: { status?: number; details?: ErrorDetail[]; cause?: unknown },
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = "AppError";
    this.code = code;
    this.status = options?.status ?? STATUS_BY_CODE[code];
    this.details = options?.details;
  }
}

export function handleRouteError(err: unknown, correlationId: string) {
  if (err instanceof AppError) {
    return NextResponse.json(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
        correlationId,
      },
      { status: err.status },
    );
  }

  if (err instanceof ZodError) {
    const details: ErrorDetail[] = err.issues.map((issue) => ({
      path: issue.path.join(".") || "(root)",
      message: issue.message,
    }));
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR" satisfies AppErrorCode,
          message: "Request validation failed.",
          details,
        },
        correlationId,
      },
      { status: 400 },
    );
  }

  const rawMessage = err instanceof Error ? err.message : String(err);
  const rawName = err instanceof Error ? err.name : typeof err;
  const rawCode =
    err && typeof err === "object" && "code" in err && typeof err.code === "string"
      ? err.code
      : undefined;
  const rawStack =
    err instanceof Error && typeof err.stack === "string"
      ? redactStringValue(err.stack).split("\n").slice(0, 8).join("\n")
      : undefined;
  logger.error("Unhandled route error", {
    correlationId,
    errorName: rawName,
    ...(rawCode ? { errorCode: rawCode } : {}),
    message: redactStringValue(rawMessage),
    ...(rawStack ? { stack: rawStack } : {}),
  });

  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_ERROR" satisfies AppErrorCode,
        message: "An unexpected error occurred.",
      },
      correlationId,
    },
    { status: 500 },
  );
}
