import test from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "../src/ledger/ledger.ts";

async function fundedWallet(ledger: Ledger, userId: string, amountKobo: number) {
  await ledger.post({
    idempotency_key: `fund:${userId}:${amountKobo}:${Math.random()}`,
    reference_type: "test", reference_id: userId,
    lines: [
      { account_id: ledger.system("gateway_clearing").id, direction: "debit", amount_minor: amountKobo },
      { account_id: ledger.userWallet(userId).id, direction: "credit", amount_minor: amountKobo },
    ],
  });
}
function spend(ledger: Ledger, userId: string, amountKobo: number, key: string) {
  return ledger.post({
    idempotency_key: key, reference_type: "test", reference_id: userId,
    lines: [
      { account_id: ledger.userWallet(userId).id, direction: "debit", amount_minor: amountKobo },
      { account_id: ledger.system("platform_revenue").id, direction: "credit", amount_minor: amountKobo },
    ],
  });
}

test("ledger: balanced double-entry, derived balances, trial balance", async () => {
  const ledger = new Ledger();
  await fundedWallet(ledger, "u1", 500_00);
  assert.equal(ledger.balance(ledger.userWallet("u1").id), 500_00);
  await spend(ledger, "u1", 200_00, "spend-1");
  assert.equal(ledger.balance(ledger.userWallet("u1").id), 300_00);
  assert.equal(ledger.balance(ledger.system("platform_revenue").id), 200_00);
  const trial = ledger.trialBalance();
  assert.equal(trial.NGN.balanced, true);
  assert.equal(trial.NGN.debits, trial.NGN.credits);
  // Coins are a separate currency/unit.
  await ledger.post({
    idempotency_key: "coins-1", reference_type: "test", reference_id: "u1",
    lines: [
      { account_id: ledger.ensureAccount("platform:coins_expense", "cashback_expense", null, "COINS").id, direction: "debit", amount_minor: 50 },
      { account_id: ledger.userCoins("u1").id, direction: "credit", amount_minor: 50 },
    ],
  });
  assert.equal(ledger.balance(ledger.userCoins("u1").id), 50);
  assert.equal(ledger.trialBalance().COINS.balanced, true);
});

test("ledger: unbalanced / non-integer / mixed-currency / single-line rejected", async () => {
  const ledger = new Ledger();
  const wallet = ledger.userWallet("u1").id;
  const revenue = ledger.system("platform_revenue").id;
  await assert.rejects(ledger.post({
    idempotency_key: "bad-1", reference_type: "t", reference_id: "x",
    lines: [
      { account_id: wallet, direction: "debit", amount_minor: 100 },
      { account_id: revenue, direction: "credit", amount_minor: 99 },
    ],
  }), (e: any) => e.code === "LEDGER_UNBALANCED");
  await assert.rejects(spend(ledger, "u1", 10.5, "bad-2"));
  await assert.rejects(ledger.post({
    idempotency_key: "bad-3", reference_type: "t", reference_id: "x",
    lines: [{ account_id: wallet, direction: "debit", amount_minor: 100 }],
  }));
  await assert.rejects(ledger.post({
    idempotency_key: "bad-4", reference_type: "t", reference_id: "x",
    lines: [
      { account_id: ledger.userCoins("u1").id, direction: "debit", amount_minor: 100 },
      { account_id: revenue, direction: "credit", amount_minor: 100 },
    ],
  }));
  assert.equal(ledger.transactions.length, 0);
});

test("ledger: append-only, idempotent replay, conflict, reversal", async () => {
  const ledger = new Ledger();
  await fundedWallet(ledger, "u1", 500_00);
  const tx = await spend(ledger, "u1", 100_00, "spend-x");
  const replay = await spend(ledger, "u1", 100_00, "spend-x");
  assert.equal(replay.id, tx.id);
  assert.equal(ledger.transactions.length, 2);
  await assert.rejects(spend(ledger, "u1", 101_00, "spend-x"), (e: any) => e.code === "IDEMPOTENCY_CONFLICT");
  assert.throws(() => { (tx as any).memo = "tamper"; }, TypeError);
  assert.throws(() => { (tx.lines[0] as any).amount_minor = 1; }, TypeError);
  const reversal = await ledger.reverse(tx.id, "spend-x:reversal");
  assert.equal(ledger.balance(ledger.userWallet("u1").id), 500_00);
  assert.equal(ledger.isReversed(tx.id), true);
  assert.equal(reversal.reverses_transaction_id, tx.id);
  await assert.rejects(ledger.reverse(tx.id, "another-reversal"), (e: any) => e.code === "LEDGER_ALREADY_REVERSED");
  assert.equal(ledger.trialBalance().NGN.balanced, true);
});

test("ledger: concurrent spends cannot overspend (serialized)", async () => {
  const ledger = new Ledger();
  await fundedWallet(ledger, "u1", 1000_00);
  const results = await Promise.allSettled(
    Array.from({ length: 20 }, (_, i) => spend(ledger, "u1", 100_00, `race-${i}`)),
  );
  const ok = results.filter((r) => r.status === "fulfilled").length;
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(ok, 10);
  assert.equal(rejected.length, 10);
  assert.ok(rejected.every((r: any) => r.reason.code === "INSUFFICIENT_FUNDS"));
  assert.equal(ledger.balance(ledger.userWallet("u1").id), 0);
});

test("ledger property: random transfers conserve total, never negative, always balanced", async () => {
  const ledger = new Ledger();
  const users = ["a", "b", "c", "d"];
  for (const u of users) await fundedWallet(ledger, u, 10_000_00);
  // Deterministic PRNG so the property run is reproducible.
  let seed = 42;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let posted = 0;
  for (let i = 0; i < 300; i++) {
    const from = users[Math.floor(rand() * users.length)];
    const to = users[Math.floor(rand() * users.length)];
    const amount = 1 + Math.floor(rand() * 500_00);
    if (from === to) continue;
    try {
      await ledger.post({
        idempotency_key: `prop-${i}`, reference_type: "test", reference_id: `${from}->${to}`,
        lines: [
          { account_id: ledger.userWallet(from).id, direction: "debit", amount_minor: amount },
          { account_id: ledger.userWallet(to).id, direction: "credit", amount_minor: amount },
        ],
      });
      posted += 1;
    } catch (e: any) {
      assert.equal(e.code, "INSUFFICIENT_FUNDS");
    }
    for (const u of users) assert.ok(ledger.balance(ledger.userWallet(u).id) >= 0);
    assert.equal(ledger.trialBalance().NGN.balanced, true);
  }
  assert.ok(posted > 100);
  const total = users.reduce((sum, u) => sum + ledger.balance(ledger.userWallet(u).id), 0);
  assert.equal(total, 40_000_00);
});
