import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertValidMutationRequest } from "@/lib/csrf";
import { classifyFintechDbError } from "@/lib/db-errors";
import { parseEnv, resetEnvCacheForTests } from "@/lib/env";
import { handleRouteError } from "@/lib/errors";
import { logger } from "@/lib/logger";

const BASE_ENV = {
  DATABASE_URL: "file:./.data/fintech.sqlite",
  BETTER_AUTH_SECRET: "a".repeat(64),
  BETTER_AUTH_URL: "http://localhost:3001",
  AUDIT_IP_SALT: "b".repeat(64),
  WEBHOOK_SIGNING_KEK: "c".repeat(64),
  CRM_APP_URL: "http://localhost:3000",
  FINTECH_APP_URL: "http://localhost:3001",
};

describe("Wave 1 Security: CSRF / Origin Guard", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const [k, v] of Object.entries(BASE_ENV)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    resetEnvCacheForTests();
  });

  afterEach(() => {
    for (const k of Object.keys(BASE_ENV)) {
      if (saved[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = saved[k];
      }
    }
    resetEnvCacheForTests();
  });
  it("allows matching Origin with application/json", () => {
    const req = new Request("http://localhost:3001/api/test", {
      method: "POST",
      headers: {
        origin: "http://localhost:3001",
        "content-type": "application/json",
      },
    });
    expect(() => assertValidMutationRequest(req)).not.toThrow();
  });

  it("blocks cross-site Sec-Fetch-Site, mismatched Origin/Referer, and browser calls with no Origin", () => {
    expect(() =>
      assertValidMutationRequest({
        headers: new Headers({
          "sec-fetch-site": "cross-site",
          origin: "http://localhost:3001",
          "content-type": "application/json",
        }),
      }),
    ).toThrow(/cross-site/i);

    expect(() =>
      assertValidMutationRequest({
        headers: new Headers({
          origin: "https://evil.example",
          "content-type": "application/json",
        }),
      }),
    ).toThrow(/invalid request origin/i);

    expect(() =>
      assertValidMutationRequest({
        headers: new Headers({
          referer: "https://evil.example/page",
          "content-type": "application/json",
        }),
      }),
    ).toThrow(/invalid request referer/i);

    expect(() =>
      assertValidMutationRequest({
        headers: new Headers({
          "sec-fetch-mode": "cors",
          "content-type": "application/json",
        }),
      }),
    ).toThrow(/Origin or Referer/i);
  });

  it("blocks non-JSON content-type on cookie mutations and exempts Bearer API key requests", () => {
    expect(() =>
      assertValidMutationRequest({
        headers: new Headers({
          origin: "http://localhost:3001",
          "content-type": "text/plain",
        }),
      }),
    ).toThrow(/application\/json/i);

    expect(() =>
      assertValidMutationRequest({
        headers: new Headers({
          authorization: "Bearer aa_int_12345678_abcdefghijklmnopqrstuv",
          "sec-fetch-site": "cross-site",
          "content-type": "text/plain",
        }),
      }),
    ).not.toThrow();
  });
});

describe("Wave 1 Security: Production env fail-closed & error mapping", () => {
  it("fails closed in production when SANDBOX_MODE is omitted", () => {
    expect(() =>
      parseEnv({
        ...BASE_ENV,
        NODE_ENV: "production",
        BETTER_AUTH_URL: "https://fintech.example.com",
      }),
    ).toThrow(/SANDBOX_MODE/);
  });

  it("rejects MFA_ENFORCED=false in live non-sandbox production", () => {
    expect(() =>
      parseEnv({
        ...BASE_ENV,
        NODE_ENV: "production",
        SANDBOX_MODE: "false",
        MFA_ENFORCED: "false",
        BETTER_AUTH_URL: "https://fintech.example.com",
      }),
    ).toThrow(/MFA_ENFORCED/);
  });

  it("defaults MFA_ENFORCED=true in live non-sandbox production when omitted", () => {
    const parsed = parseEnv({
      ...BASE_ENV,
      NODE_ENV: "production",
      SANDBOX_MODE: "false",
      BETTER_AUTH_URL: "https://fintech.example.com",
    });
    expect(parsed.SANDBOX_MODE).toBe(false);
    expect(parsed.MFA_ENFORCED).toBe(true);
  });

  it("maps trigger errors in classifyFintechDbError", () => {
    expect(classifyFintechDbError(new Error("LEDGER_ACCOUNT_MISMATCH: bad")).code).toBe(
      "LEDGER_ACCOUNT_MISMATCH",
    );
    expect(classifyFintechDbError(new Error("LEDGER_JOURNAL_MISMATCH: bad")).code).toBe(
      "LEDGER_JOURNAL_MISMATCH",
    );
    expect(classifyFintechDbError(new Error("SEAL_JOURNAL_MISMATCH")).code).toBe(
      "SEAL_JOURNAL_MISMATCH",
    );
    expect(classifyFintechDbError(new Error("REVERSAL_ORIGINAL_INVALID")).code).toBe(
      "REVERSAL_ORIGINAL_INVALID",
    );
    expect(classifyFintechDbError(new Error("HOLD_ALREADY_RESOLVED")).code).toBe(
      "HOLD_ALREADY_RESOLVED",
    );
    expect(classifyFintechDbError(new Error("EXCEPTION_ALREADY_TERMINAL")).code).toBe(
      "EXCEPTION_ALREADY_TERMINAL",
    );
  });

  it("logs redacted error details on unexpected 500s in handleRouteError", async () => {
    const spy = vi.spyOn(logger, "error").mockImplementation(() => {});
    try {
      const res = handleRouteError(
        new Error("SQL failed for token sk_live_secret1234567890"),
        "corr-500",
      );
      expect(res.status).toBe(500);
      expect(spy).toHaveBeenCalledTimes(1);
      const loggedMeta = spy.mock.calls[0]?.[1] as Record<string, unknown>;
      expect(String(loggedMeta?.message)).not.toContain("sk_live_secret1234567890");
    } finally {
      spy.mockRestore();
    }
  });
});
