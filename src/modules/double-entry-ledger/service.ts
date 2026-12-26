import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { fromDbInt, toPositiveSafeDbInt } from "@/lib/codecs";
import { classifyFintechDbError } from "@/lib/db-errors";
import {
  getCurrencyMeta,
  type CurrencyCode,
  type Money,
  createMoney,
  toMoneyDto,
  type MoneyDto,
} from "@/lib/money";
import { buildAuditInsertStatement } from "@/modules/audit-compliance";
import { AppError, decodeCursor, encodeCursor } from "@/modules/core-runtime";
import {
  buildCreateLedgerAccountStatements,
  buildJournalBatchStatements,
  findHoldById,
  findJournalById,
  findLedgerAccountByCode,
  findLedgerAccountById,
  findLedgerBalance,
  listJournalEntries,
  listJournalsCursor,
  type CreateLedgerAccountInput,
  type EntryDirection,
  type JournalType,
  type LedgerAccountRow,
  type LedgerEntryRow,
  type LedgerHoldRow,
  type LedgerJournalRow,
} from "./repository";

export interface LedgerPostLineInput {
  accountId: string;
  direction: EntryDirection;
  amountMinor: bigint;
  currency: CurrencyCode;
}

export interface PostJournalInput {
  tenantId: string;
  journalType: JournalType;
  currency: CurrencyCode;
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
  description: string;
  actorUserId?: string | null;
  correlationId: string;
  lines: readonly LedgerPostLineInput[];
  extraStatements?: readonly BatchableStatement[];
}

export interface PostedJournalResult {
  journalId: string;
  currency: CurrencyCode;
  totalMinor: bigint;
  entryCount: number;
}

export interface WalletLedgerPairIds {
  availableAccountId: string;
  heldAccountId: string;
}

/**
 * Builds paired `wallet:<walletId>:available` and `wallet:<walletId>:held`
 * liability COA accounts + companion `ledger_account_balances` rows so callers
 * (`accounts-wallets`) seed both inside the exact same `db.batch()`.
 */
export function buildWalletLedgerPairStatements(params: {
  tenantId: string;
  walletId: string;
  currency: CurrencyCode;
  nowMs?: number;
}): { ids: WalletLedgerPairIds; statements: BatchableStatement[] } {
  const availableAccountId = crypto.randomUUID();
  const heldAccountId = crypto.randomUUID();
  const nowMs = params.nowMs ?? Date.now();
  const statements: BatchableStatement[] = [
    ...buildCreateLedgerAccountStatements({
      id: availableAccountId,
      tenantId: params.tenantId,
      walletId: params.walletId,
      code: `wallet:${params.walletId}:available`,
      name: `Wallet ${params.walletId} Available (${params.currency})`,
      accountType: "liability",
      currency: params.currency,
      allowNegative: false,
      nowMs,
    }),
    ...buildCreateLedgerAccountStatements({
      id: heldAccountId,
      tenantId: params.tenantId,
      walletId: params.walletId,
      code: `wallet:${params.walletId}:held`,
      name: `Wallet ${params.walletId} Held (${params.currency})`,
      accountType: "liability",
      currency: params.currency,
      allowNegative: false,
      nowMs,
    }),
  ];
  return {
    ids: { availableAccountId, heldAccountId },
    statements,
  };
}

function mapDbErrorToAppError(err: unknown): AppError {
  const mapped = classifyFintechDbError(err);
  const code =
    mapped.code === "IDEMPOTENCY_CONFLICT"
      ? "IDEMPOTENCY_CONFLICT"
      : mapped.code === "ALREADY_REVERSED" || mapped.code === "UNIQUE_CONFLICT" || mapped.code === "LEDGER_IMMUTABLE"
        ? "CONFLICT"
        : mapped.code === "INSUFFICIENT_FUNDS" || mapped.code === "UNBALANCED_JOURNAL"
          ? "LIMIT_EXCEEDED"
          : mapped.status >= 500
            ? "INTERNAL_ERROR"
            : "VALIDATION_ERROR";
  return new AppError(code, `${mapped.code}: ${mapped.message}`, {
    status: mapped.status,
    cause: err,
  });
}

