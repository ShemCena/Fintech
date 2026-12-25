import { describe, expect, it } from "vitest";
import { badgeVariantForStatus } from "@/components/ui/badge";

describe("badgeVariantForStatus null-safety & status mapping", () => {
  it("handles undefined, null, and empty strings safely without throwing", () => {
    expect(badgeVariantForStatus(undefined)).toBe("neutral");
    expect(badgeVariantForStatus(null)).toBe("neutral");
    expect(badgeVariantForStatus("")).toBe("neutral");
    expect(badgeVariantForStatus("   ")).toBe("neutral");
  });

  it("maps known Fintech and CRM sync statuses accurately", () => {
    expect(badgeVariantForStatus("settled")).toBe("success");
    expect(badgeVariantForStatus("synced")).toBe("success");
    expect(badgeVariantForStatus("pending_approval")).toBe("warning");
    expect(badgeVariantForStatus("delayed")).toBe("warning");
    expect(badgeVariantForStatus("failed")).toBe("danger");
    expect(badgeVariantForStatus("dlq")).toBe("danger");
    expect(badgeVariantForStatus("processing")).toBe("accent");
    expect(badgeVariantForStatus("disconnected")).toBe("neutral");
  });
});
