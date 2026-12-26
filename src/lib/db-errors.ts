interface ErrorChainEntry {
  message: string;
  code: string;
}

function collectErrorChain(err: unknown): ErrorChainEntry[] {
  const chain: ErrorChainEntry[] = [];
  let current: unknown = err;
  let depth = 0;

  while (current && typeof current === "object" && depth < 6) {
    const rec = current as Record<string, unknown>;
    const message = typeof rec.message === "string" ? rec.message : "";
    const code =
      typeof rec.code === "string"
        ? rec.code
        : typeof rec.errcode === "number"
          ? String(rec.errcode)
          : "";
    chain.push({ message, code });
    current = rec.cause;
    depth += 1;
  }

  return chain;
}

export function getDbErrorMessage(err: unknown): string {
  return collectErrorChain(err)
    .map((entry) => entry.message)
    .filter(Boolean)
    .join("\n");
}

export function getDbErrorCode(err: unknown): string | null {
  for (const entry of collectErrorChain(err)) {
    if (entry.code) {
      return entry.code;
    }
  }
  return null;
}

function matchesTarget(text: string, match?: string | RegExp): boolean {
  if (!match) return true;
  if (typeof match === "string") {
    return text.toLowerCase().includes(match.toLowerCase());
  }
  return match.test(text);
}

/**
 * Normalizes both Node `node:sqlite` (`err.code === "SQLITE_CONSTRAINT_UNIQUE"`)
 * and Cloudflare D1 (`Error("D1_ERROR: UNIQUE constraint failed: ...")` with no `err.code`).
 */
export function isUniqueConstraintError(
  err: unknown,
  match?: string | RegExp,
): boolean {
  const text = getDbErrorMessage(err);
  const code = getDbErrorCode(err);
  const isUnique =
    code === "SQLITE_CONSTRAINT_UNIQUE" ||
    code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
    code === "23505" ||
    /UNIQUE constraint failed|PRIMARY KEY constraint failed/i.test(text);
  return isUnique && matchesTarget(text, match);
}

export function isForeignKeyConstraintError(
  err: unknown,
  match?: string | RegExp,
): boolean {
  const text = getDbErrorMessage(err);
  const code = getDbErrorCode(err);
  const isFk =
    code === "SQLITE_CONSTRAINT_FOREIGNKEY" ||
    code === "23503" ||
    /FOREIGN KEY constraint failed/i.test(text);
  return isFk && matchesTarget(text, match);
}

export function isCheckConstraintError(
  err: unknown,
  match?: string | RegExp,
): boolean {
  const text = getDbErrorMessage(err);
  const code = getDbErrorCode(err);
  const isCheck =
    code === "SQLITE_CONSTRAINT_CHECK" ||
    code === "23514" ||
    /CHECK constraint failed/i.test(text);
  return isCheck && matchesTarget(text, match);
}

export function isLedgerImmutableError(err: unknown): boolean {
  const text = getDbErrorMessage(err);
  return /LEDGER_IMMUTABLE|AUDIT_LOGS_IMMUTABLE|TRANSFER_EVENTS_IMMUTABLE|LEDGER_SEALED/i.test(
    text,
  );
}

export function isInsufficientFundsError(err: unknown): boolean {
  const text = getDbErrorMessage(err);
  return isCheckConstraintError(err, /lab_nonneg_chk|balance_minor/i) || /lab_nonneg_chk/i.test(text);
}

export function isUnbalancedSealError(err: unknown): boolean {
  const text = getDbErrorMessage(err);
  return /SEAL_UNBALANCED_JOURNAL|SEAL_DEBIT_TOTAL_MISMATCH|SEAL_CREDIT_TOTAL_MISMATCH|SEAL_MIN_ENTRIES|SEAL_ENTRY_COUNT_MISMATCH|SEAL_DEBIT_SUM_OVERFLOW|SEAL_CREDIT_SUM_OVERFLOW|MIXED_CURRENCY_NOT_SUPPORTED/i.test(
    text,
  );
}

export function isBusyOrLockedError(err: unknown): boolean {
  const text = getDbErrorMessage(err);
  const code = getDbErrorCode(err);
  return (
    code === "SQLITE_BUSY" ||
    code === "SQLITE_LOCKED" ||
    /database is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(text)
  );
}

