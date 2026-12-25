import { beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { resetEnvCacheForTests } from "@/lib/env";
import { getAuth } from "@/modules/auth-rbac";

beforeAll(() => {
  if (existsSync(".env.local")) {
    process.loadEnvFile(".env.local");
  }
  resetEnvCacheForTests();
});

describe("Better Auth Drizzle schema alignment", () => {
  it("initializes and serves POST /api/auth/sign-in/email without SchemaMismatchError", async () => {
    const auth = getAuth();
    const req = new Request("http://localhost:3001/api/auth/sign-in/email", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3001",
      },
      body: JSON.stringify({
        email: "nonexistent@acme.test",
        password: "WrongPassword123!",
      }),
    });
    const res = await auth.handler(req);
    expect([400, 401, 403]).toContain(res.status);
  });
});
