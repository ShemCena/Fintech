import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function collectTsxFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsxFiles(full));
    } else if (/\.(tsx|jsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function extractCssVar(css: string, blockSelector: string, varName: string): string | null {
  const blockIdx = css.indexOf(blockSelector);
  if (blockIdx === -1) return null;
  const openBrace = css.indexOf("{", blockIdx);
  if (openBrace === -1) return null;
  const closeBrace = css.indexOf("}", openBrace);
  if (closeBrace === -1) return null;
  const body = css.slice(openBrace + 1, closeBrace);
  const match = body.match(new RegExp(`${varName}\\s*:\\s*([^;]+);`));
  return match?.[1]?.trim() ?? null;
}

const SHARED_TOKENS = [
  "--bg-canvas",
  "--bg-surface",
  "--bg-muted",
  "--border-subtle",
  "--border-strong",
  "--text-primary",
  "--text-secondary",
  "--accent-primary",
  "--danger-text",
  "--success-text",
  "--warning-text",
  "--ease-expo-out",
  "--dur-press",
];

describe("CRM <-> Fintech UI parity & safety smoke", () => {
  it("shares identical core CSS tokens, Inter font variable, and tabular-nums", () => {
    const fintechCss = readFileSync("src/app/globals.css", "utf8");
    const fintechLayout = readFileSync("src/app/layout.tsx", "utf8");

    expect(fintechCss).toContain("--font-sans: var(--font-inter)");
    expect(fintechCss).toContain(".tabular-nums");
    expect(fintechLayout).toContain("inter.variable");
    expect(fintechCss).toMatch(/@layer\s+base\s*\{\s*\*\s*\{\s*border-color:/);

    const crmCssPath = path.resolve(process.cwd(), "../AutoApply/src/app/globals.css");
    if (existsSync(crmCssPath)) {
      const crmCss = readFileSync(crmCssPath, "utf8");
      expect(crmCss).toContain("--font-sans: var(--font-inter)");
      expect(crmCss).toMatch(/@layer\s+base\s*\{\s*\*\s*\{\s*border-color:/);

      for (const token of SHARED_TOKENS) {
        const ftLight = extractCssVar(fintechCss, ":root", token);
        const crmLight = extractCssVar(crmCss, ":root", token);
        expect(ftLight, `Fintech :root ${token}`).toBeTruthy();
        expect(ftLight, `:root ${token} parity`).toBe(crmLight);

        const ftDark = extractCssVar(fintechCss, ".dark", token);
        const crmDark = extractCssVar(crmCss, ".dark", token);
        expect(ftDark, `Fintech .dark ${token}`).toBeTruthy();
        expect(ftDark, `.dark ${token} parity`).toBe(crmDark);
      }
    }
  });

  it("has zero transition-all and zero raw <script> tags across Fintech src/components and src/app", () => {
    const files = [
      ...collectTsxFiles("src/components"),
      ...collectTsxFiles("src/app"),
    ];
    expect(files.length).toBeGreaterThan(0);

    const transitionAllHits: string[] = [];
    const rawScriptHits: string[] = [];

    for (const file of files) {
      const stripped = stripComments(readFileSync(file, "utf8"));
      if (/\btransition-all\b/.test(stripped)) {
        transitionAllHits.push(file);
      }
      if (/<script\b/i.test(stripped) || /beforeInteractive/.test(stripped)) {
        rawScriptHits.push(file);
      }
    }

    expect(transitionAllHits, "Files containing transition-all").toEqual([]);
    expect(rawScriptHits, "Files containing raw <script> or beforeInteractive").toEqual([]);
  });

  it("includes CRM modal, sheet, popover, banner, and row animation parity", () => {
    const fintechCss = readFileSync("src/app/globals.css", "utf8");
    const dialogSrc = readFileSync("src/components/ui/dialog.tsx", "utf8");
    const sheetSrc = readFileSync("src/components/ui/sheet.tsx", "utf8");
    const dropdownSrc = readFileSync("src/components/ui/dropdown-menu.tsx", "utf8");

    const requiredKeyframes = [
      "aa-overlay-in",
      "aa-overlay-out",
      "aa-dialog-in",
      "aa-dialog-out",
      "aa-sheet-right-in",
      "aa-sheet-right-out",
      "aa-sheet-left-in",
      "aa-sheet-left-out",
      "aa-popover-in",
      "aa-popover-out",
      "aa-banner-enter",
      "aa-row-enter",
    ];
    for (const kf of requiredKeyframes) {
      expect(fintechCss, `Missing keyframe ${kf}`).toContain(`@keyframes ${kf}`);
    }

    expect(dialogSrc).toContain("data-state={dataState}");
    expect(dialogSrc).toContain("-translate-x-1/2 -translate-y-1/2");
    expect(sheetSrc).toContain("data-state={dataState}");
    expect(dropdownSrc).toContain("data-state={dataState}");
    expect(dropdownSrc).toContain("data-side={side}");
  });
});
