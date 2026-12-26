import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

describe("Fintech UI/UX P0/P1 regressions", () => {
  it("P0-11: TableRowsSkeleton returns fragment of rows, never a nested tbody", () => {
    const src = read("src/components/ui/skeleton.tsx");
    expect(src).not.toContain("<tbody");
    expect(src).toContain("<>");
  });

  it("P0-12: Dialog and Sheet memoize context value and Sheet traps Tab focus", () => {
    const dialog = read("src/components/ui/dialog.tsx");
    const sheet = read("src/components/ui/sheet.tsx");
    expect(dialog).toContain("useMemo");
    expect(sheet).toContain("useMemo");
    expect(sheet).toContain('event.key === "Tab"');
    expect(dialog).not.toContain("backdrop-blur");
    expect(sheet).not.toContain("backdrop-blur");
  });

  it("P0-10: Transfers supports JPY=0 / KWD=3 exponents and resets wallets on currency change", () => {
    const transfers = read("src/app/(app)/transfers/page.tsx");
    expect(transfers).toContain("JPY: 0");
    expect(transfers).toContain("KWD: 3");
    expect(transfers).toContain("getCurrencyExponent");
    expect(transfers).toContain('setDestWalletId("")');
  });

  it("P0-5 & P0-6: Transfers events fallback and Settings accountId safe access", () => {
    const transfers = read("src/app/(app)/transfers/page.tsx");
    const settings = read("src/app/(app)/settings/page.tsx");
    expect(transfers).toContain("ev.toStatus ?? ev.to_status");
    expect(settings).toContain("res.data.accountId ?? res.data.account?.id");
  });

  it("P1 A11y/Mobile: toast tracks exit timers, guards durationMs > 0, fits 375px viewport", () => {
    const toast = read("src/components/ui/toast.tsx");
    expect(toast).toContain("exitTimersRef");
    expect(toast).toContain("item.durationMs > 0");
    expect(toast).toContain("w-[calc(100vw-2rem)]");
  });

  it("P1 Parity: DropdownMenu supports Arrow/Home/End keys and AppShell has skip link", () => {
    const menu = read("src/components/ui/dropdown-menu.tsx");
    const shell = read("src/components/shell/app-shell.tsx");
    expect(menu).toContain('event.key === "ArrowDown"');
    expect(menu).toContain('event.key === "ArrowUp"');
    expect(menu).toContain('event.key === "Home"');
    expect(menu).toContain('event.key === "End"');
    expect(shell).toContain("Skip to content");
  });
});
