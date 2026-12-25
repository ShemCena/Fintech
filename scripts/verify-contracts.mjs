import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

const CONTRACTS_DIR = resolve(process.cwd(), "contracts/v1");
const JSON_SCHEMA_DIR = resolve(CONTRACTS_DIR, "json-schema");
const FIXTURES_DIR = resolve(CONTRACTS_DIR, "fixtures");
const MANIFEST_PATH = resolve(CONTRACTS_DIR, "manifest.sha256");

const WRITE_MODE = process.argv.includes("--write");

function sha256Lf(content) {
  return createHash("sha256")
    .update(content.replace(/\r\n/g, "\n"), "utf8")
    .digest("hex");
}

function generateSchemasViaTsx() {
  const code = `
    import { z } from "zod";
    import * as mod from "./contracts/v1/index.ts";
    const c = mod.default ?? mod;
    const entries = [
      ["error-envelope", c.errorEnvelopeSchema],
      ["api-money", c.apiMoneySchema],
      ["webhook-headers", c.webhookHeadersSchema],
      ["fintech-to-crm-event", c.fintechToCrmEventSchema],
      ["crm-to-fintech-event", c.crmToFintechEventSchema],
    ];
    const out = {};
    for (const [name, schema] of entries) {
      if (!schema) throw new Error("Missing schema export: " + name);
      out[name] = JSON.stringify(z.toJSONSchema(schema), null, 2) + "\\n";
    }
    process.stdout.write(JSON.stringify(out));
  `;
  const raw = execFileSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module"],
    { input: code, encoding: "utf8" },
  );
  return JSON.parse(raw);
}

function collectManifestFiles() {
  const rels = [];
  if (existsSync(JSON_SCHEMA_DIR)) {
    for (const f of readdirSync(JSON_SCHEMA_DIR)
      .filter((x) => x.endsWith(".schema.json"))
      .sort()) {
      rels.push(`json-schema/${f}`);
    }
  }
  if (existsSync(FIXTURES_DIR)) {
    for (const f of readdirSync(FIXTURES_DIR)
      .filter((x) => x.endsWith(".json"))
      .sort()) {
      rels.push(`fixtures/${f}`);
    }
  }
  return rels;
}

function main() {
  const generated = generateSchemasViaTsx();

  if (WRITE_MODE) {
    mkdirSync(JSON_SCHEMA_DIR, { recursive: true });
    for (const [name, content] of Object.entries(generated)) {
      writeFileSync(resolve(JSON_SCHEMA_DIR, `${name}.schema.json`), content, "utf8");
    }
    const rels = collectManifestFiles();
    const manifestLines = rels.map((rel) => {
      const text = readFileSync(resolve(CONTRACTS_DIR, rel), "utf8");
      return `${sha256Lf(text)}  ${rel}`;
    });
    writeFileSync(MANIFEST_PATH, `${manifestLines.join("\n")}\n`, "utf8");
    console.log(
      `[verify-contracts] WROTE ${Object.keys(generated).length} JSON schema(s) and manifest (${rels.length} artifacts).`,
    );
    return;
  }

  const errors = [];

  for (const [name, expectedContent] of Object.entries(generated)) {
    const filePath = resolve(JSON_SCHEMA_DIR, `${name}.schema.json`);
    if (!existsSync(filePath)) {
      errors.push(`Missing generated schema: json-schema/${name}.schema.json`);
      continue;
    }
    const actual = readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
    if (actual !== expectedContent) {
      errors.push(
        `Schema drift detected in json-schema/${name}.schema.json (run npm run verify:contracts -- --write).`,
      );
    }
  }

  if (!existsSync(MANIFEST_PATH)) {
    errors.push("Missing contracts/v1/manifest.sha256");
  } else {
    const manifestText = readFileSync(MANIFEST_PATH, "utf8");
    const lines = manifestText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"));

    const listed = new Set();
    for (const line of lines) {
      const match = /^([a-f0-9]{64})\s+(.+)$/.exec(line);
      if (!match) {
        errors.push(`Invalid manifest line: ${line}`);
        continue;
      }
      const [, expectedHash, relPath] = match;
      listed.add(relPath);
      const fullPath = resolve(CONTRACTS_DIR, relPath);
      if (!existsSync(fullPath)) {
        errors.push(`Missing contract artifact: ${relPath}`);
        continue;
      }
      const actualHash = sha256Lf(readFileSync(fullPath, "utf8"));
      if (actualHash !== expectedHash) {
        errors.push(
          `Hash mismatch for ${relPath}: expected ${expectedHash}, got ${actualHash}`,
        );
      }
    }

    for (const rel of collectManifestFiles()) {
      if (!listed.has(rel)) {
        errors.push(`Unlisted contract artifact not in manifest: ${rel}`);
      }
    }
  }

  if (errors.length > 0) {
    console.error("[verify-contracts] FAILED:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `[verify-contracts] OK — ${Object.keys(generated).length} JSON schema(s) and manifest verified.`,
  );
}

main();
