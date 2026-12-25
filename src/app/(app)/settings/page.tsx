"use client";

import { Moon, Sun } from "lucide-react";
import { StatusBadge } from "@/components/status-badge";
import { useTheme } from "@/components/theme-provider";

const LIMITS = [
  { currency: "USD", threshold: "10,000.00", perTx: "100,000.00", daily: "250,000.00" },
  { currency: "EUR", threshold: "10,000.00", perTx: "100,000.00", daily: "250,000.00" },
  { currency: "GBP", threshold: "10,000.00", perTx: "100,000.00", daily: "250,000.00" },
  { currency: "JPY", threshold: "1,500,000", perTx: "15,000,000", daily: "37,500,000" },
  { currency: "KWD", threshold: "3,000.000", perTx: "30,000.000", daily: "75,000.000" },
];

export default function SettingsPage() {
  const { preference, setTheme } = useTheme();

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-text-primary">
          Settings, Limits & Security
        </h1>
        <p className="mt-0.5 text-xs text-text-secondary">
          Static transfer caps, appearance parity, and sandbox security posture.
        </p>
      </div>

      <section className="rounded-xl border border-border-subtle bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xs font-semibold text-text-primary">
              Theme Parity
            </h2>
            <p className="text-[11px] text-text-muted">
              Light Matte default + Obsidian Fintech dark mode (shared tokens
              with AutoApply CRM).
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTheme("light")}
              className={`ft-press inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-medium ${
                preference === "light"
                  ? "border-accent-primary bg-accent-subtle text-accent-text"
                  : "border-border-subtle bg-canvas text-text-secondary"
              }`}
            >
              <Sun className="h-3.5 w-3.5" />
              Light Matte
            </button>
            <button
              type="button"
              onClick={() => setTheme("dark")}
              className={`ft-press inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-medium ${
                preference === "dark"
                  ? "border-accent-primary bg-accent-subtle text-accent-text"
                  : "border-border-subtle bg-canvas text-text-secondary"
              }`}
            >
              <Moon className="h-3.5 w-3.5" />
              Obsidian Dark
            </button>
          </div>
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h2 className="text-xs font-semibold text-text-primary">
            Static Transfer Limits (`tenant_transfer_limits`)
          </h2>
          <StatusBadge label="flat-v1" tone="accent" mono />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border-subtle bg-muted text-[11px] font-medium text-text-secondary">
                <th className="px-4 py-2.5">Currency</th>
                <th className="px-4 py-2.5 text-right">Approval Threshold</th>
                <th className="px-4 py-2.5 text-right">Per-Tx Limit</th>
                <th className="px-4 py-2.5 text-right">Daily Limit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {LIMITS.map((row) => (
                <tr key={row.currency}>
                  <td className="px-4 py-2.5 font-mono font-medium text-text-primary">
                    {row.currency}
                  </td>
                  <td className="px-4 py-2.5 text-right text-text-primary tabular-nums">
                    {row.threshold}
                  </td>
                  <td className="px-4 py-2.5 text-right text-text-primary tabular-nums">
                    {row.perTx}
                  </td>
                  <td className="px-4 py-2.5 text-right text-text-primary tabular-nums">
                    {row.daily}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-border-subtle bg-surface p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-text-primary">
              MFA & Step-Up Auth
            </h3>
            <StatusBadge label="Sandbox Optional" tone="warning" />
          </div>
          <p className="mt-1.5 text-[11px] text-text-secondary">
            Better Auth <span className="font-mono">two-factor</span> plugin is
            wired. <span className="font-mono">MFA_ENFORCED=true</span> is a
            mandatory release gate for F4 live money.
          </p>
        </div>
        <div className="rounded-xl border border-border-subtle bg-surface p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-text-primary">
              API Keys & Webhook Secrets
            </h3>
            <StatusBadge label="Hashed / AES-GCM" tone="success" />
          </div>
          <p className="mt-1.5 text-[11px] text-text-secondary">
            Zero plaintext <span className="font-mono">aa_int_*</span> tokens
            or <span className="font-mono">whsec_*</span> secrets are ever
            returned from GET endpoints.
          </p>
        </div>
      </section>
    </div>
  );
}
