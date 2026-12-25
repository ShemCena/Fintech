import { existsSync, statfsSync } from "node:fs";
import { resolve } from "node:path";

const REQUIRED_KEYS = [
  "DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_URL",
  "AUDIT_IP_SALT",
  "WEBHOOK_SIGNING_KEK",
  "CRM_APP_URL",
  "FINTECH_APP_URL",
];

const PLACEHOLDER_RE = /replace-with-|placeholder|example\.db/i;

function checkNodeSqlite() {
  const [majorStr = "0"] = process.versions.node.split(".");
  const major = Number.parseInt(majorStr, 10);
  if (major < 24) {
    return `Node ${process.versions.node} detected; Node 24+ is required for built-in node:sqlite parity.`;
  }
  return null;
}

async function verifySqliteImport() {
  try {
    const mod = await import("node:sqlite");
    if (typeof mod.DatabaseSync !== "function") {
      return "node:sqlite loaded but DatabaseSync is missing.";
    }
    return null;
  } catch (err) {
    return `Failed to import node:sqlite: ${err instanceof Error ? err.message : String(err)}`;
  }
}

function checkDiskSpace() {
  try {
    const stats = statfsSync(process.cwd());
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    const freeMb = freeBytes / (1024 * 1024);
    if (freeMb < 600) {
      return `WARNING: Low disk space (${freeMb.toFixed(0)} MB free < 600 MB threshold).`;
    }
    console.log(`[doctor] Disk free: ${(freeMb / 1024).toFixed(2)} GB`);
  } catch {
    // Non-fatal on filesystems where statfsSync is unavailable.
  }
  return null;
}

async function main() {
  const errors = [];
  const nodeIssue = checkNodeSqlite();
  if (nodeIssue) {
    errors.push(nodeIssue);
  } else {
    const sqliteIssue = await verifySqliteImport();
    if (sqliteIssue) {
      errors.push(sqliteIssue);
    } else {
      console.log(`[doctor] Node ${process.versions.node} + node:sqlite OK`);
    }
  }

  const diskWarning = checkDiskSpace();
  if (diskWarning) {
    console.warn(`[doctor] ${diskWarning}`);
  }

  const envLocalPath = resolve(process.cwd(), ".env.local");
  if (!existsSync(envLocalPath)) {
    errors.push(
      "Missing .env.local (copy .env.example to .env.local and fill generated 64-hex secrets).",
    );
  } else {
    process.loadEnvFile(envLocalPath);
    for (const key of REQUIRED_KEYS) {
      const value = process.env[key]?.trim() ?? "";
      if (!value) {
        errors.push(`Missing required env key in .env.local: ${key}`);
      } else if (PLACEHOLDER_RE.test(value)) {
        errors.push(`Env key ${key} still contains a placeholder value.`);
      }
    }
    for (const hexKey of [
      "BETTER_AUTH_SECRET",
      "AUDIT_IP_SALT",
      "WEBHOOK_SIGNING_KEK",
    ]) {
      const value = process.env[hexKey]?.trim() ?? "";
      if (value && value.length < 32) {
        errors.push(`Env key ${hexKey} must be at least 32 characters.`);
      }
    }
  }

  if (errors.length > 0) {
    console.error("[doctor] FAILED:");
    for (const issue of errors) {
      console.error(`  - ${issue}`);
    }
    process.exit(1);
  }

  console.log("[doctor] OK — environment ready.");
}

main();
