import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const scriptRules = [
  {
    selector: 'JSXOpeningElement[name.name="script"]',
    message:
      "Raw <script> tags in React 19 / Next.js 16 components cause client render errors. Use useEffect, an SSR cookie class, or <Script strategy=\"afterInteractive\" />.",
  },
  {
    selector:
      'JSXOpeningElement[name.name="Script"]:has(JSXAttribute[name.name="strategy"][value.value="beforeInteractive"])',
    message:
      "Next.js 16 App Router <Script strategy=\"beforeInteractive\" /> emits a literal <script> tag during React 19 client render. Use useEffect, an SSR cookie class, or strategy=\"afterInteractive\".",
  },
];

const envRules = [
  {
    selector:
      "MemberExpression[object.type='MemberExpression'][object.object.name='process'][object.property.name='env'][computed=false][property.name!='NODE_ENV']",
    message:
      "Direct process.env reads are forbidden outside src/lib/env.ts. Use getEnv() / safeParseEnv() instead.",
  },
  {
    selector:
      "MemberExpression[object.type='MemberExpression'][object.object.name='process'][object.property.name='env'][computed=true][property.value!='NODE_ENV']",
    message:
      "Direct process.env[...] reads are forbidden outside src/lib/env.ts. Use getEnv() / safeParseEnv() instead.",
  },
  {
    selector:
      "VariableDeclarator[init.type='MemberExpression'][init.object.name='process'][init.property.name='env']",
    message:
      "Destructuring process.env is forbidden outside src/lib/env.ts. Use getEnv() / safeParseEnv() instead.",
  },
];

const d1TransactionRules = [
  {
    selector: "CallExpression[callee.property.name='transaction']",
    message:
      "db.transaction() is banned (FD-002): drizzle-orm/d1 emits raw BEGIN/COMMIT which Cloudflare D1 rejects. Use DbBatchPort.executeBatch() / db.batch().",
  },
  {
    selector:
      "Literal[value=/\\b(BEGIN\\s+IMMEDIATE|SAVEPOINT|RELEASE\\s+SAVEPOINT)\\b/i]",
    message:
      "Raw SQL BEGIN IMMEDIATE / SAVEPOINT is banned outside src/db/adapters/node-sqlite.ts (FD-002).",
  },
  {
    selector:
      "TemplateElement[value.raw=/\\b(BEGIN\\s+IMMEDIATE|SAVEPOINT|RELEASE\\s+SAVEPOINT)\\b/i]",
    message:
      "Raw SQL BEGIN IMMEDIATE / SAVEPOINT is banned outside src/db/adapters/node-sqlite.ts (FD-002).",
  },
];

const floatMoneyRules = [
  {
    selector: "CallExpression[callee.name='parseFloat']",
    message:
      "parseFloat() is banned in financial modules (FD-002). Use bigint Money VO and parseMinorUnits().",
  },
  {
    selector: "CallExpression[callee.property.name='parseFloat']",
    message:
      "Number.parseFloat() is banned in financial modules (FD-002). Use bigint Money VO and parseMinorUnits().",
  },
  {
    selector: "CallExpression[callee.property.name='toFixed']",
    message:
      ".toFixed() is banned in financial modules (FD-002). Format integer minor units with formatMoney().",
  },
];

