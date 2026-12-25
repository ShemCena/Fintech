import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  apiMoneySchema,
  crmToFintechEventSchema,
  fintechToCrmEventSchema,
} from "@contracts/v1";
import {
  buildOutboxEnqueueStatements,
  decodeCursor,
  encodeCursor,
  getCorrelationId,
} from "@/modules/core-runtime";
import { GET as healthGet } from "@/app/api/health/route";

function loadFixture(name: string): unknown {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), "contracts/v1/fixtures", name), "utf8"),
  );
}

describe("contracts/v1 golden fixtures", () => {
  it("accepts valid fintech KYC status event", () => {
    const res = fintechToCrmEventSchema.safeParse(
      loadFixture("valid-fintech-kyc.json"),
    );
    expect(res.success).toBe(true);
  });

  it("accepts valid fintech volume rollup event", () => {
    const res = fintechToCrmEventSchema.safeParse(
      loadFixture("valid-fintech-volume.json"),
    );
    expect(res.success).toBe(true);
  });

  it("accepts valid CRM deal.closed_won event", () => {
    const res = crmToFintechEventSchema.safeParse(
      loadFixture("valid-crm-deal-won.json"),
    );
    expect(res.success).toBe(true);
  });

  it("rejects float JSON number money values", () => {
    const res = fintechToCrmEventSchema.safeParse(
      loadFixture("invalid-float-money.json"),
    );
    expect(res.success).toBe(false);
  });

  it("rejects unknown PII keys (strict object)", () => {
    const res = fintechToCrmEventSchema.safeParse(
      loadFixture("invalid-unknown-pii-key.json"),
    );
    expect(res.success).toBe(false);
  });

  it("rejects events missing aggregate_version", () => {
    const res = crmToFintechEventSchema.safeParse(
      loadFixture("invalid-missing-agg-version.json"),
    );
    expect(res.success).toBe(false);
  });

  it("enforces ISO 4217 minor_unit_exponent and safe-int bounds", () => {
    expect(
      apiMoneySchema.safeParse({
        amount_minor: "9007199254740991",
        currency: "USD",
        minor_unit_exponent: 2,
      }).success,
    ).toBe(true);
    expect(
      apiMoneySchema.safeParse({
        amount_minor: "9007199254740992",
        currency: "USD",
        minor_unit_exponent: 2,
      }).success,
    ).toBe(false);
    expect(
      apiMoneySchema.safeParse({
        amount_minor: "1500",
        currency: "JPY",
        minor_unit_exponent: 2,
      }).success,
    ).toBe(false);
    expect(
      apiMoneySchema.safeParse({
        amount_minor: "1500",
        currency: "KWD",
        minor_unit_exponent: 3,
      }).success,
    ).toBe(true);
  });
});

describe("core-runtime primitives & /api/health", () => {
  it("builds cycle-free outbox enqueue batch statements without bigint params", () => {
    const stmts = buildOutboxEnqueueStatements({
      eventId: "evt_01JFX9Q8A2K3M4N5P6Q7R8S9T0",
      tenantId: "22222222-2222-4222-8222-222222222222",
      destination: "crm",
      eventType: "fintech.kyc.status_changed",
      aggregateType: "kyc_application",
      aggregateId: "33333333-3333-4333-8333-333333333333",
      aggregateVersion: 1,
      payloadJson: "{}",
      correlationId: "44444444-4444-4444-8444-444444444444",
      nowMs: 1_766_691_600_000,
    });
    expect(stmts).toHaveLength(2);
    for (const stmt of stmts) {
      for (const param of stmt.params) {
        expect(typeof param).not.toBe("bigint");
      }
    }
  });

  it("round-trips pagination cursor and correlation ID", () => {
    const encoded = encodeCursor({ ts: 1_766_691_600_000, id: "row-1" });
    expect(decodeCursor(encoded)).toEqual({ ts: 1_766_691_600_000, id: "row-1" });

    const req = new Request("http://localhost:3001/api/health", {
      headers: { "x-correlation-id": "44444444-4444-4444-8444-444444444444" },
    });
    expect(getCorrelationId(req)).toBe("44444444-4444-4444-8444-444444444444");
  });

  it("returns minimal { status: 'ok' } health payload", async () => {
    const res = healthGet();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["status"]);
    expect(body.status).toBe("ok");
  });
});
