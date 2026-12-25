"use client";

import { CheckCircle2, Play, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { DetailDrawer } from "@/components/shell/detail-drawer";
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
import {
  ClientApiError,
  fetchJson,
  formatMinorUnits,
  useWorkspace,
} from "@/lib/fintech-api";

interface ReconRunItem {
  id: string;
  level: string;
  status: string;
  triggered_by: string;
  checked_count: number;
  exception_count: number;
  started_at: number;
  completed_at: number | null;
}

interface ReconExceptionItem {
  id: string;
  level: string;
  code: string;
  severity: string;
  entity_type: string;
  entity_id: string;
  currency: string | null;
  delta_minor: number | null;
  status: string;
  resolution_note: string | null;
  last_detected_at: number;
}

function formatTs(ms: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function ReconciliationPage() {
  const { tenantId, refreshKey, refreshCounts } = useWorkspace();
  const { toast } = useToast();

  const [runs, setRuns] = useState<ReconRunItem[]>([]);
  const [selectedRun, setSelectedRun] = useState<ReconRunItem | null>(null);
  const [exceptions, setExceptions] = useState<ReconExceptionItem[]>([]);
  const [loadedKey, setLoadedKey] = useState("");
  const [runningLevel, setRunningLevel] = useState<string | null>(null);

  const [resolveTarget, setResolveTarget] = useState<ReconExceptionItem | null>(null);
  const [resolveStatus, setResolveStatus] = useState<"resolved" | "waived" | "investigating">("resolved");
  const [resolveNote, setResolveNote] = useState("");
  const [resolving, setResolving] = useState(false);

  const requestKey = `${tenantId}:${refreshKey}`;
  const loading = loadedKey !== requestKey;

  const loadData = useCallback(async () => {
    try {
      const [runsRes, excRes] = await Promise.all([
        fetchJson<{ data: { items: ReconRunItem[] } }>(
          `/api/workspaces/${tenantId}/reconciliation/runs?limit=20`,
        ),
        fetchJson<{ data: { items: ReconExceptionItem[] } }>(
          `/api/workspaces/${tenantId}/reconciliation/exceptions?limit=50`,
        ),
      ]);
      setRuns(runsRes.data.items);
      setExceptions(excRes.data.items);
    } catch (err) {
      toast({
        title: "Failed to load reconciliation data",
        description:
          err instanceof ClientApiError ? err.message : "Unable to load recon state.",
        variant: "error",
      });
    } finally {
      setLoadedKey(requestKey);
    }
  }, [requestKey, tenantId, toast]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetchJson<{ data: { items: ReconRunItem[] } }>(
        `/api/workspaces/${tenantId}/reconciliation/runs?limit=20`,
      ),
      fetchJson<{ data: { items: ReconExceptionItem[] } }>(
        `/api/workspaces/${tenantId}/reconciliation/exceptions?limit=50`,
      ),
    ])
      .then(([runsRes, excRes]) => {
        if (cancelled) return;
        setRuns(runsRes.data.items);
        setExceptions(excRes.data.items);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        toast({
          title: "Failed to load reconciliation data",
          description:
            err instanceof ClientApiError ? err.message : "Unable to load recon state.",
          variant: "error",
        });
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(requestKey);
      });
    return () => {
      cancelled = true;
    };
  }, [requestKey, tenantId, toast]);

  const handleRunRecon = async (level: "L1_ledger" | "L2_projection" | "L3_external") => {
    setRunningLevel(level);
    try {
      const res = await fetchJson<{
        data: { run: { status: string; checkedCount?: number; exceptionCount?: number } };
      }>(`/api/workspaces/${tenantId}/reconciliation/runs`, {
        method: "POST",
        body: JSON.stringify({ level }),
      });
      toast({
        title: `${level} run complete`,
        description: `Status: ${res.data.run?.status ?? "finished"} (ledger never auto-mutated).`,
        variant: "success",
      });
      await Promise.all([loadData(), refreshCounts()]);
    } catch (err) {
      toast({
        title: `Failed to run ${level}`,
        description:
          err instanceof ClientApiError ? err.message : "Reconciliation run failed.",
        variant: "error",
      });
    } finally {
      setRunningLevel(null);
    }
  };

  const handleConfirmResolve = async () => {
    if (!resolveTarget) return;
    const trimmed = resolveNote.trim();
    if (resolveStatus !== "investigating" && trimmed.length < 10) {
      toast({
        title: "Resolution note too short",
        description: "Enter at least 10 characters explaining how this exception was addressed.",
        variant: "error",
      });
      return;
    }
    setResolving(true);
    try {
      await fetchJson(
        `/api/workspaces/${tenantId}/reconciliation/exceptions/${resolveTarget.id}/resolve`,
        {
          method: "POST",
          body: JSON.stringify({
            status: resolveStatus,
            resolutionNote: trimmed || undefined,
          }),
        },
      );
      toast({
        title: `Exception marked ${resolveStatus}`,
        description: resolveTarget.code,
        variant: "success",
      });
      setResolveTarget(null);
      setResolveNote("");
      await Promise.all([loadData(), refreshCounts()]);
    } catch (err) {
      toast({
        title: "Resolution failed",
        description:
          err instanceof ClientApiError ? err.message : "Could not update exception.",
        variant: "error",
      });
    } finally {
      setResolving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-text-primary">
            Reconciliation & Exceptions
          </h1>
          <p className="mt-0.5 text-xs text-text-secondary">
            Read-only L1 ledger, L2 balance projection, and L3 external settlement checks. Exceptions are resolved manually with audited notes.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadData()}
            disabled={loading}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
          {(["L1_ledger", "L2_projection", "L3_external"] as const).map((lvl) => (
            <Button
              key={lvl}
              variant={lvl === "L1_ledger" ? "primary" : "secondary"}
              size="sm"
              disabled={runningLevel !== null}
              onClick={() => void handleRunRecon(lvl)}
            >
              <Play className="h-3 w-3" aria-hidden="true" />
              {runningLevel === lvl ? `Running ${lvl.slice(0, 2)}…` : `Run ${lvl.slice(0, 2)}`}
            </Button>
          ))}
        </div>
      </div>

      <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="border-b border-border-subtle px-4 py-3">
          <h2 className="text-sm font-semibold text-text-primary">
            Exceptions Queue
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                <th className="px-4 py-2.5">Code</th>
                <th className="px-4 py-2.5">Level</th>
                <th className="px-4 py-2.5">Severity</th>
                <th className="px-4 py-2.5">Entity</th>
                <th className="px-4 py-2.5 text-right">Delta</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {exceptions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-text-secondary">
                    {loading ? "Checking exceptions…" : "Clean — zero reconciliation exceptions."}
                  </td>
                </tr>
              ) : (
                exceptions.map((exc) => (
                  <tr key={exc.id} className="hover:bg-muted/50">
                    <td className="px-4 py-2.5 font-mono text-[11px] text-text-primary">
                      {exc.code}
                    </td>
                    <td className="px-4 py-2.5 text-text-secondary">{exc.level}</td>
                    <td className="px-4 py-2.5">
                      <Badge variant={badgeVariantForStatus(exc.severity)}>
                        {exc.severity}
                      </Badge>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-text-secondary">
                      {exc.entity_type}:{exc.entity_id.slice(0, 8)}…
                    </td>
                    <td className="px-4 py-2.5 text-right font-medium tabular-nums text-text-primary">
                      {exc.delta_minor !== null && exc.currency
                        ? formatMinorUnits(String(exc.delta_minor), exc.currency)
                        : exc.delta_minor ?? "—"}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge variant={badgeVariantForStatus(exc.status)}>
                        {exc.status}
                      </Badge>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {exc.status === "open" || exc.status === "investigating" ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setResolveTarget(exc);
                            setResolveStatus("resolved");
                            setResolveNote("");
                          }}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Resolve
                        </Button>
                      ) : (
                        <span className="text-[11px] text-text-secondary">closed</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="border-b border-border-subtle px-4 py-3">
          <h2 className="text-sm font-semibold text-text-primary">Run History</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                <th className="px-4 py-2.5">Run ID</th>
                <th className="px-4 py-2.5">Level</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Checked</th>
                <th className="px-4 py-2.5 text-right">Exceptions</th>
                <th className="px-4 py-2.5 text-right">Completed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {loading && runs.length === 0 ? (
                <TableRowsSkeleton rows={4} columns={6} label="Loading reconciliation runs" />
              ) : runs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-text-secondary">
                    No reconciliation runs executed yet.
                  </td>
                </tr>
              ) : (
                runs.map((run) => (
                  <tr
                    key={run.id}
                    onClick={() => setSelectedRun(run)}
                    className="cursor-pointer transition-colors hover:bg-muted/50"
                  >
                    <td className="px-4 py-2.5">
                      <CopyId value={run.id} label="run ID" truncate={12} className="-ml-1.5" />
                    </td>
                    <td className="px-4 py-2.5 text-text-secondary">{run.level}</td>
                    <td className="px-4 py-2.5">
                      <Badge variant={badgeVariantForStatus(run.status)}>
                        {run.status.replace("_", " ")}
                      </Badge>
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-text-primary">
                      {run.checked_count}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-text-primary">
                      {run.exception_count}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-text-secondary">
                      {formatTs(run.completed_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <DetailDrawer
        open={Boolean(selectedRun)}
        onOpenChange={(open) => {
          if (!open) setSelectedRun(null);
        }}
        title={selectedRun ? `Reconciliation Run (${selectedRun.level})` : "Run"}
        description={selectedRun?.id}
        headerBadge={
          selectedRun ? (
            <Badge variant={badgeVariantForStatus(selectedRun.status)}>
              {selectedRun.status.replace("_", " ")}
            </Badge>
          ) : undefined
        }
      >
        {selectedRun ? (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-lg border border-border-subtle bg-canvas p-3">
                <span className="block text-[10px] uppercase tracking-[0.06em] text-text-muted">
                  Records Checked
                </span>
                <span className="mt-1 block text-lg font-semibold text-text-primary tabular-nums">
                  {selectedRun.checked_count}
                </span>
              </div>
              <div className="rounded-lg border border-border-subtle bg-canvas p-3">
                <span className="block text-[10px] uppercase tracking-[0.06em] text-text-muted">
                  Exceptions Found
                </span>
                <span className="mt-1 block text-lg font-semibold text-text-primary tabular-nums">
                  {selectedRun.exception_count}
                </span>
              </div>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                <span className="text-text-secondary">Run ID</span>
                <CopyId value={selectedRun.id} label="run ID" truncate={16} />
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                <span className="text-text-secondary">Triggered By</span>
                <span className="font-medium text-text-primary">{selectedRun.triggered_by}</span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                <span className="text-text-secondary">Started</span>
                <span className="tabular-nums text-text-primary">{formatTs(selectedRun.started_at)}</span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                <span className="text-text-secondary">Completed</span>
                <span className="tabular-nums text-text-primary">{formatTs(selectedRun.completed_at)}</span>
              </div>
            </div>
            <p className="rounded-lg border border-border-subtle bg-muted px-3 py-2 text-[11px] text-text-secondary">
              Verification never auto-mutates ledger rows or cached balances. Mismatches remain in the Exceptions Queue for audited manual resolution.
            </p>
          </div>
        ) : null}
      </DetailDrawer>

      <Dialog
        open={Boolean(resolveTarget)}
        onOpenChange={(open) => {
          if (!open && !resolving) setResolveTarget(null);
        }}
      >
        <DialogContent>
          <DialogTitle>Resolve Reconciliation Exception</DialogTitle>
          <DialogDescription className="mt-1">
            Audited manual sign-off for{" "}
            <span className="font-mono text-text-primary">{resolveTarget?.code}</span>.
            Never auto-mutates ledger entries.
          </DialogDescription>

          <div className="mt-4 space-y-3">
            <div>
              <label htmlFor="recon-st" className="block text-xs font-medium text-text-primary">
                Target Status
              </label>
              <select
                id="recon-st"
                value={resolveStatus}
                onChange={(e) =>
                  setResolveStatus(
                    e.target.value as "resolved" | "waived" | "investigating",
                  )
                }
                className="mt-1 h-9 w-full rounded-lg border border-border-subtle bg-surface px-3 text-xs text-text-primary focus:border-focus-ring focus:outline-none"
              >
                <option value="resolved">resolved</option>
                <option value="waived">waived</option>
                <option value="investigating">investigating</option>
              </select>
            </div>
            <div>
              <label htmlFor="recon-note" className="block text-xs font-medium text-text-primary">
                Resolution Note (min 10 chars to resolve/waive)
              </label>
              <textarea
                id="recon-note"
                rows={3}
                value={resolveNote}
                onChange={(e) => setResolveNote(e.target.value)}
                placeholder="Describe investigation findings and compensating journal ID if applicable…"
                className="mt-1 w-full rounded-lg border border-border-subtle bg-surface px-3 py-2 text-xs text-text-primary focus:border-focus-ring focus:outline-none"
              />
            </div>
          </div>

          <div className="mt-5 flex items-center justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={resolving}
              onClick={() => setResolveTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={resolving}
              onClick={() => void handleConfirmResolve()}
            >
              {resolving ? "Saving…" : "Save Decision"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