// Strict 12-module one-way DAG from SPEC-F0-topology-and-contracts.md §2
const MODULE_DAG = {
  "core-runtime": [],
  "auth-rbac": ["core-runtime"],
  idempotency: ["core-runtime"],
  "audit-compliance": ["core-runtime", "auth-rbac"],
  "accounts-wallets": [
    "core-runtime",
    "auth-rbac",
    "audit-compliance",
    "idempotency",
  ],
  "double-entry-ledger": [
    "core-runtime",
    "auth-rbac",
    "audit-compliance",
    "idempotency",
    "accounts-wallets",
  ],
  "kyc-kyb-onboarding": [
    "core-runtime",
    "auth-rbac",
    "audit-compliance",
    "idempotency",
    "accounts-wallets",
  ],
  "risk-and-approvals": [
    "core-runtime",
    "auth-rbac",
    "audit-compliance",
    "idempotency",
    "accounts-wallets",
  ],
  "transfers-payouts": [
    "core-runtime",
    "auth-rbac",
    "audit-compliance",
    "idempotency",
    "accounts-wallets",
    "double-entry-ledger",
    "kyc-kyb-onboarding",
    "risk-and-approvals",
  ],
  "reconciliation-audit": [
    "core-runtime",
    "auth-rbac",
    "audit-compliance",
    "accounts-wallets",
    "double-entry-ledger",
    "transfers-payouts",
  ],
  "webhooks-events": [
    "core-runtime",
    "auth-rbac",
    "audit-compliance",
    "idempotency",
  ],
  "crm-sync-bridge": [
    "core-runtime",
    "audit-compliance",
    "idempotency",
    "accounts-wallets",
    "kyc-kyb-onboarding",
    "double-entry-ledger",
    "transfers-payouts",
    "webhooks-events",
  ],
};

const ALL_MODULES = Object.keys(MODULE_DAG);
const FINANCIAL_MODULES = [
  "double-entry-ledger",
  "accounts-wallets",
  "transfers-payouts",
  "reconciliation-audit",
];

// Deep cross-module imports are banned everywhere; only @/modules/<id> barrel imports are allowed.
const barrelOnlyPattern = {
  group: ["@/modules/*/*", "../../*"],
  message:
    "Import modules solely through their public barrel (@/modules/<id> -> src/modules/<id>/index.ts).",
};

const dagConfigs = ALL_MODULES.map((mod) => {
  const allowed = new Set([mod, ...MODULE_DAG[mod]]);
  const forbidden = ALL_MODULES.filter((other) => !allowed.has(other));
  const patterns = [
    {
      group: ["@/modules/*/*"],
      message:
        "Deep module imports are forbidden; import via @/modules/<id> (index.ts).",
    },
    ...(forbidden.length > 0
      ? [
          {
            group: forbidden.flatMap((other) => [
              `@/modules/${other}`,
              `@/modules/${other}/*`,
              `../${other}`,
              `../${other}/*`,
            ]),
            message: `Module '${mod}' may not import forbidden DAG peer(s). Allowed: [${[...allowed].join(", ")}].`,
          },
        ]
      : []),
  ];
  return {
    files: [`src/modules/${mod}/**/*.{ts,tsx}`],
    rules: {
      "no-restricted-imports": ["error", { patterns }],
    },
  };
});

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Global barrel-only enforcement outside module internals (modules get stricter DAG rules below)
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/modules/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [barrelOnlyPattern] }],
    },
  },
  // Compose no-restricted-syntax explicitly per file group so later blocks never clobber earlier rules.
  {
    files: ["src/**/*.ts"],
    ignores: [
      "src/lib/env.ts",
      "src/db/adapters/node-sqlite.ts",
      `src/modules/{${FINANCIAL_MODULES.join(",")}}/**/*.ts`,
    ],
    rules: {
      "no-restricted-syntax": ["error", ...envRules, ...d1TransactionRules],
    },
  },
  {
    files: ["src/lib/env.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...d1TransactionRules],
    },
  },
  {
    files: ["src/db/adapters/node-sqlite.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...envRules],
    },
  },
  {
    files: [`src/modules/{${FINANCIAL_MODULES.join(",")}}/**/*.ts`],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...envRules,
        ...d1TransactionRules,
        ...floatMoneyRules,
      ],
    },
  },
  {
    files: ["src/**/*.{tsx,jsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...scriptRules,
        ...envRules,
        ...d1TransactionRules,
      ],
    },
  },
  {
    files: [`src/modules/{${FINANCIAL_MODULES.join(",")}}/**/*.{tsx,jsx}`],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...scriptRules,
        ...envRules,
        ...d1TransactionRules,
        ...floatMoneyRules,
      ],
    },
  },
  ...dagConfigs,
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "coverage/**",
    "playwright-report/**",
    "test-results/**",
  ]),
]);

export default eslintConfig;
