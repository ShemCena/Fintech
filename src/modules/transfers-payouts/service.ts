import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import type { TransferKind, TransferStatus } from "@/db/schema/transfers";
import { fromDbInt, toPositiveSafeDbInt } from "@/lib/codecs";
import { classifyFintechDbError, isUniqueConstraintError } from "@/lib/db-errors";
import {
  assertCurrencyEnabled,
  getCurrencyMeta,
  type CurrencyCode,
} from "@/lib/money";
import {
  ProviderTimeoutError,
  type PayoutProvider,
} from "@/lib/providers/payout";
import { buildAuditInsertStatement } from "@/modules/audit-compliance";
import { AppError, decodeCursor, encodeCursor } from "@/modules/core-runtime";
import {
  buildJournalBatchStatements,
  ensureSystemAccount,
  findHoldById,
  findLedgerAccountById,
} from "@/modules/double-entry-ledger";
import {
  evaluateTransferPolicy,
  getApprovalRequestById,
} from "@/modules/risk-and-approvals";
import {
  buildTransferEventStatement,
  findTransferById,
  findTransferByIdempotencyKey,
  listTransferEvents,
  listTransfersCursor,
  type TransferEventRow,
  type TransferRow,
} from "./repository";
import {
  computeTransferPayloadHash,
  resolveNextTransferStatus,
  type TransferAction,
} from "./state-machine";