export async function createLedgerAccount(
  port: DbBatchPort,
  input: CreateLedgerAccountInput,
): Promise<{ id: string }> {
  const statements = buildCreateLedgerAccountStatements(input);
  try {
    await port.executeBatch(statements);
    return { id: input.id };
  } catch (err) {
    throw mapDbErrorToAppError(err);
  }
}

export async function ensureSystemAccount(
  port: DbBatchPort,
  params: {
    tenantId: string;
    code: string;
    name: string;
    accountType: "asset" | "liability" | "equity" | "revenue" | "expense";
    currency: CurrencyCode;
    allowNegative?: boolean;
  },
): Promise<LedgerAccountRow> {
  const existing = await findLedgerAccountByCode(port, params.tenantId, params.code);
  if (existing) {
    return existing;
  }
  const id = crypto.randomUUID();
  await port.executeBatch(
    buildCreateLedgerAccountStatements({
      id,
      tenantId: params.tenantId,
      walletId: null,
      code: params.code,
      name: params.name,
      accountType: params.accountType,
      currency: params.currency,
      allowNegative: params.allowNegative ?? true,
    }),
  );
  const created = await findLedgerAccountById(port, params.tenantId, id);
  if (!created) {
    throw new AppError("INTERNAL_ERROR", "Failed to load created system account");
  }
  return created;
}

export async function postJournalBatch(
  port: DbBatchPort,
  input: PostJournalInput,
): Promise<PostedJournalResult> {
  const accountMap = new Map<string, LedgerAccountRow>();
  for (const line of input.lines) {
    if (accountMap.has(line.accountId)) continue;
    const row = await findLedgerAccountById(port, input.tenantId, line.accountId);
    if (!row) {
      throw new AppError("NOT_FOUND", `Ledger account ${line.accountId} not found`);
    }
    accountMap.set(line.accountId, row);
  }

  const journalId = crypto.randomUUID();
  const { statements, totalDebitMinor } = buildJournalBatchStatements({
    journalId,
    tenantId: input.tenantId,
    journalType: input.journalType,
    currency: input.currency,
    referenceType: input.referenceType,
    referenceId: input.referenceId,
    idempotencyKey: input.idempotencyKey,
    description: input.description,
    actorUserId: input.actorUserId ?? null,
    correlationId: input.correlationId,
    lines: input.lines.map((line) => ({
      accountId: line.accountId,
      normalBalance: accountMap.get(line.accountId)!.normal_balance,
      direction: line.direction,
      amountMinor: line.amountMinor,
      currency: line.currency,
    })),
  });

  if (input.extraStatements?.length) {
    statements.push(...input.extraStatements);
  }

  statements.push(
    await buildAuditInsertStatement({
      tenantId: input.tenantId,
      actorUserId: input.actorUserId ?? null,
      action: "ledger.journal_posted",
      entityType: "ledger_journal",
      entityId: journalId,
      diffSummary: {
        journalType: input.journalType,
        currency: input.currency,
        totalMinor: totalDebitMinor.toString(),
        referenceType: input.referenceType,
        referenceId: input.referenceId,
      },
      correlationId: input.correlationId,
    }),
  );

  try {
    await port.executeBatch(statements);
  } catch (err) {
    throw mapDbErrorToAppError(err);
  }

  return {
    journalId,
    currency: input.currency,
    totalMinor: totalDebitMinor,
    entryCount: input.lines.length,
  };
}

