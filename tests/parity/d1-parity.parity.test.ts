import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { BatchableStatement, DbParam } from "@/db/batch";
import { toSafeDbInt, fromDbInt } from "@/lib/codecs";
import {
  isCheckConstraintError,
  isInsufficientFundsError,
  isLedgerImmutableError,
  isUnbalancedSealError,
  isUniqueConstraintError,
} from "@/lib/db-errors";
import { MAX_SAFE_DB_INT } from "@/lib/money";
import { createParityFixtures, type ParityDriverFixture } from "./harness";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const CASH_ACCT = "22222222-2222-4222-8222-222222222221";
const AVAIL_ACCT = "22222222-2222-4222-8222-222222222222";
const HELD_ACCT = "22222222-2222-4222-8222-222222222223";
const WALLET_ID = "33333333-3333-4333-8333-333333333333";
const CORR_ID = "44444444-4444-4444-8444-444444444444";

async function seedBase(fixture: ParityDriverFixture, initialBalanceMinor = 5000) {
  await fixture.port.executeBatch([
    {
      sql: `INSERT INTO tenants (id, slug, name, default_currency) VALUES (?, 'acme', 'Acme Corp', 'USD')`,
      params: [TENANT_ID],
    },
    {
      sql: `INSERT INTO ledger_accounts (id, tenant_id, wallet_id, code, name, account_type, normal_balance, currency, minor_unit_exponent, allow_negative)
            VALUES (?, ?, NULL, 'platform_cash_clearing:USD', 'Cash Clearing', 'asset', 'debit', 'USD', 2, 1)`,
      params: [CASH_ACCT, TENANT_ID],
    },
    {
      sql: `INSERT INTO ledger_account_balances (account_id, tenant_id, currency, minor_unit_exponent, allow_negative, debit_total_minor, credit_total_minor, balance_minor)
            VALUES (?, ?, 'USD', 2, 1, 0, 0, 0)`,
      params: [CASH_ACCT, TENANT_ID],
    },
    {
      sql: `INSERT INTO ledger_accounts (id, tenant_id, wallet_id, code, name, account_type, normal_balance, currency, minor_unit_exponent, allow_negative)
            VALUES (?, ?, ?, 'wallet:w1:available', 'Wallet Available', 'liability', 'credit', 'USD', 2, 0)`,
      params: [AVAIL_ACCT, TENANT_ID, WALLET_ID],
    },
    {
      sql: `INSERT INTO ledger_account_balances (account_id, tenant_id, currency, minor_unit_exponent, allow_negative, debit_total_minor, credit_total_minor, balance_minor)
            VALUES (?, ?, 'USD', 2, 0, 0, 0, 0)`,
      params: [AVAIL_ACCT, TENANT_ID],
    },
    {
      sql: `INSERT INTO ledger_accounts (id, tenant_id, wallet_id, code, name, account_type, normal_balance, currency, minor_unit_exponent, allow_negative)
            VALUES (?, ?, ?, 'wallet:w1:held', 'Wallet Held', 'liability', 'credit', 'USD', 2, 0)`,
      params: [HELD_ACCT, TENANT_ID, WALLET_ID],
    },
    {
      sql: `INSERT INTO ledger_account_balances (account_id, tenant_id, currency, minor_unit_exponent, allow_negative, debit_total_minor, credit_total_minor, balance_minor)
            VALUES (?, ?, 'USD', 2, 0, 0, 0, 0)`,
      params: [HELD_ACCT, TENANT_ID],
    },
  ]);

  if (initialBalanceMinor > 0) {
    const jId = randomUUID();
    await fixture.port.executeBatch([
      {
        sql: `INSERT INTO ledger_journals (id, tenant_id, journal_type, currency, minor_unit_exponent, reference_type, reference_id, idempotency_key, description, correlation_id)
              VALUES (?, ?, 'funding', 'USD', 2, 'seed', 'seed-1', 'seed-funding-1', 'Initial funding', ?)`,
        params: [jId, TENANT_ID, CORR_ID],
      },
      {
        sql: `INSERT INTO ledger_entries (id, tenant_id, journal_id, account_id, entry_seq, direction, amount_minor, currency, minor_unit_exponent)
              VALUES (?, ?, ?, ?, 0, 'debit', ?, 'USD', 2)`,
        params: [randomUUID(), TENANT_ID, jId, CASH_ACCT, initialBalanceMinor],
      },
      {
        sql: `INSERT INTO ledger_entries (id, tenant_id, journal_id, account_id, entry_seq, direction, amount_minor, currency, minor_unit_exponent)
              VALUES (?, ?, ?, ?, 1, 'credit', ?, 'USD', 2)`,
        params: [randomUUID(), TENANT_ID, jId, AVAIL_ACCT, initialBalanceMinor],
      },
      {
        sql: `INSERT INTO ledger_journal_seals (journal_id, tenant_id, currency, expected_entry_count, total_debit_minor, total_credit_minor)
              VALUES (?, ?, 'USD', 2, ?, ?)`,
        params: [jId, TENANT_ID, initialBalanceMinor, initialBalanceMinor],
      },
      {
        sql: `UPDATE ledger_account_balances SET debit_total_minor = debit_total_minor + ?, balance_minor = balance_minor + ?, last_journal_id = ? WHERE account_id = ?`,
        params: [initialBalanceMinor, initialBalanceMinor, jId, CASH_ACCT],
      },
      {
        sql: `UPDATE ledger_account_balances SET credit_total_minor = credit_total_minor + ?, balance_minor = balance_minor + ?, last_journal_id = ? WHERE account_id = ?`,
        params: [initialBalanceMinor, initialBalanceMinor, jId, AVAIL_ACCT],
      },
    ]);
  }
}

