import { StatusBadge } from "@/components/status-badge";

const KYB_CASES = [
  {
    id: "60000000-0000-4000-8000-000000000001",
    legalName: "Acme Treasury Inc.",
    country: "US",
    status: "approved",
    tier: "verified",
    provider: "mock-kyb",
  },
  {
    id: "60000000-0000-4000-8000-000000000002",
    legalName: "Acme Vendor Reserve LLC",
    country: "US",
    status: "under_review",
    tier: "basic",
    provider: "mock-kyb",
  },
];

export default function OnboardingPage() {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-text-primary">
          KYB Onboarding
        </h1>
        <p className="mt-0.5 text-xs text-text-secondary">
          Business verification queue backed by deterministic{" "}
          <span className="font-mono">MockKybProvider</span>. Zero tax IDs or
          beneficial owner documents mirrored to CRM.
        </p>
      </div>

      <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium text-text-secondary">
                <th className="px-4 py-2.5">Legal Entity</th>
                <th className="px-4 py-2.5">Country</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Tier</th>
                <th className="px-4 py-2.5">Provider</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {KYB_CASES.map((c) => (
                <tr key={c.id} className="hover:bg-surface-hover">
                  <td className="px-4 py-3">
                    <p className="font-medium text-text-primary">
                      {c.legalName}
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] text-text-muted">
                      {c.id}
                    </p>
                  </td>
                  <td className="px-4 py-3 font-mono text-text-secondary">
                    {c.country}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge label={c.status} />
                  </td>
                  <td className="px-4 py-3 font-mono text-text-secondary">
                    {c.tier}
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-text-muted">
                    {c.provider}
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
