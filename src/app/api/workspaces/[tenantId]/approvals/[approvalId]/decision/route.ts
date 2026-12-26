import { z } from "zod";
import { getBatchPort } from "@/db";
import { requireTenantActor } from "@/modules/auth-rbac";
import {
  AppError,
  assertValidMutationRequest,
  getCorrelationId,
  handleRouteError,
  jsonOk,
  readJsonBody,
} from "@/modules/core-runtime";
import {
  computeApprovalPayloadHash,
  decideApproval,
  type ApprovalRequestRow,
  type ApprovalSubjectPayload,
} from "@/modules/risk-and-approvals";

const uuidSchema = z.uuid();

async function loadLiveSubjectPayload(
  row: ApprovalRequestRow,
): Promise<ApprovalSubjectPayload | null> {
  const batch = getBatchPort();
  if (row.subject_type === "transfer") {
    const tr = await batch.queryFirst<{
      id: string;
      tenant_id: string;
      version: number;
      source_wallet_id: string;
      destination_wallet_id: string | null;
      external_beneficiary_ref: string | null;
      currency: string;
      amount_minor: number;
      minor_unit_exponent: number;
      memo: string | null;
    }>(
      `SELECT "id", "tenant_id", "version", "source_wallet_id",
              "destination_wallet_id", "external_beneficiary_ref", "currency",
              "amount_minor", "minor_unit_exponent", "memo"
       FROM "transfers"
       WHERE "id" = ? AND "tenant_id" = ?
       LIMIT 1`,
      [row.subject_id, row.tenant_id],
    );
    if (!tr) return null;
    return {
      subjectType: "transfer",
      subjectId: tr.id,
      subjectVersion: tr.version,
      tenantId: tr.tenant_id,
      sourceAccountId: tr.source_wallet_id,
      destinationAccountId:
        tr.destination_wallet_id ?? tr.external_beneficiary_ref ?? "external",
      currency: tr.currency,
      amountMinor: String(tr.amount_minor),
      minorUnitExponent: tr.minor_unit_exponent,
      purposeCode: tr.memo ?? null,
    };
  }

  const journal = await batch.queryFirst<{
    id: string;
    tenant_id: string;
    currency: string;
    minor_unit_exponent: number;
    reference_id: string;
    description: string;
  }>(
    `SELECT "id", "tenant_id", "currency", "minor_unit_exponent",
            "reference_id", "description"
     FROM "ledger_journals"
     WHERE "id" = ? AND "tenant_id" = ?
     LIMIT 1`,
    [row.subject_id, row.tenant_id],
  );
  if (!journal) return null;
  return {
    subjectType: "ledger_reversal",
    subjectId: journal.id,
    subjectVersion: row.subject_version,
    tenantId: journal.tenant_id,
    sourceAccountId: journal.reference_id,
    destinationAccountId: journal.id,
    currency: journal.currency,
    amountMinor: String(row.amount_minor),
    minorUnitExponent: journal.minor_unit_exponent,
    purposeCode: journal.description,
  };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ tenantId: string; approvalId: string }> },
) {
  const correlationId = getCorrelationId(request);
  try {
    assertValidMutationRequest(request);
    const { tenantId, approvalId } = await context.params;
    const actor = await requireTenantActor(request, tenantId);
    if (!uuidSchema.safeParse(approvalId).success) {
      throw new AppError("NOT_FOUND", "Approval request not found");
    }

    const rawBody = await readJsonBody(request);
    const batch = getBatchPort();
    const updated = await decideApproval({
      batch,
      actor,
      approvalId,
      rawBody,
      correlationId,
      loadLiveSubjectPayload,
      loadLiveSubjectHash: async (row) => {
        if (row.subject_type === "transfer") {
          const tr = await batch.queryFirst<{ payload_hash: string }>(
            `SELECT "payload_hash" FROM "transfers" WHERE "id" = ? AND "tenant_id" = ? LIMIT 1`,
            [row.subject_id, row.tenant_id],
          );
          return tr?.payload_hash ?? null;
        }
        const livePayload = await loadLiveSubjectPayload(row);
        if (!livePayload) return null;
        return computeApprovalPayloadHash(livePayload);
      },
    });
    return jsonOk(updated, correlationId);
  } catch (err) {
    return handleRouteError(err, correlationId);
  }
}
