import test from "node:test";
import assert from "node:assert/strict";
import { buildStack, topUpWallet } from "./helpers.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { BeneficiaryService } from "../src/beneficiaries/beneficiaries.ts";
import { SupportService } from "../src/support/support.ts";
import { NotificationOutbox } from "../src/notifications/notifications.ts";
import { RateLimiter, SECURITY_HEADERS } from "../src/security/security.ts";
import {
  PostgresRepositories, DbNotWiredError, listMigrations, planMigrations, applyMigrations,
} from "../src/db/repositories.ts";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

test("airtime catalogue: denominations all networks, Glo no cashback, orders reuse", async () => {
  const c = new Catalogue();
  const airtime = c.listPlans(undefined, "airtime") as any[];
  assert.equal(airtime.length, 28); // 7 quick amounts x 4 networks (+ custom typed amount)
  assert.equal(new Set(airtime.map((p) => p.network)).size, 4);
  const glo = c.quote({ plan_id: "glo-airtime-500", recipient_phone: "08051234567", payment_method: "wallet" }) as any;
  assert.equal(glo.kind, "airtime");
  assert.equal(glo.cashback_kobo, 0);
  const mtn = c.quote({ plan_id: "mtn-airtime-500", recipient_phone: "08031234567", payment_method: "wallet" }) as any;
  assert.equal(mtn.cashback_kobo, 500); // 1% wallet of ₦500
  const s = buildStack();
  await topUpWallet(s, "u1", 100_000);
  const { order } = await s.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-airtime-500", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "airtime-order-01",
  });
  assert.equal(order.status, "delivered");
  assert.equal(order.plan_kind, "airtime");
});

test("beneficiaries: save, ported override remembered, recent from orders", async () => {
  const s = buildStack();
  const ben = new BeneficiaryService(s.orders, s.now);
  const mum = ben.create("u1", { label: "Mum", phone: "08031234567" });
  assert.equal(mum.network, "MTN");
  assert.equal(mum.network_override, false);
  const ported = ben.create("u1", { label: "Ported", phone: "08051234567", network: "MTN" });
  assert.equal(ported.detected_network, "GLO");
  assert.equal(ported.network, "MTN");
  assert.equal(ported.network_override, true);
  assert.throws(() => ben.create("u1", { label: "Dupe", phone: "08031234567" }));
  assert.throws(() => ben.getForUser("other", mum.id)); // ownership 404
  await topUpWallet(s, "u1", 100_000);
  await s.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "ben-order-00001",
  });
  const recent = ben.recent("u1") as any[];
  assert.equal(recent[0].phone, "+2348031234567");
  assert.equal(recent[0].label, "Mum");
  ben.remove("u1", mum.id);
  assert.equal(ben.list("u1").length, 1);
});

test("support tickets: create, staff reply queues notification stub, close rules", () => {
  const outbox = new NotificationOutbox();
  const support = new SupportService(() => new Date(), outbox);
  const ticket = support.create("u1", { subject: "Data not delivered", body: "Paid, nothing yet", category: "order" });
  assert.equal(ticket.status, "open");
  support.reply("staff1", "support", ticket.id, "Checking now, refund starts in minutes if it fails.");
  assert.equal(ticket.status, "pending_user");
  assert.equal(outbox.items.length, 1);
  assert.equal(outbox.items[0].delivery, "stub_no_send");
  assert.equal(outbox.items[0].sent_at, null);
  support.reply("u1", "customer", ticket.id, "Thanks");
  assert.equal(ticket.status, "pending_support");
  assert.throws(() => support.getForUser("other", ticket.id));
  support.setStatus("u1", "customer", ticket.id, "closed");
  assert.throws(() => support.reply("u1", "customer", ticket.id, "hello again"));
});

test("notifications outbox: dedupe, never sent", () => {
  const outbox = new NotificationOutbox();
  const a = outbox.enqueue({ user_id: "u1", kind: "order_delivered", message_key: "order.delivered", dedupe_key: "k1" });
  const b = outbox.enqueue({ user_id: "u1", kind: "order_delivered", message_key: "order.delivered", dedupe_key: "k1" });
  assert.equal(a.deduplicated, false);
  assert.equal(b.deduplicated, true);
  assert.equal(outbox.items.length, 1);
  assert.equal(outbox.listForUser("u1")[0].status, "queued_stub");
});

test("security: rate limiter blocks over limit, headers present", () => {
  let t = new Date("2026-12-17T12:00:00Z");
  const limiter = new RateLimiter({ authMaxPerWindow: 3, maxPerWindow: 5, windowMs: 60_000 }, () => t);
  limiter.check("1.2.3.4", true); limiter.check("1.2.3.4", true); limiter.check("1.2.3.4", true);
  assert.throws(() => limiter.check("1.2.3.4", true), (e: any) => e.status === 429 && e.code === "RATE_LIMITED");
  t = new Date(t.getTime() + 61_000);
  limiter.check("1.2.3.4", true); // window reset
  assert.equal(SECURITY_HEADERS["x-content-type-options"], "nosniff");
  assert.ok(SECURITY_HEADERS["content-security-policy"].includes("default-src 'none'"));
});

test("db layer: postgres stub fails loudly, migration plan + drift", async () => {
  const repos = new PostgresRepositories();
  await assert.rejects(() => repos.users.findById("x"), DbNotWiredError);
  await assert.rejects(() => applyMigrations(null, []), DbNotWiredError);
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files = listMigrations(join(root, "migrations"));
  assert.ok(files.length >= 14);
  assert.equal(files[0].name.startsWith("001_"), true);
  assert.ok(files.every((f) => f.checksum.length === 64));
  const plan = planMigrations(files, [{ name: files[0].name, checksum: files[0].checksum }]);
  assert.equal(plan.pending.length, files.length - 1);
  assert.deepEqual(plan.drift, []);
  const drifted = planMigrations(files, [{ name: files[0].name, checksum: "deadbeef" }]);
  assert.deepEqual(drifted.drift, [files[0].name]);
});
