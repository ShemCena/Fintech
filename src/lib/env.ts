import { z } from "zod";

const hexSecretSchema = z
  .string()
  .min(32, "secret must be at least 32 characters")
  .refine(
    (val) => !/replace-with-|placeholder/i.test(val),
    "secret must not be a placeholder value",
  );

const databaseUrlSchema = z
  .string()
  .min(1)
  .refine(
    (val) => val.trim() === ":memory:" || val.trim().startsWith("file:"),
    "DATABASE_URL must be ':memory:' or start with 'file:'",
  );

const httpUrlSchema = z.string().url().refine((val) => {
  const parsed = new URL(val);
  return parsed.protocol === "http:" || parsed.protocol === "https:";
}, "must be an http(s) URL");

const booleanFlagSchema = z
  .enum(["true", "false"])
  .optional()
  .transform((val) => val === "true");

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: databaseUrlSchema.default("file:./.data/fintech.sqlite"),
    BETTER_AUTH_SECRET: hexSecretSchema,
    BETTER_AUTH_URL: httpUrlSchema,
    AUDIT_IP_SALT: hexSecretSchema,
    WEBHOOK_SIGNING_KEK: hexSecretSchema,
    CRM_APP_URL: httpUrlSchema,
    FINTECH_APP_URL: httpUrlSchema,
    SANDBOX_MODE: booleanFlagSchema.default(true),
    MFA_ENFORCED: booleanFlagSchema.default(false),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production") {
      if (env.DATABASE_URL.trim() === ":memory:") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["DATABASE_URL"],
          message: "in-memory SQLite is forbidden in production",
        });
      }
      const parsedAuthUrl = new URL(env.BETTER_AUTH_URL);
      const isLoopback =
        parsedAuthUrl.hostname === "localhost" ||
        parsedAuthUrl.hostname === "127.0.0.1" ||
        parsedAuthUrl.hostname === "[::1]";
      if (!env.BETTER_AUTH_URL.startsWith("https://") && !(env.SANDBOX_MODE && isLoopback)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["BETTER_AUTH_URL"],
          message:
            "BETTER_AUTH_URL must use https:// in production (loopback http allowed only when SANDBOX_MODE=true)",
        });
      }
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function parseEnv(
  source: Record<string, string | undefined> = process.env,
): AppEnv {
  return envSchema.parse(source);
}

export function safeParseEnv(
  source: Record<string, string | undefined> = process.env,
) {
  return envSchema.safeParse(source);
}

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}
