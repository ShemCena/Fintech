"use client";

import { Plus, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { PaginationBar } from "@/components/data/pagination-bar";
import { Badge, badgeVariantForStatus } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyId } from "@/components/ui/copy-id";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { TableRowsSkeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { ClientApiError, fetchJson, useWorkspace } from "@/lib/fintech-api";

interface KybApplicationItem {
  id: string;
  fintechAccountId: string;
  legalName: string;
  countryCode: string;
  beneficialOwnerCount: number;
  status: string;
  tier: string;
  reasonCode: string | null;
  providerName: string | null;
  providerRef: string | null;
  crmCompanyId: string | null;
  updatedAtMs: number;
}

interface AccountOption {
  id: string;
  displayName: string;
}

const STATUS_FILTERS = [
  "all",
  "draft",
  "submitted",
  "under_review",
  "action_required",
  "approved",
  "rejected",
] as const;

export default function OnboardingPage() {
  const { tenantId, role, refreshKey, refreshCounts } = useWorkspace();
  const { toast } = useToast();
  const canMutate = role !== "VIEWER";

  const [items, setItems] = useState<KybApplicationItem[]>([]);
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  const [statusFilter, setStatusFilter] = useState<(typeof STATUS_FILTERS)[number]>("all");
  const [cursorState, setCursorState] = useState<{
    scope: string;
    stack: (string | null)[];
  }>({ scope: "", stack: [null] });
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string>("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [legalName, setLegalName] = useState("");
  const [countryCode, setCountryCode] = useState("US");
  const [uboCount, setUboCount] = useState("1");
  const [idemKey, setIdemKey] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const scopeKey = `${tenantId}:${refreshKey}`;
  const cursorStack = cursorState.scope === scopeKey ? cursorState.stack : [null];
  const pageIndex = cursorStack.length - 1;
  const currentCursor = cursorStack[pageIndex] ?? null;
  const requestKey = `${scopeKey}:${currentCursor ?? "first"}`;
  const loading = loadedKey !== requestKey;

  const setCursorStack = useCallback(
    (updater: (prev: (string | null)[]) => (string | null)[]) => {
      setCursorState((prev) => {
        const base = prev.scope === scopeKey ? prev.stack : [null];
        return { scope: scopeKey, stack: updater(base) };
      });
    },
    [scopeKey],
  );

  const loadData = useCallback(
    async (cursor: string | null) => {
      try {
        const qs = new URLSearchParams({ limit: "25" });
        if (cursor) qs.set("cursor", cursor);
        const [kybRes, acctRes] = await Promise.all([
          fetchJson<{ data: { items: KybApplicationItem[]; nextCursor: string | null } }>(
            `/api/workspaces/${tenantId}/kyb?${qs.toString()}`,
          ),
          fetchJson<{ data: { items: AccountOption[] } }>(
            `/api/workspaces/${tenantId}/accounts?limit=50`,
          ),
        ]);
        setItems(kybRes.data.items);
        setNextCursor(kybRes.data.nextCursor);
        setAccounts(acctRes.data.items);
        setSelectedAccountId((prev) => prev || acctRes.data.items[0]?.id || "");
      } catch (err) {
        toast({
          title: "Failed to load KYB queue",
          description:
            err instanceof ClientApiError ? err.message : "Unable to reach server.",
          variant: "error",
        });
      } finally {
        setLoadedKey(`${tenantId}:${refreshKey}:${cursor ?? "first"}`);
      }
    },
    [refreshKey, tenantId, toast],
  );

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ limit: "25" });
    if (currentCursor) qs.set("cursor", currentCursor);
    Promise.all([
      fetchJson<{ data: { items: KybApplicationItem[]; nextCursor: string | null } }>(
        `/api/workspaces/${tenantId}/kyb?${qs.toString()}`,
      ),
      fetchJson<{ data: { items: AccountOption[] } }>(
        `/api/workspaces/${tenantId}/accounts?limit=50`,
      ),
    ])
      .then(([kybRes, acctRes]) => {
        if (cancelled) return;
        setItems(kybRes.data.items);
        setNextCursor(kybRes.data.nextCursor);
        setAccounts(acctRes.data.items);
        setSelectedAccountId((prev) => prev || acctRes.data.items[0]?.id || "");
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        toast({
          title: "Failed to load KYB queue",
          description:
            err instanceof ClientApiError ? err.message : "Unable to reach server.",
          variant: "error",
        });
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(requestKey);
      });
    return () => {
      cancelled = true;
    };
  }, [currentCursor, requestKey, tenantId, toast]);

  const filteredItems =
    statusFilter === "all"
      ? items
      : items.filter((item) => item.status === statusFilter);

  const handleOpenCreate = () => {
    setLegalName("");
    setCountryCode("US");
    setUboCount("1");
    setIdemKey(`kyb_${crypto.randomUUID()}`);
    setCreateOpen(true);
  };

  const handleSubmitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAccountId || legalName.trim().length < 2) {
      toast({
        title: "Missing required fields",
        description: "Select a business account and enter a legal entity name.",
        variant: "error",
      });
      return;
    }
    setSubmitting(true);
    try {
      await fetchJson(`/api/workspaces/${tenantId}/kyb`, {
        method: "POST",
        headers: { "Idempotency-Key": idemKey },
        body: JSON.stringify({
          fintechAccountId: selectedAccountId,
          legalName: legalName.trim(),
          countryCode: countryCode.trim().toUpperCase(),
          beneficialOwnerCount: Number.parseInt(uboCount, 10) || 1,
          submitImmediately: true,
        }),
      });
      toast({
        title: "KYB application submitted",
        description: "Mock provider evaluation completed and outbox event queued.",
        variant: "success",
      });
      setCreateOpen(false);
      await Promise.all([loadData(currentCursor), refreshCounts()]);
    } catch (err) {
      toast({
        title: "Submission failed",
        description:
          err instanceof ClientApiError ? err.message : "Could not submit KYB case.",
        variant: "error",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSimulateDecision = async (
    app: KybApplicationItem,
    status: "approved" | "action_required" | "rejected",
    reasonCode: "none" | "doc_expired" | "policy_ineligible",
  ) => {
    setBusyId(app.id);
    try {
      await fetchJson(`/api/workspaces/${tenantId}/kyb/${app.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          status,
          tier: status === "approved" ? "verified" : app.tier,
          reasonCode,
          rationale:
            status === "approved"
              ? "Verified legal entity, UBO declaration, and sandbox screening checks."
              : status === "action_required"
                ? "Additional formation documents requested before approving KYB case."
                : "Entity did not meet sandbox KYB eligibility criteria.",
          docsVerified: status === "approved",
          uboVerified: status === "approved",
          sanctionsChecked: true,
        }),
      });
      toast({
        title: `KYB case ${status.replace("_", " ")}`,
        description: `${app.legalName} updated; CRM sync event enqueued if linked.`,
        variant: "success",
      });
      await Promise.all([loadData(currentCursor), refreshCounts()]);
    } catch (err) {
      toast({
        title: "Transition rejected",
        description:
          err instanceof ClientApiError ? err.message : "Unable to update KYB status.",
        variant: "error",
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="max-w-[1600px] space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-text-primary">
            KYB Onboarding
          </h1>
          <p className="mt-0.5 text-xs text-text-secondary">
            Entity verification queue powered by the sandbox MockKybProvider port. Legal docs stay encrypted outside CRM.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadData(currentCursor)}
            disabled={loading}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
          {canMutate ? (
            <Button variant="primary" size="sm" onClick={handleOpenCreate}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              New KYB Application
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border-subtle bg-surface px-4 py-2.5 text-[11px]">
        <Badge variant="warning" className="text-[10px] uppercase">
          Simulated
        </Badge>
        <span className="text-text-secondary">Progression:</span>
        {["Draft", "Submitted", "Under Review", "Action Required", "Approved / Rejected"].map(
          (step, idx, arr) => (
            <span key={step} className="inline-flex items-center gap-1.5 font-medium text-text-primary">
              <span className="rounded-md bg-muted px-2 py-0.5 text-[11px]">{step}</span>
              {idx < arr.length - 1 ? <span className="text-text-muted">→</span> : null}
            </span>
          ),
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {STATUS_FILTERS.map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            className={`cursor-pointer rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              statusFilter === st
                ? "border-transparent bg-accent-subtle text-accent-text"
                : "border-border-subtle bg-surface text-text-secondary hover:bg-muted hover:text-text-primary"
            }`}
          >
            {st.replace("_", " ")}
          </button>
        ))}
      </div>

      <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                <th className="px-4 py-2.5">Legal Entity</th>
                <th className="px-4 py-2.5">Country</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Tier</th>
                <th className="px-4 py-2.5">Reason</th>
                <th className="px-4 py-2.5">CRM Link</th>
                <th className="px-4 py-2.5 text-right">Sandbox Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {loading && items.length === 0 ? (
                <TableRowsSkeleton rows={5} columns={7} label="Loading KYB applications" />
              ) : filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-text-secondary">
                    No KYB cases match this filter.
                  </td>
                </tr>
              ) : (
                filteredItems.map((app) => {
                  const isTerminal = app.status === "rejected";
                  return (
                    <tr key={app.id} className="hover:bg-muted/50">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-text-primary">
                          {app.legalName}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-text-secondary">
                          <CopyId value={app.id} label="KYB case ID" truncate={10} className="-ml-1.5 text-[10px]" />
                          <span>· {app.providerRef ?? "draft"}</span>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-[11px] text-text-secondary">
                        {app.countryCode}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <Badge variant={badgeVariantForStatus(app.status)}>
                            {app.status.replace("_", " ")}
                          </Badge>
                          <Badge variant="warning" className="px-1.5 py-0 text-[9px] uppercase">
                            Sim
                          </Badge>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-text-secondary">{app.tier}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-text-secondary">
                        {app.reasonCode ?? "—"}
                      </td>
                      <td className="px-4 py-2.5">
                        {app.crmCompanyId ? (
                          <Badge variant="accent">linked</Badge>
                        ) : (
                          <span className="text-text-secondary">—</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {!isTerminal && canMutate ? (
                          <div className="inline-flex items-center gap-1">
                            {app.status === "submitted" ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={busyId === app.id}
                                onClick={() =>
                                  void fetchJson(`/api/workspaces/${tenantId}/kyb/${app.id}`, {
                                    method: "PATCH",
                                    body: JSON.stringify({ status: "under_review", tier: app.tier, reasonCode: "none" }),
                                  }).then(() => loadData(currentCursor)).catch((err: unknown) => {
                                    toast({
                                      title: "Transition failed",
                                      description: err instanceof Error ? err.message : "Could not move to under review.",
                                      variant: "error",
                                    });
                                  })
                                }
                              >
                                Start Review
                              </Button>
                            ) : null}
                            {app.status === "under_review" || app.status === "action_required" ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={busyId === app.id}
                                onClick={() =>
                                  void handleSimulateDecision(app, "approved", "none")
                                }
                              >
                                <ShieldCheck className="h-3.5 w-3.5 text-success-text" aria-hidden="true" />
                                Approve
                              </Button>
                            ) : null}
                            {app.status !== "action_required" && app.status !== "draft" ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={busyId === app.id}
                                onClick={() =>
                                  void handleSimulateDecision(
                                    app,
                                    "action_required",
                                    "doc_expired",
                                  )
                                }
                              >
                                Request Info
                              </Button>
                            ) : null}
                            {app.status !== "approved" && app.status !== "draft" ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={busyId === app.id}
                                onClick={() =>
                                  void handleSimulateDecision(
                                    app,
                                    "rejected",
                                    "policy_ineligible",
                                  )
                                }
                              >
                                <ShieldAlert className="h-3.5 w-3.5 text-danger-text" aria-hidden="true" />
                                Reject
                              </Button>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-[11px] text-text-secondary">terminal</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          itemCount={filteredItems.length}
          pageIndex={pageIndex}
          hasNext={Boolean(nextCursor)}
          loading={loading}
          label="applications"
          onFirst={() => setCursorStack(() => [null])}
          onPrev={() => setCursorStack((s) => (s.length > 1 ? s.slice(0, -1) : s))}
          onNext={() => {
            if (nextCursor) setCursorStack((s) => [...s, nextCursor]);
          }}
        />
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!open && !submitting) setCreateOpen(false);
        }}
      >
        <DialogContent className="sm:max-w-[460px]">
          <DialogTitle>New KYB Application</DialogTitle>
          <DialogDescription className="mt-1">
            Tip: append <span className="font-mono">[REVIEW]</span>,{" "}
            <span className="font-mono">[DOC_EXPIRED]</span>, or{" "}
            <span className="font-mono">[REJECT]</span> to simulate sandbox provider outcomes.
          </DialogDescription>
          <form onSubmit={(e) => void handleSubmitCreate(e)} className="mt-4 space-y-3">
            <div>
              <label htmlFor="kyb-acct" className="block text-xs font-medium text-text-primary">
                Business Account
              </label>
              <select
                id="kyb-acct"
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-border-subtle bg-surface px-3 text-xs text-text-primary focus:border-focus-ring focus:outline-none"
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.displayName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="kyb-name" className="block text-xs font-medium text-text-primary">
                Legal Entity Name
              </label>
              <input
                id="kyb-name"
                type="text"
                required
                value={legalName}
                onChange={(e) => setLegalName(e.target.value)}
                placeholder="Northwind Logistics LLC [REVIEW]"
                className="mt-1 h-9 w-full rounded-lg border border-border-subtle bg-surface px-3 text-xs text-text-primary focus:border-focus-ring focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="kyb-cc" className="block text-xs font-medium text-text-primary">
                  Country (ISO 2)
                </label>
                <input
                  id="kyb-cc"
                  type="text"
                  maxLength={2}
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value.toUpperCase())}
                  className="mt-1 h-9 w-full rounded-lg border border-border-subtle bg-surface px-3 font-mono text-xs text-text-primary focus:border-focus-ring focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="kyb-ubo" className="block text-xs font-medium text-text-primary">
                  Beneficial Owners
                </label>
                <input
                  id="kyb-ubo"
                  type="number"
                  min={1}
                  max={25}
                  value={uboCount}
                  onChange={(e) => setUboCount(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-border-subtle bg-surface px-3 text-xs tabular-nums text-text-primary focus:border-focus-ring focus:outline-none"
                />
              </div>
            </div>
            <div className="mt-5 flex items-center justify-end gap-2">
              <Button
                variant="secondary"
                size="sm"
                type="button"
                disabled={submitting}
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </Button>
              <Button variant="primary" size="sm" type="submit" disabled={submitting}>
                {submitting ? "Submitting…" : "Submit KYB Case"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
