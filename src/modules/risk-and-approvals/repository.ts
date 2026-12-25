// SPEC-SEC-03 & SPEC-F0-providers-and-approvals — D1 batch()-safe repository
// for `tenant_transfer_limits` and `approval_requests`.

import type { BatchableStatement, DbBatchPort } from "@/db/batch";
import { fromDbInt, toSafeDbInt } from "@/lib/codecs";
import type { TransferLimitRecord } from "./policy";

export type ApprovalRequestStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "invalidated"
  | "expired"
  | "cancelled";

export interface ApprovalRequestRow {
  id: string;
  tenant_id: string;
  subject_type: "transfer" | "ledger_reversal";
  subject_id: string;
  subject_version: number;
  payload_hash: string;
  currency: string;
  amount_minor: number;
  minor_unit_exponent: number;
  maker_user_id: string;
  checker_user_id: string | null;
  required_role_scope: string;
  reason: string;
  decision_note: string | null;
  policy_version: string;
  status: ApprovalRequestStatus;
  expires_at: number;
  decided_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface TransferLimitRow {
  id: string;
  tenant_id: string;
  currency: string;
  per_tx_limit_minor: number;
  daily_limit_minor: number;
  approval_threshold_minor: number;
  updated_by_user_id: string;
  updated_at: number;
}

export async function getTransferLimitRow(
  batch: DbBatchPort,
  tenantId: string,
  currency: string,
): Promise<TransferLimitRecord | null> {
  const row = await batch.queryFirst<TransferLimitRow>(
    `SELECT "id", "tenant_id", "currency", "per_tx_limit_minor",
            "daily_limit_minor", "approval_threshold_minor",
            "updated_by_user_id", "updated_at"
     FROM "tenant_transfer_limits"
     WHERE "tenant_id" = ? AND "currency" = ?
     LIMIT 1`,
    [tenantId, currency.toUpperCase()],
  );
  if (!row) return null;
  return {
    tenantId: row.tenant_id,
    currency: row.currency,
    perTxLimitMinor: fromDbInt(row.per_tx_limit_minor, "per_tx_limit_minor"),
    dailyLimitMinor: fromDbInt(row.daily_limit_minor, "daily_limit_minor"),
    approvalThresholdMinor: fromDbInt(
      row.approval_threshold_minor,
      "approval_threshold_minor",
    ),
  };
}

export async function listTransferLimitRows(
  batch: DbBatchPort,
  tenantId: string,
): Promise<TransferLimitRow[]> {
  return batch.queryAll<TransferLimitRow>(
    `SELECT "id", "tenant_id", "currency", "per_tx_limit_minor",
            "daily_limit_minor", "approval_threshold_minor",
            "updated_by_user_id", "updated_at"
     FROM "tenant_transfer_limits"
     WHERE "tenant_id" = ?
     ORDER BY "currency" ASC`,
    [tenantId],
  );
}

export function buildUpsertTransferLimitStatement(params: {
  id?: string;
  tenantId: string;
  currency: string;
  perTxLimitMinor: bigint;
  dailyLimitMinor: bigint;
  approvalThresholdMinor: bigint;
  updatedByUserId: string;
  nowMs?: number;
}): BatchableStatement {
  const nowMs = params.nowMs ?? Date.now();
  const ccy = params.currency.toUpperCase();
  return {
    sql: `INSERT INTO "tenant_transfer_limits" (
            "id", "tenant_id", "currency", "per_tx_limit_minor",
            "daily_limit_minor", "approval_threshold_minor",
            "updated_by_user_id", "updated_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT ("tenant_id", "currency") DO UPDATE SET
            "per_tx_limit_minor" = excluded."per_tx_limit_minor",
            "daily_limit_minor" = excluded."daily_limit_minor",
            "approval_threshold_minor" = excluded."approval_threshold_minor",
            "updated_by_user_id" = excluded."updated_by_user_id",
            "updated_at" = excluded."updated_at"`,
    params: [
      params.id ?? crypto.randomUUID(),
      params.tenantId,
      ccy,
      toSafeDbInt(params.perTxLimitMinor, "per_tx_limit_minor"),
      toSafeDbInt(params.dailyLimitMinor, "daily_limit_minor"),
      toSafeDbInt(params.approvalThresholdMinor, "approval_threshold_minor"),
      params.updatedByUserId,
      nowMs,
    ],
  };
}

export function buildCreateApprovalRequestStatement(params: {
  id?: string;
  tenantId: string;
  subjectType: "transfer" | "ledger_reversal";
  subjectId: string;
  subjectVersion: number;
  payloadHash: string;
  currency: string;
  amountMinor: bigint;
  minorUnitExponent: number;
  makerUserId: string;
  reason: string;
  policyVersion?: string;
  ttlSeconds?: number;
  nowMs?: number;
}): BatchableStatement {
  const nowMs = params.nowMs ?? Date.now();
  const expiresAtMs = nowMs + (params.ttlSeconds ?? 86_400) * 1000;
  return {
    sql: `INSERT INTO "approval_requests" (
            "id", "tenant_id", "subject_type", "subject_id", "subject_version",
            "payload_hash", "currency", "amount_minor", "minor_unit_exponent",
            "maker_user_id", "required_role_scope", "reason", "policy_version",
            "status", "expires_at", "created_at", "updated_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OWNER|ADMIN|FINANCE|COMPLIANCE', ?, ?, 'pending', ?, ?, ?)`,
    params: [
      params.id ?? crypto.randomUUID(),
      params.tenantId,
      params.subjectType,
      params.subjectId,
      params.subjectVersion,
      params.payloadHash,
      params.currency.toUpperCase(),
      toSafeDbInt(params.amountMinor, "amount_minor"),
      params.minorUnitExponent,
      params.makerUserId,
      params.reason,
      params.policyVersion ?? "flat-v1",
      expiresAtMs,
      nowMs,
      nowMs,
    ],
  };
}

export function buildInvalidatePendingApprovalsStatement(params: {
  tenantId: string;
  subjectType: "transfer" | "ledger_reversal";
  subjectId: string;
  reason?: string;
  nowMs?: number;
}): BatchableStatement {
  const nowMs = params.nowMs ?? Date.now();
  return {
    sql: `UPDATE "approval_requests"
          SET "status" = 'invalidated',
              "decision_note" = ?,
              "updated_at" = ?
          WHERE "tenant_id" = ?
            AND "subject_type" = ?
            AND "subject_id" = ?
            AND "status" IN ('pending', 'approved')`,
    params: [
      params.reason ?? "SUBJECT_MODIFIED",
      nowMs,
      params.tenantId,
      params.subjectType,
      params.subjectId,
    ],
  };
}

export function buildMarkApprovalStatusStatement(params: {
  id: string;
  tenantId: string;
  nextStatus: "invalidated" | "expired" | "cancelled";
  note?: string;
  nowMs?: number;
}): BatchableStatement {
  const nowMs = params.nowMs ?? Date.now();
  return {
    sql: `UPDATE "approval_requests"
          SET "status" = ?,
              "decision_note" = COALESCE(?, "decision_note"),
              "updated_at" = ?
          WHERE "id" = ? AND "tenant_id" = ? AND "status" = 'pending'`,
    params: [params.nextStatus, params.note ?? null, nowMs, params.id, params.tenantId],
  };
}

export function buildDecideApprovalStatement(params: {
  id: string;
  tenantId: string;
  decision: "approved" | "rejected";
  expectedPayloadHash: string;
  checkerUserId: string;
  note?: string | null;
  nowMs?: number;
}): BatchableStatement {
  const nowMs = params.nowMs ?? Date.now();
  return {
    sql: `UPDATE "approval_requests"
          SET "status" = ?,
              "checker_user_id" = ?,
              "decision_note" = ?,
              "decided_at" = ?,
              "updated_at" = ?
          WHERE "id" = ?
            AND "tenant_id" = ?
            AND "status" = 'pending'
            AND "payload_hash" = ?
            AND "maker_user_id" <> ?
            AND "expires_at" > ?`,
    params: [
      params.decision,
      params.checkerUserId,
      params.note ?? null,
      nowMs,
      nowMs,
      params.id,
      params.tenantId,
      params.expectedPayloadHash,
      params.checkerUserId,
      nowMs,
    ],
  };
}

export async function getApprovalRequestById(
  batch: DbBatchPort,
  tenantId: string,
  approvalId: string,
): Promise<ApprovalRequestRow | null> {
  return batch.queryFirst<ApprovalRequestRow>(
    `SELECT * FROM "approval_requests" WHERE "id" = ? AND "tenant_id" = ? LIMIT 1`,
    [approvalId, tenantId],
  );
}

export async function listApprovalRequestRows(params: {
  batch: DbBatchPort;
  tenantId: string;
  status?: ApprovalRequestStatus;
  cursor?: { ts: number; id: string } | null;
  limit: number;
}): Promise<ApprovalRequestRow[]> {
  const clauses: string[] = [`"tenant_id" = ?`];
  const values: (string | number | null)[] = [params.tenantId];

  if (params.status) {
    clauses.push(`"status" = ?`);
    values.push(params.status);
  }
  if (params.cursor) {
    clauses.push(`("created_at" < ? OR ("created_at" = ? AND "id" < ?))`);
    values.push(params.cursor.ts, params.cursor.ts, params.cursor.id);
  }
  values.push(Math.min(Math.max(params.limit, 1), 100) + 1);

  return params.batch.queryAll<ApprovalRequestRow>(
    `SELECT * FROM "approval_requests"
     WHERE ${clauses.join(" AND ")}
     ORDER BY "created_at" DESC, "id" DESC
     LIMIT ?`,
    values,
  );
}