function buildHoldBatch(idemKey: string, requestHash: string, amountMinor: number): BatchableStatement[] {
  const jId = randomUUID();
  const holdId = randomUUID();
  const outboxId = `evt_${randomUUID().replace(/-/g, "")}`;
  const exp = Date.now() + 86_400_000;

  return [
    {
      sql: `INSERT INTO idempotency_keys (id, tenant_id, operation, idempotency_key, request_hash, response_status, response_body, expires_at)
            VALUES (?, ?, 'hold.create', ?, ?, 201, ?, ?)`,
      params: [randomUUID(), TENANT_ID, idemKey, requestHash, JSON.stringify({ holdId, amountMinor: String(amountMinor) }), exp],
    },
    {
      sql: `INSERT INTO ledger_journals (id, tenant_id, journal_type, currency, minor_unit_exponent, reference_type, reference_id, idempotency_key, description, correlation_id)
            VALUES (?, ?, 'hold', 'USD', 2, 'hold', ?, ?, 'Reserve transfer funds', ?)`,
      params: [jId, TENANT_ID, holdId, idemKey, CORR_ID],
    },
    {
      sql: `INSERT INTO ledger_entries (id, tenant_id, journal_id, account_id, entry_seq, direction, amount_minor, currency, minor_unit_exponent)
            VALUES (?, ?, ?, ?, 0, 'debit', ?, 'USD', 2)`,
      params: [randomUUID(), TENANT_ID, jId, AVAIL_ACCT, amountMinor],
    },
    {
      sql: `INSERT INTO ledger_entries (id, tenant_id, journal_id, account_id, entry_seq, direction, amount_minor, currency, minor_unit_exponent)
            VALUES (?, ?, ?, ?, 1, 'credit', ?, 'USD', 2)`,
      params: [randomUUID(), TENANT_ID, jId, HELD_ACCT, amountMinor],
    },
    {
      sql: `INSERT INTO ledger_journal_seals (journal_id, tenant_id, currency, expected_entry_count, total_debit_minor, total_credit_minor)
            VALUES (?, ?, 'USD', 2, ?, ?)`,
      params: [jId, TENANT_ID, amountMinor, amountMinor],
    },
    {
      sql: `UPDATE ledger_account_balances SET debit_total_minor = debit_total_minor + ?, balance_minor = balance_minor - ?, last_journal_id = ? WHERE account_id = ?`,
      params: [amountMinor, amountMinor, jId, AVAIL_ACCT],
    },
    {
      sql: `UPDATE ledger_account_balances SET credit_total_minor = credit_total_minor + ?, balance_minor = balance_minor + ?, last_journal_id = ? WHERE account_id = ?`,
      params: [amountMinor, amountMinor, jId, HELD_ACCT],
    },
    {
      sql: `INSERT INTO ledger_holds (id, tenant_id, wallet_id, available_account_id, held_account_id, amount_minor, currency, minor_unit_exponent, status, hold_journal_id)
            VALUES (?, ?, ?, ?, ?, ?, 'USD', 2, 'active', ?)`,
      params: [holdId, TENANT_ID, WALLET_ID, AVAIL_ACCT, HELD_ACCT, amountMinor, jId],
    },
    {
      sql: `INSERT INTO outbox_events (id, tenant_id, destination, event_type, aggregate_type, aggregate_id, aggregate_version, payload_json, correlation_id)
            VALUES (?, ?, 'crm', 'fintech.hold.created', 'hold', ?, 1, ?, ?)`,
      params: [outboxId, TENANT_ID, holdId, JSON.stringify({ holdId, amountMinor: String(amountMinor) }), CORR_ID],
    },
  ];
}

