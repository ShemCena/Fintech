"use client";

import {
  ArrowUpRight,
  KeyRound,
  Moon,
  RefreshCw,
  RotateCcw,
  Sun,
  Webhook,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { PaginationBar } from "@/components/data/pagination-bar";
import { useTheme } from "@/components/theme-provider";
import { Badge, badgeVariantForStatus } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyId } from "@/components/ui/copy-id";
import { useToast } from "@/components/ui/toast";
import { ClientApiError, fetchJson, useWorkspace } from "@/lib/fintech-api";

type SettingsTab = "sync" | "webhooks" | "keys" | "audit" | "appearance";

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

export default function SettingsPage() {
  const { tenantId, crmAppUrl, refreshKey, refreshCounts, bumpRefresh } =
    useWorkspace();
  const { preference, setTheme } = useTheme();
  const { toast } = useToast();

  const [tab, setTab] = useState<SettingsTab>("sync");
  const [outbox, setOutbox] = useState<OutboxRow[]>([]);
  const [health, setHealth] = useState<SyncHealth | null>(null);
  const [endpoints, setEndpoints] = useState<WebhookEndpointSafe[]>([]);
  const [auditItems, setAuditItems] = useState<AuditRow[]>([]);
  const [auditCursorStack, setAuditCursorStack] = useState<(string | null)[]>([null]);
  const [auditNextCursor, setAuditNextCursor] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const auditPageIndex = auditCursorStack.length - 1;
  const auditCursor = auditCursorStack[auditPageIndex] ?? null;

  const loadSyncData = useCallback(async () => {
    setLoading(true);
    try {
      const [obRes, epRes] = await Promise.all([
        fetchJson<{ data: { items: OutboxRow[]; health: SyncHealth } }>(
          `/api/workspaces/${tenantId}/webhooks/outbox?limit=25`,
        ),
        fetchJson<{ data: { items: WebhookEndpointSafe[] } }>(
          `/api/workspaces/${tenantId}/webhooks/endpoints`,
        ),
      ]);
      setOutbox(obRes.data.items);
      setHealth(obRes.data.health);
      setEndpoints(epRes.data.items);
    } catch (err) {
      toast({
        title: "Failed to load sync status",
        description:
          err instanceof ClientApiError ? err.message : "Could not fetch outbox.",
        variant: "error",
      });
    } finally {
      setLoading(false);
    }
  }, [tenantId, toast]);

  useEffect(() => {
    let cancelled = false;
    if (tab === "sync" || tab === "webhooks") {
      Promise.all([
        fetchJson<{ data: { items: OutboxRow[]; health: SyncHealth } }>(
          `/api/workspaces/${tenantId}/webhooks/outbox?limit=25`,
        ),
        fetchJson<{ data: { items: WebhookEndpointSafe[] } }>(
          `/api/workspaces/${tenantId}/webhooks/endpoints`,
        ),
      ])
        .then(([obRes, epRes]) => {
          if (cancelled) return;
          setOutbox(obRes.data.items);
          setHealth(obRes.data.health);
          setEndpoints(epRes.data.items);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          toast({
            title: "Failed to load sync status",
            description:
              err instanceof ClientApiError ? err.message : "Could not fetch outbox.",
            variant: "error",
          });
        });
    } else if (tab === "audit") {
      const qs = new URLSearchParams({ limit: "25" });
      if (auditCursor) qs.set("cursor", auditCursor);
      fetchJson<{
        data: { items: AuditRow[]; nextCursor: string | null };
      }>(`/api/workspaces/${tenantId}/audit?${qs.toString()}`)
        .then((res) => {
          if (cancelled) return;
          setAuditItems(res.data.items);
          setAuditNextCursor(res.data.nextCursor);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          toast({
            title: "Failed to load audit log",
            description:
              err instanceof ClientApiError ? err.message : "Could not fetch audit feed.",
            variant: "error",
          });
        });
    }
    return () => {
      cancelled = true;
    };
  }, [auditCursor, refreshKey, tab, tenantId, toast]);

  const handleSimulateCrmDeal = async () => {
    setSimulating(true);
    try {
      const res = await fetchJson<{
        data: { outcome: { status: string }; eventId: string; account: { display_name: string } | null };
      }>(`/api/workspaces/${tenantId}/webhooks/demo-crm-won`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      toast({
        title: `Demo CRM event: ${res.data.outcome.status}`,
        description: res.data.account
          ? `${res.data.account.display_name} onboarded (${res.data.eventId.slice(0, 12)}…).`
          : res.data.eventId,
        variant: "success",
      });
      bumpRefresh();
      await Promise.all([loadSyncData(), refreshCounts()]);
    } catch (err) {
      toast({
        title: "Simulation failed",
        description:
          err instanceof ClientApiError
            ? err.message
            : "Sandbox demo trigger is disabled or unauthorized.",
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
      await loadSyncData();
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

  const tabs: Array<{ id: SettingsTab; label: string }> = [
    { id: "sync", label: "CRM Sync & Outbox" },
    { id: "webhooks", label: "Webhook Endpoints" },
    { id: "keys", label: "API Keys" },
    { id: "audit", label: "Audit Log" },
    { id: "appearance", label: "Appearance" },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-text-primary">
            Settings & Integration Ops
          </h1>
          <p className="mt-0.5 text-xs text-text-secondary">
            CRM bridge health, outbox/DLQ retries, AES-256-GCM webhook endpoints, redacted audit feed, and theme preferences.
          </p>
        </div>
        <a
          href={crmAppUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface px-3 text-xs font-medium text-text-primary transition-colors hover:bg-muted"
        >
          Open CRM
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      </div>

      <div className="flex flex-wrap gap-1 border-b border-border-subtle pb-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`cursor-pointer rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === t.id
                ? "bg-accent-subtle text-accent-text"
                : "text-text-secondary hover:bg-muted hover:text-text-primary"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "sync" ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-subtle bg-surface px-4 py-3">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="font-medium text-text-primary">CRM Bridge Status</span>
              <Badge variant={badgeVariantForStatus(health?.syncState ?? "disconnected")}>
                {health?.syncState ?? "disconnected"}
              </Badge>
              <span className="tabular-nums text-text-secondary">
                Pending: <strong className="text-text-primary">{health?.pendingCount ?? 0}</strong>
              </span>
              <span className="tabular-nums text-text-secondary">
                Retrying:{" "}
                <strong className="text-text-primary">{health?.retryScheduledCount ?? 0}</strong>
              </span>
              <span className="tabular-nums text-text-secondary">
                DLQ: <strong className="text-text-primary">{health?.dlqCount ?? 0}</strong>
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => void loadSyncData()} disabled={loading}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Refresh
              </Button>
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
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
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
                  {outbox.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-text-secondary">
                        No outbox events queued yet.
                      </td>
                    </tr>
                  ) : (
                    outbox.map((ev) => (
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
                          {ev.status === "dlq" || ev.status === "retry_scheduled" ? (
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
          </div>
        </div>
      ) : null}

      {tab === "webhooks" ? (
        <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
          <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-text-primary">
              <Webhook className="h-4 w-4 text-text-secondary" aria-hidden="true" />
              Configured Endpoints (Secrets AES-256-GCM Encrypted)
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-xs">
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
                    <td colSpan={5} className="px-4 py-8 text-center text-text-secondary">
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
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-text-secondary">
                        {ep.last_delivery_status ?? "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {tab === "keys" ? (
        <div className="rounded-xl border border-border-subtle bg-surface p-5 text-xs text-text-secondary">
          <div className="flex items-center gap-2 text-sm font-semibold text-text-primary">
            <KeyRound className="h-4 w-4 text-text-secondary" aria-hidden="true" />
            Scoped Integration API Keys
          </div>
          <p className="mt-2 max-w-2xl leading-relaxed">
            Machine-only <span className="font-mono text-text-primary">aa_int_*</span> keys are stored strictly as SHA-256 hashes with prefix-only display, explicit least-privilege scopes (wildcards denied), and immediate revocation. Provisioning UI opens alongside F4 partner key management.
          </p>
        </div>
      ) : null}

      {tab === "audit" ? (
        <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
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
                {auditItems.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-text-secondary">
                      {loading ? "Loading audit feed…" : "No audit entries recorded."}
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
                      <td className="px-4 py-2.5 font-mono text-[11px] text-text-secondary">
                        {row.correlationId.slice(0, 12)}…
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
        </div>
      ) : null}

      {tab === "appearance" ? (
        <div className="rounded-xl border border-border-subtle bg-surface p-5">
          <h2 className="text-sm font-semibold text-text-primary">Theme</h2>
          <p className="mt-1 text-xs text-text-secondary">
            Shared AutoApply CRM & Fintech design tokens: Light Matte default and Obsidian Fintech dark mode.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              variant={preference === "light" ? "primary" : "secondary"}
              size="sm"
              onClick={() => setTheme("light")}
            >
              <Sun className="h-3.5 w-3.5" aria-hidden="true" />
              Light Matte
            </Button>
            <Button
              variant={preference === "dark" ? "primary" : "secondary"}
              size="sm"
              onClick={() => setTheme("dark")}
            >
              <Moon className="h-3.5 w-3.5" aria-hidden="true" />
              Obsidian Fintech
            </Button>
            <Button
              variant={preference === "system" ? "primary" : "secondary"}
              size="sm"
              onClick={() => setTheme("system")}
            >
              System
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