export async function createHold(
  port: DbBatchPort,
  params: {
    tenantId: string;
    walletId: string;
    transferId?: string | null;
    availableAccountId: string;
    heldAccountId: string;
    amountMinor: bigint;
    currency: CurrencyCode;
    idempotencyKey: string;
    actorUserId?: string | null;
    correlationId: string;
    expiresAtMs?: number | null;
  },
): Promise<{ holdId: string; journalId: string }> {
  const meta = getCurrencyMeta(params.currency);
  const holdId = crypto.randomUUID();
  const journalId = crypto.randomUUID();
  const nowMs = Date.now();

  const { statements } = buildJournalBatchStatements({
    journalId,
    tenantId: params.tenantId,
    journalType: "hold",
    currency: meta.code,
    referenceType: params.transferId ? "transfer" : "hold",
    referenceId: params.transferId ?? holdId,
    idempotencyKey: params.idempotencyKey,
    description: `Hold funds for wallet ${params.walletId}`,
    actorUserId: params.actorUserId ?? null,
    correlationId: params.correlationId,
    lines: [
      {
        accountId: params.availableAccountId,
        normalBalance: "credit",
        direction: "debit",
        amountMinor: params.amountMinor,
        currency: meta.code,
      },
      {
        accountId: params.heldAccountId,
        normalBalance: "credit",
        direction: "credit",
        amountMinor: params.amountMinor,
        currency: meta.code,
      },
    ],
    nowMs,
  });

  statements.push({
    sql: `INSERT INTO "ledger_holds" (
            "id", "tenant_id", "wallet_id", "transfer_id",
            "available_account_id", "held_account_id",
            "amount_minor", "currency", "minor_unit_exponent",
            "status", "hold_journal_id", "expires_at", "version",
            "created_at", "updated_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, 1, ?, ?)`,
    params: [
      holdId,
      params.tenantId,
      params.walletId,
      params.transferId ?? null,
      params.availableAccountId,
      params.heldAccountId,
      toPositiveSafeDbInt(params.amountMinor, "amount_minor"),
      meta.code,
      meta.minorUnitExponent,
      journalId,
      params.expiresAtMs ?? null,
      nowMs,
      nowMs,
    ],
  });

  try {
    await port.executeBatch(statements);
    return { holdId, journalId };
  } catch (err) {
    throw mapDbErrorToAppError(err);
  }
}

export async function releaseHold(
  port: DbBatchPort,
  params: {
    tenantId: string;
    holdId: string;
    idempotencyKey: string;
    reason?: string;
    actorUserId?: string | null;
    correlationId: string;
  },
): Promise<{ holdId: string; releaseJournalId: string }> {
  const hold = await findHoldById(port, params.tenantId, params.holdId);
  if (!hold) {
    throw new AppError("NOT_FOUND", "Hold not found");
  }
  if (hold.status !== "active") {
    throw new AppError("CONFLICT", `Hold is already ${hold.status}`);
  }
  const amount = fromDbInt(hold.amount_minor, "amount_minor");
  const releaseJournalId = crypto.randomUUID();
  const nowMs = Date.now();

  const { statements } = buildJournalBatchStatements({
    journalId: releaseJournalId,
    tenantId: params.tenantId,
    journalType: "release",
    currency: hold.currency,
    referenceType: hold.transfer_id ? "transfer" : "hold",
    referenceId: hold.transfer_id ?? hold.id,
    idempotencyKey: params.idempotencyKey,
    description: params.reason ?? `Release hold ${hold.id}`,
    actorUserId: params.actorUserId ?? null,
    correlationId: params.correlationId,
    lines: [
      {
        accountId: hold.held_account_id,
        normalBalance: "credit",
        direction: "debit",
        amountMinor: amount,
        currency: hold.currency,
      },
      {
        accountId: hold.available_account_id,
        normalBalance: "credit",
        direction: "credit",
        amountMinor: amount,
        currency: hold.currency,
      },
    ],
    nowMs,
  });

  // `lh_resolution_chk` enforces release_journal_id IS NOT NULL for 'released'.
  // Omit status/version from WHERE so `trg_lh_before_update_cas` ALWAYS fires
  // and rolls back the entire D1/SQLite batch (including release journal) on race.
  statements.push({
    sql: `UPDATE "ledger_holds"
          SET "status" = 'released',
              "release_journal_id" = ?,
              "version" = ?,
              "updated_at" = ?
          WHERE "id" = ? AND "tenant_id" = ?`,
    params: [releaseJournalId, hold.version + 1, nowMs, hold.id, params.tenantId],
  });

  try {
    await port.executeBatch(statements);
    return { holdId: hold.id, releaseJournalId };
  } catch (err) {
    throw mapDbErrorToAppError(err);
  }
}