export interface CreateDraftTransferInput {
  tenantId: string;
  kind: TransferKind;
  sourceWalletId: string;
  sourceAvailableAccountId: string;
  sourceHeldAccountId: string;
  destinationWalletId?: string | null;
  destinationAccountId?: string | null;
  externalBeneficiaryRef?: string | null;
  amountMinor: bigint;
  currency: CurrencyCode;
  idempotencyKey: string;
  makerUserId: string;
  memo?: string | null;
  correlationId: string;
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

export async function createDraftTransfer(
  port: DbBatchPort,
  input: CreateDraftTransferInput,
): Promise<TransferRow> {
  const code = assertCurrencyEnabled(input.currency);
  const meta = getCurrencyMeta(code);
  const safeAmt = toPositiveSafeDbInt(input.amountMinor, "amount_minor");

  if (input.kind === "internal" && (!input.destinationWalletId || !input.destinationAccountId)) {
    throw new AppError("VALIDATION_ERROR", "Internal transfer requires destination wallet and ledger account");
  }
  if (input.kind === "external_payout" && !input.externalBeneficiaryRef) {
    throw new AppError("VALIDATION_ERROR", "External payout requires tokenized externalBeneficiaryRef");
  }

  const existing = await findTransferByIdempotencyKey(port, input.tenantId, input.idempotencyKey);
  if (existing) {
    const reqHash = await computeTransferPayloadHash({
      tenantId: input.tenantId,
      kind: input.kind,
      sourceWalletId: input.sourceWalletId,
      destinationWalletId: input.kind === "internal" ? (input.destinationWalletId ?? null) : null,
      externalBeneficiaryRef: input.kind === "external_payout" ? (input.externalBeneficiaryRef ?? null) : null,
      amountMinor: input.amountMinor.toString(),
      currency: meta.code,
      minorUnitExponent: meta.minorUnitExponent,
      memo: input.memo ?? null,
    });
    if (existing.payload_hash !== reqHash) {
      throw new AppError("IDEMPOTENCY_CONFLICT", "Idempotency-Key already used with different transfer payload");
    }
    return existing;
  }

  const payloadHash = await computeTransferPayloadHash({
    tenantId: input.tenantId,
    kind: input.kind,
    sourceWalletId: input.sourceWalletId,
    destinationWalletId: input.kind === "internal" ? (input.destinationWalletId ?? null) : null,
    externalBeneficiaryRef: input.kind === "external_payout" ? (input.externalBeneficiaryRef ?? null) : null,
    amountMinor: input.amountMinor.toString(),
    currency: meta.code,
    minorUnitExponent: meta.minorUnitExponent,
    memo: input.memo ?? null,
  });

  const id = crypto.randomUUID();
  const nowMs = Date.now();
  const statements: BatchableStatement[] = [
    {
      sql: `INSERT INTO "transfers" (
              "id", "tenant_id", "kind", "status",
              "source_wallet_id", "source_available_account_id", "source_held_account_id",
              "destination_wallet_id", "destination_account_id", "external_beneficiary_ref",
              "amount_minor", "currency", "minor_unit_exponent",
              "payload_hash", "idempotency_key", "requires_approval", "maker_user_id",
              "memo", "version", "aggregate_version", "created_at", "updated_at"
            ) VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1, 1, ?, ?)`,
      params: [
        id,
        input.tenantId,
        input.kind,
        input.sourceWalletId,
        input.sourceAvailableAccountId,
        input.sourceHeldAccountId,
        input.kind === "internal" ? (input.destinationWalletId ?? null) : null,
        input.destinationAccountId ?? null,
        input.kind === "external_payout" ? (input.externalBeneficiaryRef ?? null) : null,
        safeAmt,
        meta.code,
        meta.minorUnitExponent,
        payloadHash,
        input.idempotencyKey,
        input.makerUserId,
        input.memo ?? null,
        nowMs,
        nowMs,
      ],
    },
    buildTransferEventStatement({
      tenantId: input.tenantId,
      transferId: id,
      fromStatus: null,
      toStatus: "draft",
      aggregateVersion: 1,
      actorType: "user",
      actorId: input.makerUserId,
      reason: "draft_created",
      correlationId: input.correlationId,
      nowMs,
    }),
    await buildAuditInsertStatement({
      tenantId: input.tenantId,
      actorUserId: input.makerUserId,
      action: "transfer.created",
      entityType: "transfer",
      entityId: id,
      diffSummary: {
        kind: input.kind,
        currency: meta.code,
        amountMinor: input.amountMinor.toString(),
      },
      correlationId: input.correlationId,
    }),
  ];

  try {
    await port.executeBatch(statements);
  } catch (err) {
    if (isUniqueConstraintError(err, /transfers_tenant_idem_uidx/i)) {
      const winner = await findTransferByIdempotencyKey(port, input.tenantId, input.idempotencyKey);
      if (winner && winner.payload_hash === payloadHash) {
        return winner;
      }
      throw new AppError("IDEMPOTENCY_CONFLICT", "Idempotency-Key already used with different payload");
    }
    throw mapDbErrorToAppError(err);
  }

  const created = await findTransferById(port, input.tenantId, id);
  if (!created) {
    throw new AppError("INTERNAL_ERROR", "Failed to read created transfer");
  }
  return created;
}

export interface TransitionTransferInput {
  tenantId: string;
  transferId: string;
  action: TransferAction;
  actorType?: "user" | "system" | "provider_webhook";
  actorId?: string | null;
  reason?: string | null;
  correlationId: string;
  expectedVersion?: number;
  // Optional payloads for specific actions
  edit?: {
    amountMinor?: bigint;
    memo?: string | null;
    externalBeneficiaryRef?: string | null;
  };
  approval?: {
    approvalId: string;
    approvedPayloadHash: string;
    checkerUserId: string;
  };
  provider?: PayoutProvider;
  providerSettlementRef?: string | null;
  providerTransferRef?: string | null;
  failureCode?: string | null;
  failureReason?: string | null;
}

export async function transitionTransfer(
  port: DbBatchPort,
  input: TransitionTransferInput,
): Promise<TransferRow> {
  const current = await findTransferById(port, input.tenantId, input.transferId);
  if (!current) {
    throw new AppError("NOT_FOUND", "Transfer not found");
  }
  if (input.expectedVersion !== undefined && current.version !== input.expectedVersion) {
    throw new AppError("STALE_VERSION", "Transfer version mismatch");
  }

  const targetStatus = resolveNextTransferStatus(
    current.status,
    input.action,
    current.kind,
  );
  if (!targetStatus) {
    throw new AppError(
      "INVALID_TRANSITION",
      `Illegal transfer transition: ${current.status} --(${input.action})--> ?`,
    );
  }

  const nowMs = Date.now();
  const nextVersion = current.version + 1;
  const nextAggVersion = current.aggregate_version + 1;
  const amount = fromDbInt(current.amount_minor, "amount_minor");
  const statements: BatchableStatement[] = [];
  const actorType = input.actorType ?? "user";
  let eventJournalId: string | null = null;

  const setClauses: string[] = [
    `"status" = ?`,
    `"version" = ?`,
    `"aggregate_version" = ?`,
    `"updated_at" = ?`,
  ];
  const setParams: (string | number | null)[] = [
    targetStatus,
    nextVersion,
    nextAggVersion,
    nowMs,
  ];

  // Action-specific invariants and atomic double-entry postings
  if (input.action === "edit_draft") {
    const newAmt = input.edit?.amountMinor ?? amount;
    const newMemo =
      input.edit && "memo" in input.edit ? (input.edit.memo ?? null) : current.memo;
    const newExtRef =
      input.edit && "externalBeneficiaryRef" in input.edit
        ? (input.edit.externalBeneficiaryRef ?? null)
        : current.external_beneficiary_ref;
    const newHash = await computeTransferPayloadHash({
      tenantId: current.tenant_id,
      kind: current.kind,
      sourceWalletId: current.source_wallet_id,
      destinationWalletId: current.destination_wallet_id,
      externalBeneficiaryRef: newExtRef,
      amountMinor: newAmt.toString(),
      currency: current.currency,
      minorUnitExponent: current.minor_unit_exponent,
      memo: newMemo,
    });
    setClauses.push(
      `"amount_minor" = ?`,
      `"memo" = ?`,
      `"external_beneficiary_ref" = ?`,
      `"payload_hash" = ?`,
      `"approved_payload_hash" = NULL`,
      `"approval_id" = NULL`,
    );
    setParams.push(
      toPositiveSafeDbInt(newAmt, "amount_minor"),
      newMemo,
      newExtRef,
      newHash,
    );
    // Atomically invalidate any pending approval on edit (FD-004, SPEC-SEC-03).
    if (current.status === "pending_approval") {
      statements.push({
        sql: `UPDATE "approval_requests"
              SET "status" = 'invalidated', "updated_at" = ?
              WHERE "tenant_id" = ? AND "subject_type" = 'transfer'
                AND "subject_id" = ? AND "status" = 'pending'`,
        params: [nowMs, current.tenant_id, current.id],
      });
    }
  } else if (input.action === "route_approval") {
    setClauses.push(`"requires_approval" = 1`);
  } else if (input.action === "auto_authorize" || input.action === "approve") {
    if (input.action === "auto_authorize") {
      if (current.requires_approval === 1) {
        throw new AppError(
          "APPROVAL_REQUIRED",
          "Transfer requires dual-control approval and cannot be auto-authorized",
          { status: 409 },
        );
      }
      const utcNow = new Date(nowMs);
      const startOfDayMs = Date.UTC(
        utcNow.getUTCFullYear(),
        utcNow.getUTCMonth(),
        utcNow.getUTCDate(),
      );
      const dailyRow = await port.queryFirst<{ total: number | null }>(
        `SELECT COALESCE(SUM("amount_minor"), 0) AS "total"
         FROM "transfers"
         WHERE "tenant_id" = ?
           AND "currency" = ?
           AND "id" <> ?
           AND "status" IN ('authorized', 'processing', 'cancellation_pending', 'settled')
           AND COALESCE("authorized_at", "settled_at", "updated_at") >= ?`,
        [current.tenant_id, current.currency, current.id, startOfDayMs],
      );
      const dailySettledMinor = fromDbInt(dailyRow?.total ?? 0, "daily_settled_minor");
      const policyDecision = await evaluateTransferPolicy(port, {
        tenantId: current.tenant_id,
        actorUserId: input.actorId ?? current.maker_user_id,
        subjectType: "transfer",
        currency: current.currency,
        amountMinor: amount,
        minorUnitExponent: current.minor_unit_exponent,
        dailySettledMinor,
      });
      if (policyDecision.outcome === "deny_limit_exceeded") {
        throw new AppError(
          "LIMIT_EXCEEDED",
          `${policyDecision.code}: Transfer exceeds tenant ${current.currency} limit`,
          { status: 422 },
        );
      }
      if (policyDecision.outcome === "require_approval") {
        throw new AppError(
          "APPROVAL_REQUIRED",
          `${policyDecision.reason}: Transfer exceeds auto-authorization threshold and must be routed for approval`,
          { status: 409 },
        );
      }
    }

    if (input.action === "approve") {
      if (!input.approval) {
        throw new AppError("VALIDATION_ERROR", "Approval decision metadata is required");
      }
      if (input.approval.checkerUserId === current.maker_user_id) {
        throw new AppError("FORBIDDEN", "SELF_APPROVAL_FORBIDDEN: Maker cannot approve own transfer");
      }
      if (input.approval.approvedPayloadHash !== current.payload_hash) {
        throw new AppError("CONFLICT", "APPROVAL_PAYLOAD_MISMATCH: Approval payloadHash does not match current transfer payload");
      }

      // Verify persisted approval_requests row (also enforced atomically by `trg_tr_approve_guard`).
      const approvalRow = await getApprovalRequestById(
        port,
        current.tenant_id,
        input.approval.approvalId,
      );
      if (!approvalRow) {
        throw new AppError(
          "CONFLICT",
          "TRANSFER_APPROVAL_INVALID: Approval request not found for this tenant",
        );
      }
      if (
        approvalRow.subject_type !== "transfer" ||
        approvalRow.subject_id !== current.id
      ) {
        throw new AppError(
          "CONFLICT",
          "TRANSFER_APPROVAL_INVALID: Approval request does not match this transfer",
        );
      }
      if (approvalRow.status !== "approved") {
        throw new AppError(
          "CONFLICT",
          `TRANSFER_APPROVAL_INVALID: Approval request status is '${approvalRow.status}', expected 'approved'`,
        );
      }
      if (approvalRow.payload_hash !== current.payload_hash) {
        throw new AppError(
          "CONFLICT",
          "APPROVAL_PAYLOAD_MISMATCH: Persisted approval payloadHash does not match current transfer payload",
        );
      }
      if (
        !approvalRow.checker_user_id ||
        approvalRow.checker_user_id === current.maker_user_id ||
        approvalRow.checker_user_id === approvalRow.maker_user_id
      ) {
        throw new AppError(
          "FORBIDDEN",
          "SELF_APPROVAL_FORBIDDEN: Persisted approval violates maker-checker separation of duties",
        );
      }
      if (approvalRow.expires_at <= nowMs) {
        throw new AppError(
          "CONFLICT",
          "APPROVAL_EXPIRED: Persisted approval request has expired",
        );
      }

      setClauses.push(`"approval_id" = ?`, `"approved_payload_hash" = ?`);
      setParams.push(input.approval.approvalId, input.approval.approvedPayloadHash);
    }

    // Reserve funds: DR wallet:available, CR wallet:held
    const holdId = crypto.randomUUID();
    const holdJournalId = crypto.randomUUID();
    eventJournalId = holdJournalId;
    const { statements: holdStmts } = buildJournalBatchStatements({
      journalId: holdJournalId,
      tenantId: current.tenant_id,
      journalType: "hold",
      currency: current.currency,
      referenceType: "transfer",
      referenceId: current.id,
      idempotencyKey: `tr:${current.id}:hold`,
      description: `Authorize hold for transfer ${current.id}`,
      actorUserId: input.actorId ?? null,
      correlationId: input.correlationId,
      lines: [
        {
          accountId: current.source_available_account_id,
          normalBalance: "credit",
          direction: "debit",
          amountMinor: amount,
          currency: current.currency,
        },
        {
          accountId: current.source_held_account_id,
          normalBalance: "credit",
          direction: "credit",
          amountMinor: amount,
          currency: current.currency,
        },
      ],
      nowMs,
    });
    statements.push(...holdStmts, {
      sql: `INSERT INTO "ledger_holds" (
              "id", "tenant_id", "wallet_id", "transfer_id",
              "available_account_id", "held_account_id",
              "amount_minor", "currency", "minor_unit_exponent",
              "status", "hold_journal_id", "version", "created_at", "updated_at"
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 1, ?, ?)`,
      params: [
        holdId,
        current.tenant_id,
        current.source_wallet_id,
        current.id,
        current.source_available_account_id,
        current.source_held_account_id,
        current.amount_minor,
        current.currency,
        current.minor_unit_exponent,
        holdJournalId,
        nowMs,
        nowMs,
      ],
    });
    setClauses.push(`"hold_id" = ?`, `"hold_journal_id" = ?`, `"authorized_at" = ?`);
    setParams.push(holdId, holdJournalId, nowMs);
  } else if (input.action === "dispatch" && current.kind === "internal") {
    if (!current.hold_id || !current.destination_account_id) {
      throw new AppError("CONFLICT", "Internal dispatch requires active hold and destination account");
    }
    const hold = await findHoldById(port, current.tenant_id, current.hold_id);
    const dest = await findLedgerAccountById(port, current.tenant_id, current.destination_account_id);
    if (!hold || hold.status !== "active" || !dest) {
      throw new AppError("CONFLICT", "Active hold or destination account unavailable");
    }
    const settlementJournalId = crypto.randomUUID();
    eventJournalId = settlementJournalId;
    const { statements: settleStmts } = buildJournalBatchStatements({
      journalId: settlementJournalId,
      tenantId: current.tenant_id,
      journalType: "settlement",
      currency: current.currency,
      referenceType: "transfer",
      referenceId: current.id,
      idempotencyKey: `tr:${current.id}:settle`,
      description: `Settle internal transfer ${current.id}`,
      actorUserId: input.actorId ?? null,
      correlationId: input.correlationId,
      lines: [
        {
          accountId: current.source_held_account_id,
          normalBalance: "credit",
          direction: "debit",
          amountMinor: amount,
          currency: current.currency,
        },
        {
          accountId: dest.id,
          normalBalance: dest.normal_balance,
          direction: "credit",
          amountMinor: amount,
          currency: current.currency,
        },
      ],
      nowMs,
    });
    statements.push(...settleStmts, {
      sql: `UPDATE "ledger_holds"
            SET "status" = 'captured', "capture_journal_id" = ?, "version" = ?, "updated_at" = ?
            WHERE "id" = ? AND "tenant_id" = ?`,
      params: [settlementJournalId, hold.version + 1, nowMs, hold.id, current.tenant_id],
    });
    setClauses.push(
      `"settlement_journal_id" = ?`,
      `"dispatched_at" = ?`,
      `"settled_at" = ?`,
    );
    setParams.push(settlementJournalId, nowMs, nowMs);
  } else if (input.action === "dispatch" && current.kind === "external_payout") {
    // Hold stays ACTIVE during processing! Provider call executes AFTER commit.
    setClauses.push(`"dispatched_at" = ?`, `"provider_name" = ?`);
    setParams.push(nowMs, input.provider?.name ?? "mock_payout");
  } else if (
    input.action === "provider_settled" ||
    input.action === "already_settled"
  ) {
    if (!current.hold_id) {
      throw new AppError("CONFLICT", "Settlement requires active hold");
    }
    const hold = await findHoldById(port, current.tenant_id, current.hold_id);
    if (!hold || hold.status !== "active") {
      throw new AppError("CONFLICT", "Hold is not active");
    }
    const clearing = await ensureSystemAccount(port, {
      tenantId: current.tenant_id,
      code: `payout_clearing:${current.currency}`,
      name: `Payout Clearing (${current.currency})`,
      accountType: "asset",
      currency: current.currency,
      allowNegative: true,
    });
    const settlementJournalId = crypto.randomUUID();
    eventJournalId = settlementJournalId;
    const { statements: settleStmts } = buildJournalBatchStatements({
      journalId: settlementJournalId,
      tenantId: current.tenant_id,
      journalType: "settlement",
      currency: current.currency,
      referenceType: "transfer",
      referenceId: current.id,
      idempotencyKey: `tr:${current.id}:settle`,
      description: `Settle external payout ${current.id}`,
      actorUserId: input.actorId ?? null,
      correlationId: input.correlationId,
      lines: [
        {
          accountId: current.source_held_account_id,
          normalBalance: "credit",
          direction: "debit",
          amountMinor: amount,
          currency: current.currency,
        },
        {
          accountId: clearing.id,
          normalBalance: clearing.normal_balance,
          direction: "credit",
          amountMinor: amount,
          currency: current.currency,
        },
      ],
      nowMs,
    });
    statements.push(...settleStmts, {
      sql: `UPDATE "ledger_holds"
            SET "status" = 'captured', "capture_journal_id" = ?, "version" = ?, "updated_at" = ?
            WHERE "id" = ? AND "tenant_id" = ?`,
      params: [settlementJournalId, hold.version + 1, nowMs, hold.id, current.tenant_id],
    });
    setClauses.push(
      `"settlement_journal_id" = ?`,
      `"settled_at" = ?`,
      `"provider_settlement_ref" = COALESCE(?, "provider_settlement_ref")`,
    );
    setParams.push(
      settlementJournalId,
      nowMs,
      input.providerSettlementRef ?? `settle_${current.id.slice(0, 8)}`,
    );
  } else if (
    (input.action === "cancel" && current.status === "authorized") ||
    input.action === "provider_failed" ||
    input.action === "cancel_confirmed"
  ) {
    // Release active hold cleanly back to wallet:available
    if (current.hold_id) {
      const hold = await findHoldById(port, current.tenant_id, current.hold_id);
      if (hold && hold.status === "active") {
        const releaseJournalId = crypto.randomUUID();
        eventJournalId = releaseJournalId;
        const { statements: relStmts } = buildJournalBatchStatements({
          journalId: releaseJournalId,
          tenantId: current.tenant_id,
          journalType: "release",
          currency: current.currency,
          referenceType: "transfer",
          referenceId: current.id,
          idempotencyKey: `tr:${current.id}:release`,
          description: `Release hold on ${input.action} for transfer ${current.id}`,
          actorUserId: input.actorId ?? null,
          correlationId: input.correlationId,
          lines: [
            {
              accountId: current.source_held_account_id,
              normalBalance: "credit",
              direction: "debit",
              amountMinor: amount,
              currency: current.currency,
            },
            {
              accountId: current.source_available_account_id,
              normalBalance: "credit",
              direction: "credit",
              amountMinor: amount,
              currency: current.currency,
            },
          ],
          nowMs,
        });
        statements.push(...relStmts, {
          sql: `UPDATE "ledger_holds"
                SET "status" = 'released', "release_journal_id" = ?, "version" = ?, "updated_at" = ?
                WHERE "id" = ? AND "tenant_id" = ?`,
          params: [releaseJournalId, hold.version + 1, nowMs, hold.id, current.tenant_id],
        });
        setClauses.push(`"release_journal_id" = ?`);
        setParams.push(releaseJournalId);
      }
    }
    if (targetStatus === "failed") {
      setClauses.push(`"failed_at" = ?`, `"failure_code" = ?`, `"failure_reason" = ?`);
      setParams.push(nowMs, input.failureCode ?? null, input.failureReason ?? null);
    } else if (targetStatus === "cancelled") {
      setClauses.push(`"cancelled_at" = ?`);
      setParams.push(nowMs);
    }
  } else if (targetStatus === "cancelled") {
    setClauses.push(`"cancelled_at" = ?`);
    setParams.push(nowMs);
    if (current.status === "pending_approval") {
      statements.push({
        sql: `UPDATE "approval_requests"
              SET "status" = 'cancelled', "updated_at" = ?
              WHERE "tenant_id" = ? AND "subject_type" = 'transfer'
                AND "subject_id" = ? AND "status" = 'pending'`,
        params: [nowMs, current.tenant_id, current.id],
      });
    }
  }

  // Note: request_cancel (processing -> cancellation_pending) intentionally keeps hold ACTIVE!

  if (input.providerTransferRef) {
    setClauses.push(`"provider_transfer_ref" = ?`);
    setParams.push(input.providerTransferRef);
  }

  // Atomic CAS update + UNIQUE(transfer_id, aggregate_version) event insert
  statements.push(
    {
      sql: `UPDATE "transfers"
            SET ${setClauses.join(", ")}
            WHERE "id" = ? AND "tenant_id" = ? AND "status" = ? AND "version" = ?`,
      params: [...setParams, current.id, current.tenant_id, current.status, current.version],
    },
    buildTransferEventStatement({
      tenantId: current.tenant_id,
      transferId: current.id,
      fromStatus: current.status,
      toStatus: targetStatus,
      aggregateVersion: nextAggVersion,
      actorType,
      actorId: input.actorId ?? null,
      reason: input.reason ?? input.action,
      journalId: eventJournalId,
      correlationId: input.correlationId,
      nowMs,
    }),
    await buildAuditInsertStatement({
      tenantId: current.tenant_id,
      actorUserId: actorType === "user" ? (input.actorId ?? null) : null,
      action: `transfer.${input.action}`,
      entityType: "transfer",
      entityId: current.id,
      diffSummary: {
        fromStatus: current.status,
        toStatus: targetStatus,
        aggregateVersion: nextAggVersion,
      },
      correlationId: input.correlationId,
    }),
  );

  try {
    await port.executeBatch(statements);
  } catch (err) {
    if (isUniqueConstraintError(err, /transfer_events_agg_ver_uidx/i)) {
      throw new AppError("STALE_VERSION", "Concurrent transfer transition conflict; retry with fresh state");
    }
    throw mapDbErrorToAppError(err);
  }

  let updated = await findTransferById(port, input.tenantId, current.id);
  if (!updated) {
    throw new AppError("INTERNAL_ERROR", "Failed to load updated transfer");
  }

  // External payout dispatch ALWAYS runs OUTSIDE the DB batch (zero ghost payouts).
  if (
    input.action === "dispatch" &&
    current.kind === "external_payout" &&
    input.provider
  ) {
    try {
      const res = await input.provider.initiatePayout({
        transferId: updated.id,
        tenantId: updated.tenant_id,
        idempotencyKey: updated.idempotency_key,
        currency: updated.currency,
        amountMinor: fromDbInt(updated.amount_minor, "amount_minor"),
        minorUnitExponent: updated.minor_unit_exponent,
        beneficiaryToken: updated.external_beneficiary_ref!,
        referenceNote: updated.memo ?? `Transfer ${updated.id}`,
      });

      if (res.state === "settled") {
        updated = await transitionTransfer(port, {
          tenantId: updated.tenant_id,
          transferId: updated.id,
          action: "provider_settled",
          actorType: "system",
          correlationId: input.correlationId,
          providerTransferRef: res.providerPayoutRef,
          providerSettlementRef: res.providerSettlementRef,
        });
      } else if (res.state === "failed") {
        updated = await transitionTransfer(port, {
          tenantId: updated.tenant_id,
          transferId: updated.id,
          action: "provider_failed",
          actorType: "system",
          correlationId: input.correlationId,
          providerTransferRef: res.providerPayoutRef,
          failureCode: res.failureCode,
          failureReason: res.failureCode,
        });
      } else if (res.providerPayoutRef) {
        // Persist provider ref while staying in `processing`.
        await port.executeBatch([
          {
            sql: `UPDATE "transfers" SET "provider_transfer_ref" = ?, "updated_at" = ? WHERE "id" = ? AND "tenant_id" = ?`,
            params: [res.providerPayoutRef, Date.now(), updated.id, updated.tenant_id],
          },
        ]);
        updated = (await findTransferById(port, updated.tenant_id, updated.id)) ?? updated;
      }
    } catch (err) {
      if (err instanceof ProviderTimeoutError) {
        // Ambiguous timeout: stay `processing` with hold ACTIVE; retry reuses SAME idempotencyKey!
        return updated;
      }
      throw err;
    }
  }

  return updated;
}

export async function getTransferWithEvents(
  port: DbBatchPort,
  tenantId: string,
  transferId: string,
): Promise<{ transfer: TransferRow; events: TransferEventRow[] }> {
  const transfer = await findTransferById(port, tenantId, transferId);
  if (!transfer) {
    throw new AppError("NOT_FOUND", "Transfer not found");
  }
  const events = await listTransferEvents(port, tenantId, transferId);
  return { transfer, events };
}

export async function listTransfers(
  port: DbBatchPort,
  params: {
    tenantId: string;
    status?: TransferStatus;
    kind?: TransferKind;
    currency?: CurrencyCode;
    accountId?: string;
    q?: string;
    limit?: number;
    cursor?: string | null;
  },
): Promise<{ items: TransferRow[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(1, params.limit ?? 25), 100);
  const decoded = params.cursor ? decodeCursor(params.cursor) : null;
  const rows = await listTransfersCursor(port, {
    tenantId: params.tenantId,
    status: params.status,
    kind: params.kind,
    currency: params.currency,
    accountId: params.accountId,
    q: params.q,
    limit,
    cursorCreatedAt: decoded?.ts,
    cursorId: decoded?.id,
  });
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor({ ts: last.created_at, id: last.id }) : null;
  return { items, nextCursor };
}
