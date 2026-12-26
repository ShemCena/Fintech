"use client";

import {
  KeyRound,
  RefreshCw,
  RotateCcw,
  Webhook,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { PaginationBar } from "@/components/data/pagination-bar";
import { Badge, badgeVariantForStatus } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyId } from "@/components/ui/copy-id";
import { TableRowsSkeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { ClientApiError, fetchJson, useWorkspace } from "@/lib/fintech-api";

interface OutboxRow {
  id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_version: number;
  status: string;
  attempt_count: number;
  last_http_status: number | null;
  last_error_code: string | null;
  created_at: number;
}

interface SyncHealth {
  syncState: string;
  pendingCount: number;
  retryScheduledCount: number;
  dlqCount: number;
}

interface WebhookEndpointSafe {
  id: string;
  name: string;
  url: string;
  secret_prefix: string;
  is_active: number;
  last_delivery_status: number | null;
}

interface AuditRow {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  actorRole: string | null;
  correlationId: string;
  createdAtMs: number;
}

function formatTs(ms: number): string {
  return new Date(ms).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Single-page Settings & Integration Ops — zero section tab toggles (matching CRM Settings).
export default function SettingsPage() {
  const { tenantId, role, refreshKey, refreshCounts, bumpRefresh } = useWorkspace();
  const { toast } = useToast();
  const canMutate = role !== "VIEWER";

  const [outbox, setOutbox] = useState<OutboxRow[]>([]);
  const [outboxFilter, setOutboxFilter] = useState<string>("");
  const [outboxSearch, setOutboxSearch] = useState<string>("");
  const [outboxPage, setOutboxPage] = useState(0);
  const [health, setHealth] = useState<SyncHealth | null>(null);
  const [endpoints, setEndpoints] = useState<WebhookEndpointSafe[]>([]);
  const [auditItems, setAuditItems] = useState<AuditRow[]>([]);
  const [auditCursorStack, setAuditCursorStack] = useState<(string | null)[]>([null]);
  const [auditNextCursor, setAuditNextCursor] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [simulating, setSimulating] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const auditPageIndex = auditCursorStack.length - 1;
  const auditCursor = auditCursorStack[auditPageIndex] ?? null;

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const auditQs = new URLSearchParams({ limit: "15" });
      if (auditCursor) auditQs.set("cursor", auditCursor);

      const [obRes, epRes, auRes] = await Promise.allSettled([
        fetchJson<{ data: { items: OutboxRow[]; health: SyncHealth } }>(
          `/api/workspaces/${tenantId}/webhooks/outbox?limit=25`,
        ),
        fetchJson<{ data: { items: WebhookEndpointSafe[] } }>(
          `/api/workspaces/${tenantId}/webhooks/endpoints`,
        ),
        fetchJson<{ data: { items: AuditRow[]; nextCursor: string | null } }>(
          `/api/workspaces/${tenantId}/audit?${auditQs.toString()}`,
        ),
      ]);

      if (obRes.status === "fulfilled") {
        setOutbox(obRes.value.data.items);
        setHealth(obRes.value.data.health);
      }
      if (epRes.status === "fulfilled") {
        setEndpoints(epRes.value.data.items);
      }
      if (auRes.status === "fulfilled") {
        setAuditItems(auRes.value.data.items);
        setAuditNextCursor(auRes.value.data.nextCursor);
      }
    } finally {
      setLoading(false);
    }
  }, [auditCursor, tenantId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadAll();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadAll, refreshKey]);

  const handleSimulateCrmDeal = async () => {
    setSimulating(true);
    try {
      const dealId = crypto.randomUUID();
      const companyId = crypto.randomUUID();
      const res = await fetchJson<{
        data: { accountId?: string; account?: { id?: string }; kybApplicationId?: string };
      }>(`/api/workspaces/${tenantId}/webhooks/demo-crm-won`, {
        method: "POST",
        body: JSON.stringify({
          crmCompanyId: companyId,
          crmDealId: dealId,
          companyName: `Demo Enterprise ${dealId.slice(0, 6).toUpperCase()}`,
          companyDomain: `demo-${dealId.slice(0, 6)}.example`,
          contractValueMinor: "2500000",
          currency: "USD",
        }),
      });
      const createdAccountId = res.data.accountId ?? res.data.account?.id ?? "";
      toast({
        title: "Simulated CRM Deal Won",
        description: createdAccountId
          ? `Created account ${createdAccountId.slice(0, 8)}… and queued outbox event.`
          : "Created account and queued outbox event.",
        variant: "success",
      });
      bumpRefresh();
      await Promise.all([loadAll(), refreshCounts()]);
    } catch (err) {
      toast({
        title: "Simulation failed",
        description:
          err instanceof ClientApiError ? err.message : "Could not run demo bridge.",
        variant: "error",
      });
    } finally {
      setSimulating(false);
    }
  };

  const handleRetryOutbox = async (eventId: string) => {
    setRetryingId(eventId);
    try {
      await fetchJson(
        `/api/workspaces/${tenantId}/webhooks/outbox/${eventId}/retry`,
        { method: "POST" },
      );
      toast({
        title: "Outbox event requeued",
        description: `Preserved Idempotency-Key ${eventId}.`,
        variant: "success",
      });
      await loadAll();
    } catch (err) {
      toast({
        title: "Retry failed",
        description:
          err instanceof ClientApiError ? err.message : "Unable to requeue event.",
        variant: "error",
      });
    } finally {
      setRetryingId(null);
    }
  };

  const filteredOutbox = outbox.filter((row) => {
    if (outboxFilter && row.status !== outboxFilter) return false;
    if (outboxSearch.trim()) {
      const q = outboxSearch.trim().toLowerCase();
      return (
        row.event_type.toLowerCase().includes(q) ||
        row.id.toLowerCase().includes(q) ||
        row.aggregate_type.toLowerCase().includes(q)
      );
    }
    return true;
  });
  const outboxPageSize = 10;
  const outboxSlice = filteredOutbox.slice(
    outboxPage * outboxPageSize,
    (outboxPage + 1) * outboxPageSize,
  );
  const outboxHasNext = (outboxPage + 1) * outboxPageSize < filteredOutbox.length;

  return (
    <div className="max-w-[1600px] space-y-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-text-primary">
            Settings & Integration Ops
          </h1>
          <p className="mt-0.5 text-xs text-text-secondary">
            CRM bridge health, outbox/DLQ retries, encrypted webhook endpoints, scoped API keys, and redacted audit log.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadAll()}
            disabled={loading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            Refresh
          </Button>
          {canMutate ? (
            <Button
              variant="primary"
              size="sm"
              disabled={simulating}
              onClick={() => void handleSimulateCrmDeal()}
            >
              <Zap className="h-3.5 w-3.5" aria-hidden="true" />
              {simulating ? "Simulating…" : "Simulate CRM Deal Won"}
              <Badge variant="warning" className="ml-0.5 px-1.5 py-0 text-[9px] uppercase">
                Sim
              </Badge>
            </Button>
          ) : null}
        </div>
      </div>

      {/* 1. CRM Sync & Outbox */}
      <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <h2 className="text-sm font-semibold text-text-primary">
              CRM Sync & Outbox
            </h2>
            <Badge variant={badgeVariantForStatus(health?.syncState ?? "disconnected")}>
              {health?.syncState ?? "disconnected"}
            </Badge>
            <span className="tabular-nums text-text-secondary">
              Pending: <strong className="text-text-primary">{health?.pendingCount ?? 0}</strong>
            </span>
            <span className="tabular-nums text-text-secondary">
              Retrying: <strong className="text-text-primary">{health?.retryScheduledCount ?? 0}</strong>
            </span>
            <span className="tabular-nums text-text-secondary">
              DLQ: <strong className="text-text-primary">{health?.dlqCount ?? 0}</strong>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter outbox by status"
              value={outboxFilter}
              onChange={(e) => {
                setOutboxFilter(e.target.value);
                setOutboxPage(0);
              }}
              className="h-8 rounded-lg border border-border-subtle bg-canvas px-2 text-xs text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <option value="">All statuses</option>
              <option value="pending">pending</option>
              <option value="delivered">delivered</option>
              <option value="retry_scheduled">retry_scheduled</option>
              <option value="dlq">dlq</option>
            </select>
            <input
              type="text"
              aria-label="Search outbox events"
              value={outboxSearch}
              onChange={(e) => {
                setOutboxSearch(e.target.value);
                setOutboxPage(0);
              }}
              placeholder="Filter event type or ID…"
              className="h-8 w-44 rounded-lg border border-border-subtle bg-canvas px-2.5 text-xs text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            />
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                <th className="px-4 py-2.5">Event ID</th>
                <th className="px-4 py-2.5">Event Type</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Attempts</th>
                <th className="px-4 py-2.5">Last Error</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {loading && outbox.length === 0 ? (
                <TableRowsSkeleton rows={3} columns={6} label="Loading outbox events" />
              ) : outboxSlice.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-text-secondary">
                    No outbox events match this filter.
                  </td>
                </tr>
              ) : (
                outboxSlice.map((ev) => (
                  <tr key={ev.id} className="hover:bg-muted/50">
                    <td className="px-4 py-2.5">
                      <CopyId value={ev.id} label="event ID" truncate={14} className="-ml-1.5" />
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-text-secondary">
                      {ev.event_type} (v{ev.aggregate_version})
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge variant={badgeVariantForStatus(ev.status)}>{ev.status}</Badge>
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-text-primary">
                      {ev.attempt_count}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-text-secondary">
                      {ev.last_error_code ?? "—"}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {canMutate && (ev.status === "dlq" || ev.status === "retry_scheduled") ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={retryingId === ev.id}
                          onClick={() => void handleRetryOutbox(ev.id)}
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                          Retry
                        </Button>
                      ) : (
                        <span className="text-[11px] text-text-secondary">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          itemCount={outboxSlice.length}
          pageIndex={outboxPage}
          pageSize={outboxPageSize}
          totalCount={filteredOutbox.length}
          hasNext={outboxHasNext}
          label="events"
          onFirst={() => setOutboxPage(0)}
          onPrev={() => setOutboxPage((p) => Math.max(0, p - 1))}
          onNext={() => setOutboxPage((p) => p + 1)}
        />
      </section>

      {/* 2. Webhook Endpoints & API Key Posture */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface xl:col-span-2">
          <div className="flex items-center gap-2 border-b border-border-subtle px-4 py-3 text-sm font-semibold text-text-primary">
            <Webhook className="h-4 w-4 text-text-secondary" aria-hidden="true" />
            Webhook Endpoints (AES-256-GCM Encrypted)
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[540px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                  <th className="px-4 py-2.5">Name</th>
                  <th className="px-4 py-2.5">URL</th>
                  <th className="px-4 py-2.5">Secret Prefix</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Last HTTP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {endpoints.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-text-secondary">
                      No webhook endpoints configured for this workspace.
                    </td>
                  </tr>
                ) : (
                  endpoints.map((ep) => (
                    <tr key={ep.id} className="hover:bg-muted/50">
                      <td className="px-4 py-2.5 font-medium text-text-primary">{ep.name}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-text-secondary">
                        {ep.url}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-text-primary">
                        {ep.secret_prefix}…
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge variant={ep.is_active ? "success" : "neutral"}>
                          {ep.is_active ? "active" : "disabled"}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-text-secondary">
                        {ep.last_delivery_status ?? "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-xl border border-border-subtle bg-surface p-4 text-xs text-text-secondary">
          <div className="flex items-center gap-2 text-sm font-semibold text-text-primary">
            <KeyRound className="h-4 w-4 text-text-secondary" aria-hidden="true" />
            API Keys & Access Posture
          </div>
          <p className="mt-2 leading-relaxed">
            Machine-only <span className="font-mono text-text-primary">aa_int_*</span> keys are stored strictly as SHA-256 hashes with prefix-only display, explicit least-privilege scopes (wildcards denied), and immediate revocation.
          </p>
          <p className="mt-2 text-[11px] text-text-muted">
            Switch between Light Matte and Obsidian dark mode anytime from the top bar toggle.
          </p>
        </section>
      </div>

      {/* 3. Redacted Audit Log */}
      <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="border-b border-border-subtle px-4 py-3">
          <h2 className="text-sm font-semibold text-text-primary">Audit Log</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[740px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                <th className="px-4 py-2.5">Action</th>
                <th className="px-4 py-2.5">Entity</th>
                <th className="px-4 py-2.5">Actor Role</th>
                <th className="px-4 py-2.5">Correlation ID</th>
                <th className="px-4 py-2.5 text-right">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {loading && auditItems.length === 0 ? (
                <TableRowsSkeleton rows={4} columns={5} label="Loading audit feed" />
              ) : auditItems.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-text-secondary">
                    No audit entries recorded.
                  </td>
                </tr>
              ) : (
                auditItems.map((row) => (
                  <tr key={row.id} className="hover:bg-muted/50">
                    <td className="px-4 py-2.5 font-mono text-[11px] text-text-primary">
                      {row.action}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-text-secondary">
                      {row.entityType}:{row.entityId.slice(0, 8)}…
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge variant="neutral">{row.actorRole ?? "system"}</Badge>
                    </td>
                    <td className="px-4 py-2.5">
                      <CopyId value={row.correlationId} label="correlation ID" truncate={12} className="-ml-1.5" />
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-text-secondary">
                      {formatTs(row.createdAtMs)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          itemCount={auditItems.length}
          pageIndex={auditPageIndex}
          hasNext={Boolean(auditNextCursor)}
          loading={loading}
          label="audit entries"
          onFirst={() => setAuditCursorStack([null])}
          onPrev={() =>
            setAuditCursorStack((s) => (s.length > 1 ? s.slice(0, -1) : s))
          }
          onNext={() => {
            if (auditNextCursor) setAuditCursorStack((s) => [...s, auditNextCursor]);
          }}
        />
      </section>
    </div>
  );
}
