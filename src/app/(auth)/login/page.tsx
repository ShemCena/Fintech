"use client";

import { Loader2, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

// Executive login: strictly zero theme toggle on login surface.
export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          message?: string;
        };
        setError(body.message ?? "Invalid email or password.");
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-canvas px-4 py-12">
      <div className="ft-panel-enter w-full max-w-sm rounded-xl border border-border-subtle bg-surface p-6">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-primary text-xs font-bold text-accent-foreground">
            FT
          </span>
          <div>
            <h1 className="text-sm font-semibold tracking-tight text-text-primary">
              AutoApply Fintech
            </h1>
            <p className="text-[11px] text-text-muted">
              Treasury & Ledger Sandbox
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="email"
              className="block text-xs font-medium text-text-secondary"
            >
              Work email
            </label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="owner@acme.test"
              className="block min-h-11 w-full rounded-lg border border-border-subtle bg-canvas px-3 text-sm text-text-primary placeholder:text-text-muted focus:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring sm:min-h-9 sm:text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="password"
              className="block text-xs font-medium text-text-secondary"
            >
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="block min-h-11 w-full rounded-lg border border-border-subtle bg-canvas px-3 text-sm text-text-primary focus:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring sm:min-h-9 sm:text-xs"
            />
          </div>

          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-danger-text/20 bg-danger-bg px-3 py-2 text-xs text-danger-text"
            >
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="ft-press inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-accent-primary px-4 text-xs font-medium text-accent-foreground hover:bg-accent-primary-hover disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-9"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Signing in…
              </>
            ) : (
              "Sign in"
            )}
          </button>
        </form>

        <div className="mt-5 flex items-center gap-2 border-t border-border-subtle pt-4 text-[11px] text-text-muted">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-accent-text" />
          <span>Invite-only sandbox. Separate session from AutoApply CRM.</span>
        </div>
      </div>
    </div>
  );
}