export type MappedDbError = {
  status: number;
  code: string;
  message: string;
};

export function classifyFintechDbError(err: unknown): MappedDbError {
  const text = getDbErrorMessage(err);
  if (isLedgerImmutableError(err)) {
    return {
      status: 409,
      code: "LEDGER_IMMUTABLE",
      message: "Immutable ledger/audit record cannot be modified or deleted",
    };
  }
  if (/HOLD_ALREADY_RESOLVED|HOLD_STALE_VERSION/i.test(text)) {
    return {
      status: 409,
      code: "HOLD_ALREADY_RESOLVED",
      message: "Hold has already been released, captured, or updated concurrently",
    };
  }
  if (/EXCEPTION_ALREADY_TERMINAL/i.test(text)) {
    return {
      status: 409,
      code: "EXCEPTION_ALREADY_TERMINAL",
      message: "Reconciliation exception is already resolved or waived",
    };
  }
  if (/TRANSFER_APPROVAL_REQUIRED/i.test(text)) {
    return {
      status: 409,
      code: "TRANSFER_APPROVAL_REQUIRED",
      message: "Approval is required before authorizing this transfer",
    };
  }
  if (/TRANSFER_APPROVAL_INVALID/i.test(text)) {
    return {
      status: 409,
      code: "TRANSFER_APPROVAL_INVALID",
      message: "Persisted approval record is invalid, unapproved, expired, mismatched, or violates SoD",
    };
  }
  if (/TRANSFER_STALE_VERSION/i.test(text)) {
    return {
      status: 409,
      code: "TRANSFER_STALE_VERSION",
      message: "Concurrent transfer transition conflict; retry with fresh state",
    };
  }
  if (/LEDGER_ACCOUNT_MISMATCH/i.test(text)) {
    return {
      status: 422,
      code: "LEDGER_ACCOUNT_MISMATCH",
      message: "Ledger entry account tenant, currency, exponent, or status does not match journal",
    };
  }
  if (/LEDGER_JOURNAL_MISMATCH/i.test(text)) {
    return {
      status: 422,
      code: "LEDGER_JOURNAL_MISMATCH",
      message: "Ledger entry tenant, currency, or exponent does not match journal",
    };
  }
  if (/SEAL_JOURNAL_MISMATCH/i.test(text)) {
    return {
      status: 422,
      code: "SEAL_JOURNAL_MISMATCH",
      message: "Ledger journal seal does not match parent journal tenant or currency",
    };
  }
  if (/REVERSAL_ORIGINAL_INVALID/i.test(text)) {
    return {
      status: 422,
      code: "REVERSAL_ORIGINAL_INVALID",
      message: "Original journal cannot be reversed (missing, cross-tenant, currency mismatch, or already a reversal)",
    };
  }
  if (isInsufficientFundsError(err)) {
    return {
      status: 422,
      code: "INSUFFICIENT_FUNDS",
      message: "Account has insufficient available balance",
    };
  }
  if (isUnbalancedSealError(err)) {
    return {
      status: 422,
      code: "UNBALANCED_JOURNAL",
      message: "Ledger journal failed atomic zero-sum seal verification",
    };
  }
  if (isUniqueConstraintError(err, /idempotency_keys/i)) {
    return {
      status: 409,
      code: "IDEMPOTENCY_CONFLICT",
      message: "Idempotency key already used",
    };
  }
  if (isUniqueConstraintError(err, /reverses/i)) {
    return {
      status: 409,
      code: "ALREADY_REVERSED",
      message: "Journal has already been reversed",
    };
  }
  if (isUniqueConstraintError(err)) {
    return {
      status: 409,
      code: "UNIQUE_CONFLICT",
      message: "Unique constraint violation",
    };
  }
  if (isCheckConstraintError(err)) {
    return {
      status: 400,
      code: "CHECK_CONSTRAINT_FAILED",
      message: "Database check constraint failed",
    };
  }
  if (isForeignKeyConstraintError(err)) {
    return {
      status: 400,
      code: "FOREIGN_KEY_FAILED",
      message: "Referenced record does not exist",
    };
  }
  return {
    status: 500,
    code: "DATABASE_ERROR",
    message: "Unexpected database error",
  };
}
