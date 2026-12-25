import { describe, expect, it } from "vitest";
import { parseEnv } from "@/lib/env";

const BASE = {
  DATABASE_URL: "file:./.data/fintech.sqlite",
  BETTER_AUTH_SECRET: "a".repeat(64),
  AUDIT_IP_SALT: "b".repeat(64),
  WEBHOOK_SIGNING_KEK: "c".repeat(64),
  CRM_APP_URL: "http://localhost:3000",
  FINTECH_APP_URL: "http://localhost:3001",
};

describe("env production HTTPS / sandbox loopback guard", () => {
  it("allows loopback HTTP BETTER_AUTH_URL under NODE_ENV=production when SANDBOX_MODE=true", () => {
    const parsed = parseEnv({
      ...BASE,
      NODE_ENV: "production",
      SANDBOX_MODE: "true",
      BETTER_AUTH_URL: "http://localhost:3001",
    });
    expect(parsed.BETTER_AUTH_URL).toBe("http://localhost:3001");
  });

  it("rejects loopback HTTP BETTER_AUTH_URL under NODE_ENV=production when SANDBOX_MODE=false", () => {
    expect(() =>
      parseEnv({
        ...BASE,
        NODE_ENV: "production",
        SANDBOX_MODE: "false",
        BETTER_AUTH_URL: "http://localhost:3001",
      }),
    ).toThrow(/https:\/\//i);
  });

  it("rejects non-loopback HTTP BETTER_AUTH_URL under NODE_ENV=production even when SANDBOX_MODE=true", () => {
    expect(() =>
      parseEnv({
        ...BASE,
        NODE_ENV: "production",
        SANDBOX_MODE: "true",
        BETTER_AUTH_URL: "http://fintech.example.com",
      }),
    ).toThrow(/https:\/\//i);
  });
});