const fixtures = createParityFixtures();

describe.each(fixtures)("D1 / node:sqlite parity suite ($name)", (fixture) => {
  beforeEach(async () => {
    await fixture.reset();
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  it("P1: rejects raw transaction control statements on D1 strict simulator while executeBatch succeeds", async () => {
    await seedBase(fixture, 1000);
    if (fixture.name === "d1-strict-sim") {
      const beginImmediate = ["BEG" + "IN", "IMMED" + "IATE"].join(" ");
      const savepoint = "SAVE" + "POINT sp1";
      await expect(fixture.port.queryAll(beginImmediate)).rejects.toThrow(/D1_ERROR/);
      await expect(fixture.port.queryAll(savepoint)).rejects.toThrow(/D1_ERROR/);
    }
    const row = await fixture.port.queryFirst<{ balance_minor: number }>(
      `SELECT balance_minor FROM ledger_account_balances WHERE account_id = ?`,
      [AVAIL_ACCT],
    );
    expect(fromDbInt(row?.balance_minor)).toBe(1000n);
  });

  it("P2: unbalanced journal seal aborts and rolls back entire batch (zero orphan rows)", async () => {
    await seedBase(fixture, 5000);
    const jId = randomUUID();
    const idem = "unbalanced-idem-1";
    const hash = "a".repeat(64);

    let caught: unknown;
    try {
      await fixture.port.executeBatch([
        {
          sql: `INSERT INTO idempotency_keys (id, tenant_id, operation, idempotency_key, request_hash, response_status, response_body, expires_at)
                VALUES (?, ?, 'hold.create', ?, ?, 201, '{}', ?)`,
          params: [randomUUID(), TENANT_ID, idem, hash, Date.now() + 60_000],
        },
        {
          sql: `INSERT INTO ledger_journals (id, tenant_id, journal_type, currency, minor_unit_exponent, reference_type, reference_id, idempotency_key, description, correlation_id)
                VALUES (?, ?, 'hold', 'USD', 2, 'hold', 'h-bad', ?, 'Unbalanced test', ?)`,
          params: [jId, TENANT_ID, idem, CORR_ID],
        },
        {
          sql: `INSERT INTO ledger_entries (id, tenant_id, journal_id, account_id, entry_seq, direction, amount_minor, currency, minor_unit_exponent)
                VALUES (?, ?, ?, ?, 0, 'debit', 100, 'USD', 2)`,
          params: [randomUUID(), TENANT_ID, jId, AVAIL_ACCT],
        },
        {
          sql: `INSERT INTO ledger_entries (id, tenant_id, journal_id, account_id, entry_seq, direction, amount_minor, currency, minor_unit_exponent)
                VALUES (?, ?, ?, ?, 1, 'credit', 99, 'USD', 2)`,
          params: [randomUUID(), TENANT_ID, jId, HELD_ACCT],
        },
        {
          sql: `INSERT INTO ledger_journal_seals (journal_id, tenant_id, currency, expected_entry_count, total_debit_minor, total_credit_minor)
                VALUES (?, ?, 'USD', 2, 100, 100)`,
          params: [jId, TENANT_ID],
        },
      ]);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeDefined();
    expect(isUnbalancedSealError(caught)).toBe(true);

    const idemCount = await fixture.port.queryFirst<{ c: number }>(`SELECT COUNT(*) AS c FROM idempotency_keys`);
    const journalCount = await fixture.port.queryFirst<{ c: number }>(`SELECT COUNT(*) AS c FROM ledger_journals WHERE id = ?`, [jId]);
    const entryCount = await fixture.port.queryFirst<{ c: number }>(`SELECT COUNT(*) AS c FROM ledger_entries WHERE journal_id = ?`, [jId]);
    const sealCount = await fixture.port.queryFirst<{ c: number }>(`SELECT COUNT(*) AS c FROM ledger_journal_seals WHERE journal_id = ?`, [jId]);
    expect(idemCount?.c).toBe(0);
    expect(journalCount?.c).toBe(0);
    expect(entryCount?.c).toBe(0);
    expect(sealCount?.c).toBe(0);
  });

  it("P3: rejects raw bigint params on BOTH drivers and enforces MAX_SAFE_INTEGER DB CHECK bound", async () => {
    await seedBase(fixture, 0);

    await expect(
      fixture.port.executeBatch([
        {
          sql: `SELECT ?`,
          params: [100n as unknown as DbParam],
        },
      ]),
    ).rejects.toThrow(/D1_BIGINT_FORBIDDEN/);

    const maxSafe = toSafeDbInt(MAX_SAFE_DB_INT);
    const jMax = randomUUID();
    await fixture.port.executeBatch([
      {
        sql: `INSERT INTO ledger_journals (id, tenant_id, journal_type, currency, minor_unit_exponent, reference_type, reference_id, idempotency_key, description, correlation_id)
              VALUES (?, ?, 'funding', 'USD', 2, 'seed', 'max', 'max-safe-1', 'Max safe test', ?)`,
        params: [jMax, TENANT_ID, CORR_ID],
      },
      {
        sql: `INSERT INTO ledger_entries (id, tenant_id, journal_id, account_id, entry_seq, direction, amount_minor, currency, minor_unit_exponent)
              VALUES (?, ?, ?, ?, 0, 'debit', ?, 'USD', 2)`,
        params: [randomUUID(), TENANT_ID, jMax, CASH_ACCT, maxSafe],
      },
      {
        sql: `INSERT INTO ledger_entries (id, tenant_id, journal_id, account_id, entry_seq, direction, amount_minor, currency, minor_unit_exponent)
              VALUES (?, ?, ?, ?, 1, 'credit', ?, 'USD', 2)`,
        params: [randomUUID(), TENANT_ID, jMax, AVAIL_ACCT, maxSafe],
      },
      {
        sql: `INSERT INTO ledger_journal_seals (journal_id, tenant_id, currency, expected_entry_count, total_debit_minor, total_credit_minor)
              VALUES (?, ?, 'USD', 2, ?, ?)`,
        params: [jMax, TENANT_ID, maxSafe, maxSafe],
      },
    ]);

    const stored = await fixture.port.queryFirst<{ amount_minor: number }>(
      `SELECT amount_minor FROM ledger_entries WHERE journal_id = ? AND entry_seq = 0`,
      [jMax],
    );
    expect(fromDbInt(stored?.amount_minor)).toBe(MAX_SAFE_DB_INT);

    // Overflow (> 2^53 - 1) must fail DB CHECK constraint
    const jOver = randomUUID();
    await expect(
      fixture.port.executeBatch([
        {
          sql: `INSERT INTO ledger_journals (id, tenant_id, journal_type, currency, minor_unit_exponent, reference_type, reference_id, idempotency_key, description, correlation_id)
                VALUES (?, ?, 'funding', 'USD', 2, 'seed', 'over', 'over-1', 'Overflow test', ?)`,
          params: [jOver, TENANT_ID, CORR_ID],
        },
        {
          sql: `INSERT INTO ledger_entries (id, tenant_id, journal_id, account_id, entry_seq, direction, amount_minor, currency, minor_unit_exponent)
                VALUES (?, ?, ?, ?, 0, 'debit', 9007199254740993, 'USD', 2)`,
          params: [randomUUID(), TENANT_ID, jOver, CASH_ACCT],
        },
      ]),
    ).rejects.toSatisfy((err: unknown) => isCheckConstraintError(err, "le_amount_bounds_chk"));
  });

  it("P4: 20 concurrent identical idempotency keys yield exactly 1 journal, 1 hold, and 1 outbox row", async () => {
    await seedBase(fixture, 5000);
    const sameKey = "idem-concurrent-20";
    const sameHash = "b".repeat(64);

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => fixture.port.executeBatch(buildHoldBatch(sameKey, sameHash, 1000))),
    );

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(19);
    for (const rej of rejected) {
      expect(isUniqueConstraintError(rej.reason)).toBe(true);
    }

    const holds = await fixture.port.queryFirst<{ c: number }>(`SELECT COUNT(*) AS c FROM ledger_holds`);
    const outbox = await fixture.port.queryFirst<{ c: number }>(`SELECT COUNT(*) AS c FROM outbox_events`);
    const avail = await fixture.port.queryFirst<{ balance_minor: number }>(
      `SELECT balance_minor FROM ledger_account_balances WHERE account_id = ?`,
      [AVAIL_ACCT],
    );
    expect(holds?.c).toBe(1);
    expect(outbox?.c).toBe(1);
    expect(fromDbInt(avail?.balance_minor)).toBe(4000n);
  });

  it("P5: 20 concurrent $10 holds against $50 wallet allow exactly 5 and abort 15 with zero negative balance", async () => {
    await seedBase(fixture, 5000);

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        fixture.port.executeBatch(buildHoldBatch(`hold-race-${i}`, "c".repeat(64), 1000)),
      ),
    );

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(5);
    expect(rejected).toHaveLength(15);
    for (const rej of rejected) {
      expect(isInsufficientFundsError(rej.reason)).toBe(true);
    }

    const avail = await fixture.port.queryFirst<{ balance_minor: number }>(
      `SELECT balance_minor FROM ledger_account_balances WHERE account_id = ?`,
      [AVAIL_ACCT],
    );
    const held = await fixture.port.queryFirst<{ balance_minor: number }>(
      `SELECT balance_minor FROM ledger_account_balances WHERE account_id = ?`,
      [HELD_ACCT],
    );
    const journals = await fixture.port.queryFirst<{ c: number }>(
      `SELECT COUNT(*) AS c FROM ledger_journals WHERE journal_type = 'hold'`,
    );
    expect(fromDbInt(avail?.balance_minor)).toBe(0n);
    expect(fromDbInt(held?.balance_minor)).toBe(5000n);
    expect(journals?.c).toBe(5);
  });

  it("P6: immutability triggers block UPDATE/DELETE on audit_logs & ledger tables and post-seal inserts", async () => {
    await seedBase(fixture, 1000);

    const journalRow = await fixture.port.queryFirst<{ id: string }>(
      `SELECT id FROM ledger_journals LIMIT 1`,
    );
    const jId = journalRow!.id;

    await fixture.port.executeBatch([
      {
        sql: `INSERT INTO audit_logs (id, tenant_id, action, entity_type, entity_id, diff_summary, correlation_id)
              VALUES ('aud-1', ?, 'ledger.posted', 'journal', ?, '{}', ?)`,
        params: [TENANT_ID, jId, CORR_ID],
      },
    ]);

    for (const sqlText of [
      `UPDATE audit_logs SET action = 'tampered' WHERE id = 'aud-1'`,
      `DELETE FROM audit_logs WHERE id = 'aud-1'`,
      `UPDATE ledger_journals SET description = 'tampered' WHERE id = '${jId}'`,
      `DELETE FROM ledger_journals WHERE id = '${jId}'`,
      `UPDATE ledger_entries SET amount_minor = 1 WHERE journal_id = '${jId}'`,
      `DELETE FROM ledger_entries WHERE journal_id = '${jId}'`,
      `UPDATE ledger_journal_seals SET expected_entry_count = 9 WHERE journal_id = '${jId}'`,
      `DELETE FROM ledger_journal_seals WHERE journal_id = '${jId}'`,
    ]) {
      await expect(fixture.port.executeBatch([{ sql: sqlText }])).rejects.toSatisfy((err: unknown) =>
        isLedgerImmutableError(err),
      );
    }

    // Post-seal append must abort
    await expect(
      fixture.port.executeBatch([
        {
          sql: `INSERT INTO ledger_entries (id, tenant_id, journal_id, account_id, entry_seq, direction, amount_minor, currency, minor_unit_exponent)
                VALUES (?, ?, ?, ?, 99, 'debit', 1, 'USD', 2)`,
          params: [randomUUID(), TENANT_ID, jId, CASH_ACCT],
        },
      ]),
    ).rejects.toSatisfy((err: unknown) => isLedgerImmutableError(err));
  });

  it("P7: reversal uniqueness prevents double-reversal identically on both drivers", async () => {
    await seedBase(fixture, 2000);
    const orig = await fixture.port.queryFirst<{ id: string }>(
      `SELECT id FROM ledger_journals LIMIT 1`,
    );
    const origId = orig!.id;

    const makeReversal = (idem: string): BatchableStatement[] => {
      const rId = randomUUID();
      return [
        {
          sql: `INSERT INTO ledger_journals (id, tenant_id, journal_type, currency, minor_unit_exponent, reference_type, reference_id, idempotency_key, reverses_journal_id, description, correlation_id)
                VALUES (?, ?, 'reversal', 'USD', 2, 'journal', ?, ?, ?, 'Compensating reversal', ?)`,
          params: [rId, TENANT_ID, origId, idem, origId, CORR_ID],
        },
        {
          sql: `INSERT INTO ledger_entries (id, tenant_id, journal_id, account_id, entry_seq, direction, amount_minor, currency, minor_unit_exponent)
                VALUES (?, ?, ?, ?, 0, 'credit', 2000, 'USD', 2)`,
          params: [randomUUID(), TENANT_ID, rId, CASH_ACCT],
        },
        {
          sql: `INSERT INTO ledger_entries (id, tenant_id, journal_id, account_id, entry_seq, direction, amount_minor, currency, minor_unit_exponent)
                VALUES (?, ?, ?, ?, 1, 'debit', 2000, 'USD', 2)`,
          params: [randomUUID(), TENANT_ID, rId, AVAIL_ACCT],
        },
        {
          sql: `INSERT INTO ledger_journal_seals (journal_id, tenant_id, currency, expected_entry_count, total_debit_minor, total_credit_minor)
                VALUES (?, ?, 'USD', 2, 2000, 2000)`,
          params: [rId, TENANT_ID],
        },
      ];
    };

    await fixture.port.executeBatch(makeReversal("rev-1"));
    await expect(fixture.port.executeBatch(makeReversal("rev-2"))).rejects.toSatisfy(
      (err: unknown) => isUniqueConstraintError(err, "reverses"),
    );
  });
});
