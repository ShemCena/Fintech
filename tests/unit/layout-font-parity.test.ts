import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("CRM-unified layout font & executive login parity", () => {
  it("attaches inter.variable & jetbrainsMono.variable onto <html> (Tailwind v4 @theme inline)", () => {
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    expect(layout).toContain("inter.variable");
    expect(layout).toContain("jetbrainsMono.variable");
    expect(layout).toMatch(/<html[\s\S]*className=\{htmlClassName\}/);
    expect(layout).toMatch(/const htmlClassName\s*=\s*\[[\s\S]*inter\.variable/);
    expect(layout).not.toMatch(/<body[^>]*inter\.variable/);
  });

  it("uses the executive split-panel login without a theme toggle", () => {
    const login = readFileSync("src/app/(auth)/login/page.tsx", "utf8");
    expect(login).toContain("lg:grid-cols-[1.08fr_0.92fr]");
    expect(login).toContain("Treasury Standards");
    expect(login).not.toMatch(/useTheme|toggleTheme|setTheme/i);
  });
});