export async function captureHold(
  port: DbBatchPort,
  params: {
    tenantId: string;
    holdId: string;
    destinationAccountId: string;
    idempotencyKey: string;
    reason?: string;
    actorUserId?: string | null;
    correlationId: string;
  },
): Promise<{ holdId: string; captureJournalId: string }> {
  const hold = await findHoldById(port, params.tenantId, params.holdId);
  if (!hold) {
    throw new AppError("NOT_FOUND", "Hold not found");
  }
  if (hold.status !== "active") {
    throw new AppError("CONFLICT", `Hold is already ${hold.status}`);
  }
  const dest = await findLedgerAccountById(port, params.tenantId, params.destinationAccountId);
  if (!dest) {
    throw new AppError("NOT_FOUND", "Destination ledger account not found");
  }
  const amount = fromDbInt(hold.amount_minor, "amount_minor");
  const captureJournalId = crypto.randomUUID();
  const nowMs = Date.now();

  const { statements } = buildJournalBatchStatements({
    journalId: captureJournalId,
    tenantId: params.tenantId,
    journalType: "settlement",
    currency: hold.currency,
    referenceType: hold.transfer_id ? "transfer" : "hold",
    referenceId: hold.transfer_id ?? hold.id,
    idempotencyKey: params.idempotencyKey,
    description: params.reason ?? `Capture hold ${hold.id}`,
    actorUserId: params.actorUserId ?? null,
    correlationId: params.correlationId,
    lines: [
      {
        accountId: hold.held_account_id,
        normalBalance: "credit",
        direction: "debit",
        amountMinor: amount,
        currency: hold.currency,
      },
      {
        accountId: dest.id,
        normalBalance: dest.normal_balance,
        direction: "credit",
        amountMinor: amount,
        currency: hold.currency,
      },
    ],
    nowMs,
  });

  // Omit status/version from WHERE so `trg_lh_before_update_cas` ALWAYS fires
  // and rolls back the entire D1/SQLite batch (including capture journal) on race.
  statements.push({
    sql: `UPDATE "ledger_holds"
          SET "status" = 'captured',
              "capture_journal_id" = ?,
              "version" = ?,
              "updated_at" = ?
          WHERE "id" = ? AND "tenant_id" = ?`,
    params: [captureJournalId, hold.version + 1, nowMs, hold.id, params.tenantId],
  });

  try {
    await port.executeBatch(statements);
    return { holdId: hold.id, captureJournalId };
  } catch (err) {
    throw mapDbErrorToAppError(err);
  }
}

