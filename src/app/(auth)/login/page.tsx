"use client";

import { AlertCircle, ArrowRight, Eye, EyeOff, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showForgotHelp, setShowForgotHelp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const isReady = email.trim().length > 0 && password.length > 0;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !isReady) {
      return;
    }

    setError(null);
    setPending(true);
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
      setError("Unable to sign in right now. Please try again.");
    } finally {
      setPending(false);
    }
  };

  return (
    <main className="aa-light-form relative flex min-h-screen w-full flex-col items-center justify-center bg-[#f6f7f9] px-4 py-10 text-[#111318] [color-scheme:light] [background-image:radial-gradient(rgba(17,19,24,0.06)_1px,transparent_1px)] [background-size:24px_24px]">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_60%_50%_at_50%_0%,rgba(37,99,235,0.06),transparent_70%)]"
      />

      <div className="aa-panel-enter relative z-10 flex w-full max-w-[400px] flex-col items-center">
        <div className="w-full rounded-2xl border border-[#e4e7ec] bg-white px-7 py-8 shadow-[0_12px_32px_-12px_rgba(16,24,40,0.1),0_1px_2px_rgba(16,24,40,0.04)] sm:px-8 sm:py-9">
          <div className="mb-7 flex flex-col items-center text-center">
            <div
              className="mb-4 flex h-10 w-10 items-center justify-center rounded-[11px] bg-[#111318] text-white shadow-[0_4px_12px_rgba(17,19,24,0.18)]"
              aria-hidden="true"
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 16 16"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="M8 2L13.5 12.5H10.7L8 7.1L5.3 12.5H2.5L8 2Z"
                  fill="currentColor"
                />
              </svg>
            </div>
            <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-[#111318]">
              Sign in to AutoApply
            </h1>
            <p className="mt-1 text-[13.5px] text-[#5c6470]">
              Enter your credentials to open your treasury workspace.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            {error ? (
              <div
                role="alert"
                className="aa-banner-enter flex items-start gap-2 rounded-lg border border-[#fecaca] border-l-2 border-l-[#dc2626] bg-[#fef2f2] px-3 py-2.5 text-[12.5px] font-medium text-[#b91c1c]"
              >
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0"
                  aria-hidden="true"
                />
                <span>{error}</span>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label
                htmlFor="login-email"
                className="block text-[12.5px] font-medium text-[#272c35]"
              >
                Work email
              </label>
              <input
                id="login-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="owner@acme.test"
                className="block h-11 w-full rounded-[10px] border border-[#d5dbe3] bg-white px-3.5 text-[14px] text-[#111318] shadow-[0_1px_2px_rgba(16,24,40,0.03)] placeholder:text-[#8c95a3] transition-[border-color,box-shadow] duration-150 hover:border-[#b6bfcc] focus:border-[#2563eb] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-[#2563eb]/14"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="login-password"
                  className="block text-[12.5px] font-medium text-[#272c35]"
                >
                  Password
                </label>
                <button
                  type="button"
                  onClick={() => setShowForgotHelp((prev) => !prev)}
                  className="cursor-pointer rounded-sm text-[12px] font-medium text-[#4b5563] transition-colors hover:text-[#111318] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]/40"
                >
                  Forgot password?
                </button>
              </div>
              <div className="relative">
                <input
                  id="login-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Enter your password"
                  className="block h-11 w-full rounded-[10px] border border-[#d5dbe3] bg-white pr-11 pl-3.5 text-[14px] text-[#111318] shadow-[0_1px_2px_rgba(16,24,40,0.03)] placeholder:text-[#8c95a3] transition-[border-color,box-shadow] duration-150 hover:border-[#b6bfcc] focus:border-[#2563eb] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-[#2563eb]/14"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  className="aa-press-icon absolute inset-y-0 right-0 flex w-10 cursor-pointer items-center justify-center rounded-r-[10px] text-[#7a8391] transition-colors hover:text-[#111318] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]/40"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
              {showForgotHelp ? (
                <p
                  role="status"
                  className="rounded-lg border border-[#e4e7ec] bg-[#f8f9fb] px-3 py-2 text-[12px] leading-relaxed text-[#525a66]"
                >
                  Contact your workspace administrator to reset your password or
                  issue a new invite link.
                </p>
              ) : null}
            </div>

            <button
              type="submit"
              disabled={pending || !isReady}
              className="group aa-press mt-2 flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] bg-[#111318] px-4 text-[14px] font-medium text-white shadow-[0_1px_2px_rgba(16,24,40,0.14)] transition-[background-color,color,transform] duration-150 hover:bg-[#1f2430] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111318]/40 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-[#eceff3] disabled:text-[#8b94a3] disabled:shadow-none"
            >
              {pending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Signing in...</span>
                </>
              ) : (
                <>
                  <span>Continue</span>
                  <ArrowRight
                    className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5"
                    aria-hidden="true"
                  />
                </>
              )}
            </button>
          </form>
        </div>

        <p className="mt-5 text-center text-[12px] text-[#6b7280]">
          Invitation-only workspace · © 2026 AutoApply
        </p>
      </div>
    </main>
  );
}
