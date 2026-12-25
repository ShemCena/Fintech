import { StatusBadge } from "@/components/status-badge";

const SEEDED_ACCOUNTS = [
  {
    id: "40000000-0000-4000-8000-000000000001",
    name: "Acme Operating",
    status: "active",
    kycStatus: "approved",
    kycTier: "verified",
    wallets: [
      { currency: "USD", available: "245,000.00", held: "0.00" },
      { currency: "EUR", available: "100,000.00", held: "0.00" },
      { currency: "GBP", available: "75,000.00", held: "0.00" },
    ],
  },
  {
    id: "40000000-0000-4000-8000-000000000002",
    name: "Acme Vendor Reserve",
    status: "pending",
    kycStatus: "under_review",
    kycTier: "basic",
    wallets: [{ currency: "USD", available: "30,000.00", held: "0.00" }],
  },
];

export default function AccountsPage() {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-text-primary">
          Accounts & Wallets
        </h1>
        <p className="mt-0.5 text-xs text-text-secondary">
          Business entities paired with dedicated <span className="font-mono">:available</span> and{" "}
          <span className="font-mono">:held</span> ledger liability accounts.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {SEEDED_ACCOUNTS.map((acct) => (
          <section
            key={acct.id}
            className="ft-panel-enter space-y-3 rounded-xl border border-border-subtle bg-surface p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-text-primary">
                  {acct.name}
                </h2>
                <p className="mt-0.5 font-mono text-[10px] text-text-muted">
                  {acct.id}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <StatusBadge label={acct.status} />
                <StatusBadge label={acct.kycStatus} />
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-border-subtle">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium text-text-secondary">
                    <th className="px-3 py-2">Currency</th>
                    <th className="px-3 py-2 text-right">Available</th>
                    <th className="px-3 py-2 text-right">Held</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {acct.wallets.map((w) => (
                    <tr key={w.currency}>
                      <td className="px-3 py-2.5 font-mono font-medium text-text-primary">
                        {w.currency}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold text-text-primary tabular-nums">
                        {w.available}
                      </td>
                      <td className="px-3 py-2.5 text-right text-text-secondary tabular-nums">
                        {w.held}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-text-muted">
              KYB Tier: <span className="font-mono">{acct.kycTier}</span> ·
              Balances strictly derived from immutable ledger entries.
            </p>
          </section>
        ))}
      </div>
    </div>
  );
}
