import { StatusBadge } from "@/components/status-badge";

const RECON_CHECKS = [
  {
    level: "L1",
    name: "Internal Ledger Integrity",
    detail: "SUM(debit) === SUM(credit) across all sealed journals",
    status: "clean",
    exceptions: 0,
  },
  {
    level: "L2",
    name: "Balance Projection vs Entries",
    detail: "ledger_account_balances matches derived SUM(ledger_entries)",
    status: "clean",
    exceptions: 0,
  },
  {
    level: "L3",
    name: "External Settlement Port (Mock)",
    detail: "SettlementSource interface stub active; live feeds deferred to F4",
    status: "connected",
    exceptions: 0,
  },
];

export default function ReconciliationPage() {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-text-primary">
          Reconciliation & Exceptions
        </h1>
        <p className="mt-0.5 text-xs text-text-secondary">
          Three-level verification checks. Exceptions are resolved manually via
          compensating reversals — reconciliation never auto-mutates the ledger.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {RECON_CHECKS.map((chk) => (
          <section
            key={chk.level}
            className="ft-card-interactive space-y-2 rounded-xl border border-border-subtle bg-surface p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="rounded bg-accent-subtle px-2 py-0.5 font-mono text-[11px] font-semibold text-accent-text">
                {chk.level}
              </span>
              <StatusBadge label={chk.status} />
            </div>
            <h2 className="text-xs font-semibold text-text-primary">
              {chk.name}
            </h2>
            <p className="text-[11px] text-text-secondary">{chk.detail}</p>
            <p className="pt-1 font-mono text-[11px] text-text-muted tabular-nums">
              Open exceptions: {chk.exceptions}
            </p>
          </section>
        ))}
      </div>

      <section className="rounded-xl border border-dashed border-border-subtle bg-surface p-8 text-center">
        <p className="text-xs font-medium text-text-primary">
          No open reconciliation exceptions
        </p>
        <p className="mt-1 text-xs text-text-muted">
          Any L1/L2 invariant drift or outbox sequence gap appears here with a
          deduplicated fingerprint for manual review.
        </p>
      </section>
    </div>
  );
}
