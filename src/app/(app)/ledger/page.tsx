import { StatusBadge } from "@/components/status-badge";

const JOURNALS = [
  {
    id: "jrn-seed-acme-usd",
    type: "funding",
    currency: "USD",
    debit: "250,000.00",
    credit: "250,000.00",
    seal: "sealed",
    desc: "Sandbox opening funding (Acme Operating USD)",
  },
  {
    id: "jrn-seed-acme-eur",
    type: "funding",
    currency: "EUR",
    debit: "100,000.00",
    credit: "100,000.00",
    seal: "sealed",
    desc: "Sandbox opening funding (Acme Operating EUR)",
  },
  {
    id: "jrn-seed-acme-gbp",
    type: "funding",
    currency: "GBP",
    debit: "75,000.00",
    credit: "75,000.00",
    seal: "sealed",
    desc: "Sandbox opening funding (Acme Operating GBP)",
  },
  {
    id: "jrn-seed-tr-settled",
    type: "settlement",
    currency: "USD",
    debit: "5,000.00",
    credit: "5,000.00",
    seal: "sealed",
    desc: "Settled internal vendor float top-up",
  },
];

export default function LedgerPage() {
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-text-primary">
            Double-Entry Ledger
          </h1>
          <p className="mt-0.5 text-xs text-text-secondary">
            Append-only balanced journals guarded by SQLite immutability and
            zero-sum seal triggers. Corrections strictly via compensating
            reversals.
          </p>
        </div>
        <StatusBadge label="UPDATE / DELETE Blocked" tone="success" />
      </div>

      <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium text-text-secondary">
                <th className="px-4 py-2.5">Journal ID</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5">Description</th>
                <th className="px-4 py-2.5 text-right">Debit</th>
                <th className="px-4 py-2.5 text-right">Credit</th>
                <th className="px-4 py-2.5">Seal</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {JOURNALS.map((j) => (
                <tr
                  key={j.id}
                  className="transition-colors hover:bg-surface-hover"
                >
                  <td className="px-4 py-3 font-mono text-[11px] text-text-primary">
                    {j.id}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge label={j.type} tone="neutral" mono />
                  </td>
                  <td className="px-4 py-3 text-text-secondary">{j.desc}</td>
                  <td className="px-4 py-3 text-right font-medium text-text-primary tabular-nums">
                    {j.debit}{" "}
                    <span className="font-mono text-[10px] text-text-muted">
                      {j.currency}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right font-medium text-text-primary tabular-nums">
                    {j.credit}{" "}
                    <span className="font-mono text-[10px] text-text-muted">
                      {j.currency}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge label={j.seal} tone="success" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
