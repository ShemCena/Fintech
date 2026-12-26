import type { BatchableStatement, DbBatchPort } from "@/db/batch";

export type KybAppStatus =
  | "draft"
  | "submitted"
  | "under_review"
  | "approved"
  | "action_required"
  | "rejected";

export type KybAppTier = "unverified" | "basic" | "verified" | "enhanced";

export interface KybApplicationRecord {
  id: string;
  tenantId: string;
  fintechAccountId: string;
  crmTenantId: string | null;
  crmDealId: string | null;
  crmCompanyId: string | null;
  legalName: string;
  countryCode: string;
  registrationRefEncryptedId: string | null;
  beneficialOwnerCount: number;
  status: KybAppStatus;
  tier: KybAppTier;
  reasonCode: string | null;
  providerName: string | null;
  providerRef: string | null;
  idempotencyKey: string | null;
  version: number;
  submittedAtMs: number | null;
  decidedAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

interface RawKybRow {
  id: string;
  tenant_id: string;
  fintech_account_id: string;
  crm_tenant_id: string | null;
  crm_deal_id: string | null;
  crm_company_id: string | null;
  legal_name: string;
  country_code: string;
  registration_ref_encrypted_id: string | null;
  beneficial_owner_count: number;
  status: KybAppStatus;
  tier: KybAppTier;
  reason_code: string | null;
  provider_name: string | null;
  provider_ref: string | null;
  idempotency_key: string | null;
  version: number;
  submitted_at: number | null;
  decided_at: number | null;
  created_at: number;
  updated_at: number;
}

function mapKyb(r: RawKybRow): KybApplicationRecord {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    fintechAccountId: r.fintech_account_id,
    crmTenantId: r.crm_tenant_id,
    crmDealId: r.crm_deal_id,
    crmCompanyId: r.crm_company_id,
    legalName: r.legal_name,
    countryCode: r.country_code,
    registrationRefEncryptedId: r.registration_ref_encrypted_id,
    beneficialOwnerCount: r.beneficial_owner_count,
    status: r.status,
    tier: r.tier,
    reasonCode: r.reason_code,
    providerName: r.provider_name,
    providerRef: r.provider_ref,
    idempotencyKey: r.idempotency_key,
    version: r.version,
    submittedAtMs: r.submitted_at,
    decidedAtMs: r.decided_at,
    createdAtMs: r.created_at,
    updatedAtMs: r.updated_at,
  };
}

export async function findKybById(
  batch: DbBatchPort,
  tenantId: string,
  applicationId: string,
): Promise<KybApplicationRecord | null> {
  const row = await batch.queryFirst<RawKybRow>(
    `SELECT * FROM "kyb_applications"
     WHERE "tenant_id" = ? AND "id" = ?
     LIMIT 1`,
    [tenantId, applicationId],
  );
  return row ? mapKyb(row) : null;
}

export async function findKybByCrmDeal(
  batch: DbBatchPort,
  crmTenantId: string,
  crmDealId: string,
): Promise<KybApplicationRecord | null> {
  const row = await batch.queryFirst<RawKybRow>(
    `SELECT * FROM "kyb_applications"
     WHERE "crm_tenant_id" = ? AND "crm_deal_id" = ?
     LIMIT 1`,
    [crmTenantId, crmDealId],
  );
  return row ? mapKyb(row) : null;
}

export async function listKybApplications(
  batch: DbBatchPort,
  tenantId: string,
  limit = 50,
  cursor?: { ts: number; id: string } | null,
  filters?: { q?: string; status?: KybAppStatus },
): Promise<KybApplicationRecord[]> {
  const capped = Math.min(Math.max(limit, 1), 100) + 1;
  const clauses: string[] = [`"tenant_id" = ?`];
  const args: (string | number)[] = [tenantId];

  if (filters?.status) {
    clauses.push(`"status" = ?`);
    args.push(filters.status);
  }
  if (filters?.q && filters.q.trim().length > 0) {
    const escaped = filters.q.trim().replace(/[\\%_]/g, "\\$&");
    const like = `%${escaped}%`;
    clauses.push(
      `("legal_name" LIKE ? ESCAPE '\\' OR "id" LIKE ? ESCAPE '\\' OR "country_code" LIKE ? ESCAPE '\\' OR "status" LIKE ? ESCAPE '\\')`,
    );
    args.push(like, like, like, like);
  }
  if (cursor) {
    clauses.push(`("created_at" < ? OR ("created_at" = ? AND "id" < ?))`);
    args.push(cursor.ts, cursor.ts, cursor.id);
  }
  args.push(capped);

  const rows = await batch.queryAll<RawKybRow>(
    `SELECT * FROM "kyb_applications"
     WHERE ${clauses.join(" AND ")}
     ORDER BY "created_at" DESC, "id" DESC
     LIMIT ?`,
    args,
  );
  return rows.map(mapKyb);
}

export function buildInsertKybStatement(input: {
  id: string;
  tenantId: string;
  fintechAccountId: string;
  crmTenantId: string | null;
  crmDealId: string | null;
  crmCompanyId: string | null;
  legalName: string;
  countryCode: string;
  registrationRefEncryptedId: string | null;
  beneficialOwnerCount: number;
  status: KybAppStatus;
  tier: KybAppTier;
  reasonCode: string | null;
  providerName: string | null;
  providerRef: string | null;
  idempotencyKey: string | null;
  submittedAtMs: number | null;
  decidedAtMs: number | null;
  nowMs: number;
}): BatchableStatement {
  return {
    sql: `INSERT INTO "kyb_applications" (
            "id", "tenant_id", "fintech_account_id", "crm_tenant_id", "crm_deal_id", "crm_company_id",
            "legal_name", "country_code", "registration_ref_encrypted_id", "beneficial_owner_count",
            "status", "tier", "reason_code", "provider_name", "provider_ref", "idempotency_key",
            "version", "submitted_at", "decided_at", "created_at", "updated_at"
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    params: [
      input.id,
      input.tenantId,
      input.fintechAccountId,
      input.crmTenantId,
      input.crmDealId,
      input.crmCompanyId,
      input.legalName,
      input.countryCode,
      input.registrationRefEncryptedId,
      input.beneficialOwnerCount,
      input.status,
      input.tier,
      input.reasonCode,
      input.providerName,
      input.providerRef,
      input.idempotencyKey,
      input.submittedAtMs,
      input.decidedAtMs,
      input.nowMs,
      input.nowMs,
    ],
  };
}

export function buildUpdateKybStatusStatement(input: {
  tenantId: string;
  applicationId: string;
  previousVersion: number;
  status: KybAppStatus;
  tier: KybAppTier;
  reasonCode: string | null;
  decidedAtMs: number | null;
  nowMs: number;
}): BatchableStatement {
  return {
    sql: `UPDATE "kyb_applications"
          SET "status" = ?,
              "tier" = ?,
              "reason_code" = ?,
              "decided_at" = COALESCE(?, "decided_at"),
              "version" = "version" + 1,
              "updated_at" = ?
          WHERE "tenant_id" = ? AND "id" = ? AND "version" = ?`,
    params: [
      input.status,
      input.tier,
      input.reasonCode,
      input.decidedAtMs,
      input.nowMs,
      input.tenantId,
      input.applicationId,
      input.previousVersion,
    ],
  };
}
