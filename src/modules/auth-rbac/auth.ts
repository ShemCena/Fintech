// SPEC-SEC-01 §1 & FD-003 — Independent Better Auth instance with two-factor plugin.
// No public self-signup, isolated cookies, Worker-safe env access via getEnv().

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { twoFactor } from "better-auth/plugins";
import { getDb } from "@/db";
import {
  account,
  session,
  twoFactor as twoFactorTable,
  user,
  verification,
} from "@/db/schema";
import { getEnv } from "@/modules/core-runtime";

function buildAuthInstance() {
  const env = getEnv();
  const isProdHttps =
    env.NODE_ENV === "production" && env.BETTER_AUTH_URL.startsWith("https://");

  return betterAuth({
    appName: "AutoApply Fintech",
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    database: drizzleAdapter(getDb(), {
      provider: "sqlite",
      schema: {
        user,
        session,
        account,
        verification,
        twoFactor: twoFactorTable,
      },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // 24 hours rolling refresh
      cookieCache: {
        enabled: false,
      },
    },
    advanced: {
      cookiePrefix: isProdHttps ? "__Host-fintech" : "fintech",
      useSecureCookies: isProdHttps,
      defaultCookieAttributes: {
        httpOnly: true,
        secure: isProdHttps,
        sameSite: "lax",
        path: "/",
      },
    },
    plugins: [
      twoFactor({
        issuer: "AutoApply Fintech",
      }),
    ],
  });
}

type AuthInstance = ReturnType<typeof buildAuthInstance>;

const globalForAuth = globalThis as unknown as {
  __fintechAuth?: AuthInstance;
};

export function getAuth(): AuthInstance {
  if (!globalForAuth.__fintechAuth) {
    globalForAuth.__fintechAuth = buildAuthInstance();
  }
  return globalForAuth.__fintechAuth;
}