export async function reverseJournal(
  port: DbBatchPort,
  params: {
    tenantId: string;
    journalId: string;
    idempotencyKey: string;
    reason: string;
    actorUserId?: string | null;
    correlationId: string;
  },
): Promise<PostedJournalResult> {
  const original = await findJournalById(port, params.tenantId, params.journalId);
  if (!original) {
    throw new AppError("NOT_FOUND", "Journal not found");
  }
  const origEntries = await listJournalEntries(port, params.tenantId, original.id);
  if (origEntries.length < 2) {
    throw new AppError("VALIDATION_ERROR", "Original journal has fewer than 2 entries", { status: 422 });
  }

  const accountMap = new Map<string, LedgerAccountRow>();
  for (const entry of origEntries) {
    if (accountMap.has(entry.account_id)) continue;
    const acct = await findLedgerAccountById(port, params.tenantId, entry.account_id);
    if (!acct) {
      throw new AppError("NOT_FOUND", `Ledger account ${entry.account_id} missing`);
    }
    accountMap.set(entry.account_id, acct);
  }

  const reversalId = crypto.randomUUID();
  const { statements, totalDebitMinor } = buildJournalBatchStatements({
    journalId: reversalId,
    tenantId: params.tenantId,
    journalType: "reversal",
    currency: original.currency,
    referenceType: "ledger_journal",
    referenceId: original.id,
    idempotencyKey: params.idempotencyKey,
    reversesJournalId: original.id,
    description: `Reversal of ${original.id}: ${params.reason}`,
    actorUserId: params.actorUserId ?? null,
    correlationId: params.correlationId,
    lines: origEntries.map((entry) => ({
      accountId: entry.account_id,
      normalBalance: accountMap.get(entry.account_id)!.normal_balance,
      direction: entry.direction === "debit" ? "credit" : "debit",
      amountMinor: fromDbInt(entry.amount_minor, "amount_minor"),
      currency: entry.currency,
    })),
  });

  statements.push(
    await buildAuditInsertStatement({
      tenantId: params.tenantId,
      actorUserId: params.actorUserId ?? null,
      action: "ledger.journal_reversed",
      entityType: "ledger_journal",
      entityId: reversalId,
      diffSummary: {
        reversesJournalId: original.id,
        currency: original.currency,
        totalMinor: totalDebitMinor.toString(),
        reason: params.reason,
      },
      correlationId: params.correlationId,
    }),
  );

  try {
    await port.executeBatch(statements);
  } catch (err) {
    throw mapDbErrorToAppError(err);
  }

  return {
    journalId: reversalId,
    currency: original.currency,
    totalMinor: totalDebitMinor,
    entryCount: origEntries.length,
  };
}

export async function getAccountBalance(
  port: DbBatchPort,
  tenantId: string,
  accountId: string,
): Promise<{ account: LedgerAccountRow; balance: Money; dto: MoneyDto }> {
  const account = await findLedgerAccountById(port, tenantId, accountId);
  if (!account) {
    throw new AppError("NOT_FOUND", "Ledger account not found");
  }
  const bal = await findLedgerBalance(port, tenantId, accountId);
  if (!bal) {
    throw new AppError("INTERNAL_ERROR", "Missing ledger_account_balances row");
  }
  const money = createMoney(fromDbInt(bal.balance_minor, "balance_minor"), account.currency);
  return { account, balance: money, dto: toMoneyDto(money) };
}

export async function getJournalWithEntries(
  port: DbBatchPort,
  tenantId: string,
  journalId: string,
): Promise<{ journal: LedgerJournalRow; entries: LedgerEntryRow[] }> {
  const journal = await findJournalById(port, tenantId, journalId);
  if (!journal) {
    throw new AppError("NOT_FOUND", "Journal not found");
  }
  const entries = await listJournalEntries(port, tenantId, journalId);
  return { journal, entries };
}

export async function listLedgerJournals(
  port: DbBatchPort,
  params: { tenantId: string; limit?: number; cursor?: string | null },
): Promise<{ items: LedgerJournalRow[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(1, params.limit ?? 25), 100);
  const decoded = params.cursor ? decodeCursor(params.cursor) : null;
  const rows = await listJournalsCursor(port, {
    tenantId: params.tenantId,
    limit,
    cursorPostedAt: decoded?.ts,
    cursorId: decoded?.id,
  });
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor({ ts: last.posted_at, id: last.id }) : null;
  return { items, nextCursor };
}

export async function getHold(
  port: DbBatchPort,
  tenantId: string,
  holdId: string,
): Promise<LedgerHoldRow | null> {
  return findHoldById(port, tenantId, holdId);
}
