import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Config } from "../config.ts";
import { ApiError, badRequest, errorBody, notFound } from "../errors.ts";
import { AuditLog } from "../audit.ts";
import { Settings } from "../settings.ts";
import { AuthService, type OtpDelivery } from "../auth/service.ts";
import { Catalogue, NETWORKS } from "../catalogue/catalogue.ts";
import { Ledger, type Now } from "../ledger/ledger.ts";
import { OrderService, publicOrder } from "../orders/orders.ts";
import { PaymentService, publicPayment } from "../payments/payments.ts";
import { MockProvider, type ProviderAdapter } from "../provider/provider.ts";
import { WalletService } from "../wallet/wallet.ts";
import { RefundService, publicRefund, type RefundFailpoint } from "../refunds/refunds.ts";
import { CheckoutService } from "../checkout/service.ts";
import { RewardsService, publicCheckin, publicRedemption, type RewardsConfig } from "../rewards/rewards.ts";
import { FraudService, publicCase, publicHold, publicChargeback, type FraudConfig } from "../fraud/fraud.ts";
import { AdminService, publicReconciliation, type AdminConfig } from "../admin/admin.ts";
import { AlertQueue, publicAlert } from "../admin/alerts.ts";

// Plain Node http (zero runtime deps). Modular services are
// framework-agnostic, so swapping in Fastify/NestJS later only touches
// this file. See README justification.
// Pieces 4-8: ledger, orders, payments (TEST MODE MOCK), provider (MOCK),
// refunds + wallet. Pieces 9-11: rewards (coins/check-in), admin board /
// float / reconciliation / Telegram alert STUB, fraud velocity + review
// queue + chargeback holds. No real money, no live keys, no deployment.

export interface App {
  server: Server;
  auth: AuthService;
  catalogue: Catalogue;
  audit: AuditLog;
  settings: Settings;
  ledger: Ledger;
  orders: OrderService;
  payments: PaymentService;
  wallet: WalletService;
  refunds: RefundService;
  provider: ProviderAdapter;
  checkout: CheckoutService;
  rewards: RewardsService;
  fraud: FraudService;
  admin: AdminService;
  alerts: AlertQueue;
}
export interface AppOptions {
  now?: Now;
  provider?: ProviderAdapter;
  refundFailpoint?: RefundFailpoint;
  rewardsConfig?: Partial<RewardsConfig>;
  fraudConfig?: Partial<FraudConfig>;
  adminConfig?: Partial<AdminConfig>;
}

async function readRaw(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}
async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readRaw(req);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) throw new Error("not object");
    return parsed as Record<string, unknown>;
  } catch {
    throw badRequest("JSON_INVALID");
  }
}
function send(res: ServerResponse, status: number, body: object, requestId: string): void {
  res.writeHead(status, { "content-type": "application/json", "x-request-id": requestId });
  res.end(JSON.stringify(body));
}
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

export function createApp(config: Config, deliverOtp?: OtpDelivery, options: AppOptions = {}): App {
  const now = options.now ?? (() => new Date());
  const audit = new AuditLog();
  const settings = new Settings();
  const auth = new AuthService(config, audit, deliverOtp);
  const catalogue = new Catalogue();
  const ledger = new Ledger(now);
  const orders = new OrderService(catalogue, now);
  const payments = new PaymentService(config.paymentWebhookSecret, now);
  const wallet = new WalletService(ledger);
  const refunds = new RefundService({
    ledger, orders, wallet, payments, now, failpoint: options.refundFailpoint,
  });
  const provider = options.provider ?? new MockProvider();
  // Pieces 9-11. Fraud first: rewards + checkout consult its holds.
  const fraud = new FraudService({
    orders, now, audit, config: options.fraudConfig,
    getAccountCreatedAt: (userId) => auth.users.get(userId)?.created_at ?? null,
  });
  const rewards = new RewardsService({
    ledger, orders, now, audit, config: options.rewardsConfig,
    isFrozen: (userId) => fraud.isFrozen(userId),
  });
  const alerts = new AlertQueue({ now, audit });
  const admin = new AdminService({
    ledger, orders, payments, refunds, provider, rewards, fraud, alerts,
    now, audit, config: options.adminConfig,
  });
  const checkout = new CheckoutService({
    catalogue, ledger, orders, payments, wallet, refunds, provider, now,
    refundInitiateAfterMinutes: config.refundInitiateAfterMinutes,
    providerMaxAttempts: config.providerMaxAttempts,
    fraud,
  });

  const server = createServer(async (req, res) => {
    const requestId = crypto.randomUUID();
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";
    try {
      // Public: health + auth entry points + signed payment webhook.
      // Everything else is behind the login wall.
      if (method === "GET" && (path === "/health" || path === "/v1/health")) {
        return send(res, 200, { ok: true, service: "omoodata-backend", version: "0.3.0", payments_mode: config.paymentsMode, provider_mode: config.providerMode, time: now().toISOString() }, requestId);
      }
      if (method === "POST" && path === "/v1/auth/signup") {
        const b = await readJson(req);
        const result = await auth.signup({ name: str(b.name), phone: str(b.phone), email: str(b.email), password: str(b.password) });
        return send(res, 201, result, requestId);
      }
      if (method === "POST" && path === "/v1/auth/login") {
        const b = await readJson(req);
        return send(res, 200, await auth.login({ identifier: str(b.identifier), password: str(b.password) }), requestId);
      }
      if (method === "POST" && path === "/v1/auth/refresh") {
        const b = await readJson(req);
        return send(res, 200, { tokens: auth.refreshTokens(str(b.refresh_token) ?? "") }, requestId);
      }
      if (method === "POST" && path === "/v1/auth/logout") {
        const b = await readJson(req);
        auth.logout(str(b.refresh_token) ?? "");
        return send(res, 200, { ok: true }, requestId);
      }
      if (method === "POST" && path === "/v1/auth/password-recovery/request") {
        const b = await readJson(req);
        return send(res, 200, auth.requestPasswordRecovery(str(b.identifier) ?? ""), requestId);
      }
      if (method === "POST" && path === "/v1/auth/password-recovery/reset") {
        const b = await readJson(req);
        return send(res, 200, await auth.resetPassword({ identifier: str(b.identifier), otp: str(b.otp), new_password: str(b.new_password) }), requestId);
      }
      if (method === "POST" && path === "/v1/payments/webhook") {
        // Gateway webhook: no login (gateway has no account), but the
        // HMAC signature over the RAW body is verified before anything
        // is marked paid. Test mode mock gateway only.
        const raw = await readRaw(req);
        const signature = (req.headers["x-paystack-signature"] ?? req.headers["x-mock-signature"]) as string | undefined;
        const result = await checkout.handleWebhook(raw, signature ?? null);
        audit.log(result.payment.user_id, "payment.webhook", { reference: result.payment.reference, duplicate: result.duplicate });
        return send(res, 200, { ok: true, duplicate: result.duplicate, reference: result.payment.reference }, requestId);
      }

      // ---- Login wall: valid Bearer access token required below ----
      const header = req.headers.authorization ?? "";
      const user = auth.authenticate(header.startsWith("Bearer ") ? header.slice(7) : null);
      const isStaff = user.role === "admin" || user.role === "owner" || user.role === "support";
      const idempotencyKey = (b: Record<string, unknown>): string | undefined =>
        str(b.idempotency_key) ?? (req.headers["idempotency-key"] as string | undefined);

      if (method === "GET" && path === "/v1/me") {
        return send(res, 200, { user: auth.publicUser(user) }, requestId);
      }
      if (method === "GET" && path === "/v1/catalogue/networks") {
        return send(res, 200, { networks: NETWORKS }, requestId);
      }
      if (method === "GET" && path === "/v1/catalogue/plans") {
        const network = url.searchParams.get("network") ?? undefined;
        return send(res, 200, { plans: catalogue.listPlans(network) }, requestId);
      }
      if (method === "POST" && path === "/v1/catalogue/quote") {
        const b = await readJson(req);
        // override_reason is admin-only; customers cannot override margin block.
        const override = user.role === "admin" || user.role === "owner" ? str(b.override_reason) : undefined;
        return send(res, 200, { quote: catalogue.quote({ plan_id: str(b.plan_id), recipient_phone: str(b.recipient_phone), payment_method: str(b.payment_method), override_reason: override }) }, requestId);
      }
      if (method === "GET" && path === "/v1/settings") {
        return send(res, 200, { settings: settings.all() }, requestId);
      }

      // ---- Wallet (piece 8) ----
      if (method === "GET" && path === "/v1/wallet") {
        return send(res, 200, { wallet: wallet.balances(user.id) }, requestId);
      }
      if (method === "GET" && path === "/v1/wallet/transactions") {
        return send(res, 200, { transactions: wallet.transactions(user.id) }, requestId);
      }
      if (method === "POST" && path === "/v1/wallet/topup") {
        const b = await readJson(req);
        const init = await checkout.initialiseWalletTopup({
          user_id: user.id,
          amount_kobo: num(b.amount_kobo),
          payment_method: str(b.payment_method),
          idempotency_key: idempotencyKey(b),
        });
        audit.log(user.id, "wallet.topup_initialised", { reference: init.payment.reference });
        return send(res, init.replayed ? 200 : 201, {
          payment: publicPayment(init.payment), authorization_url: init.authorization_url,
        }, requestId);
      }

      // ---- Orders (piece 5) + checkout ----
      if (method === "POST" && path === "/v1/orders") {
        const b = await readJson(req);
        const result = await checkout.createOrder({
          user_id: user.id,
          plan_id: str(b.plan_id),
          recipient_phone: str(b.recipient_phone),
          payment_method: str(b.payment_method),
          idempotency_key: idempotencyKey(b),
          device_id: str(b.device_id) ?? (req.headers["x-device-id"] as string | undefined) ?? null,
        });
        audit.log(user.id, "order.created", { order_id: result.order.id, status: result.order.status });
        return send(res, result.replayed ? 200 : 201, {
          order: publicOrder(result.order),
          payment: result.payment ? publicPayment(result.payment) : null,
          authorization_url: result.authorization_url,
          wallet: wallet.balances(user.id),
        }, requestId);
      }
      if (method === "GET" && path === "/v1/orders") {
        return send(res, 200, { orders: orders.listForUser(user.id).map(publicOrder) }, requestId);
      }
      const orderMatch = path.match(/^\/v1\/orders\/([^/]+)(\/payment\/initialise|\/refund)?$/);
      if (orderMatch) {
        const order = orders.getForUser(user.id, decodeURIComponent(orderMatch[1]));
        const sub = orderMatch[2];
        if (method === "GET" && !sub) {
          const refund = refunds.forOrder(order.id);
          const payment = payments.forOrder(order.id);
          return send(res, 200, {
            ...orders.tracker(order),
            payment: payment ? publicPayment(payment) : null,
            refund: refund ? publicRefund(refund) : null,
          }, requestId);
        }
        if (method === "POST" && sub === "/payment/initialise") {
          await readJson(req);
          const init = await checkout.initialisePayment(order);
          return send(res, 200, {
            order: publicOrder(order),
            payment: publicPayment(init.payment),
            authorization_url: init.authorization_url,
          }, requestId);
        }
        if (method === "POST" && sub === "/refund") {
          const b = await readJson(req);
          // Customers can trigger refund only for failed/stuck orders;
          // delivered-order refunds are staff-only.
          const existing = refunds.forOrder(order.id);
          if (!isStaff && !existing && order.status !== "failed" && order.status !== "needs_review") {
            throw new ApiError(403, "REFUND_NOT_ALLOWED", "error.invalid_transition");
          }
          const refund = await checkout.refund(order, str(b.reason) ?? "customer_request");
          audit.log(user.id, "order.refund", { order_id: order.id, refund_id: refund.id, status: refund.status });
          return send(res, 200, { order: publicOrder(order), refund: publicRefund(refund) }, requestId);
        }
      }

      // ---- Payments polling fallback + mock simulation (piece 6) ----
      const paymentMatch = path.match(/^\/v1\/payments\/([^/]+)\/(poll|mock\/simulate-success)$/);
      if (method === "POST" && paymentMatch) {
        const reference = decodeURIComponent(paymentMatch[1]);
        const payment = payments.getByReference(reference);
        if (payment.user_id !== user.id && !isStaff) throw notFound();
        await readJson(req);
        if (paymentMatch[2] === "mock/simulate-success") {
          // TEST MODE ONLY (config refuses live): pretend the customer
          // paid at the mock gateway, then confirm via the polling path.
          payments.mockGatewayPay(reference);
        }
        const result = await checkout.pollPayment(reference);
        const order = result.payment.order_id ? orders.get(result.payment.order_id) : null;
        return send(res, 200, {
          payment: publicPayment(result.payment),
          gateway_status: result.gateway_status,
          duplicate: result.duplicate,
          order: order ? publicOrder(order) : null,
          wallet: wallet.balances(user.id),
        }, requestId);
      }

      // ---- Rewards (piece 9): behind the login wall ----
      if (method === "GET" && path === "/v1/rewards") {
        return send(res, 200, { rewards: await rewards.summary(user.id) }, requestId);
      }
      if (method === "POST" && path === "/v1/rewards/check-in") {
        const b = await readJson(req);
        const result = await rewards.checkIn(user.id, idempotencyKey(b));
        return send(res, result.replayed ? 200 : 201, {
          checkin: publicCheckin(result.checkin),
          rewards: await rewards.summary(user.id),
        }, requestId);
      }
      if (method === "POST" && path === "/v1/rewards/redeem") {
        const b = await readJson(req);
        const result = await rewards.redeem(user.id, {
          coins: num(b.coins),
          idempotency_key: idempotencyKey(b),
        });
        return send(res, result.replayed ? 200 : 201, {
          redemption: publicRedemption(result.redemption),
          wallet: wallet.balances(user.id),
          rewards: await rewards.summary(user.id),
        }, requestId);
      }

      // ---- Admin: board / float / reconciliation / alerts (piece 10) ----
      // Role-gated: admin/owner for money views + actions; support may
      // read the order board and fraud queue (no decisions).
      const isAdmin = user.role === "admin" || user.role === "owner";
      const requireAdmin = () => {
        if (!isAdmin) throw new ApiError(403, "FORBIDDEN", "error.forbidden");
      };
      const requireStaff = () => {
        if (!isStaff) throw new ApiError(403, "FORBIDDEN", "error.forbidden");
      };
      if (method === "GET" && path === "/v1/admin/orders/board") {
        requireStaff();
        return send(res, 200, { board: admin.orderBoard() }, requestId);
      }
      if (method === "GET" && path === "/v1/admin/float") {
        requireAdmin();
        return send(res, 200, { float: await admin.floatPanel() }, requestId);
      }
      if (method === "POST" && path === "/v1/admin/reconciliation/run") {
        requireAdmin();
        const b = await readJson(req);
        const run = admin.runReconciliation(str(b.date_wat), user.id);
        return send(res, 201, { reconciliation: publicReconciliation(run) }, requestId);
      }
      if (method === "GET" && path === "/v1/admin/reconciliation/latest") {
        requireAdmin();
        const run = admin.latestReconciliation();
        return send(res, 200, { reconciliation: run ? publicReconciliation(run) : null }, requestId);
      }
      const reconMatch = path.match(/^\/v1\/admin\/reconciliation\/([^/]+)$/);
      if (method === "GET" && reconMatch) {
        requireAdmin();
        return send(res, 200, {
          reconciliation: publicReconciliation(admin.getReconciliation(decodeURIComponent(reconMatch[1]))),
        }, requestId);
      }
      if (method === "GET" && path === "/v1/admin/alerts") {
        requireAdmin();
        return send(res, 200, {
          alerts: alerts.list().map(publicAlert),
          telegram_mode: config.telegramAlertsMode,
          note: "Stub queue only: nothing is sent to Telegram.",
        }, requestId);
      }
      if (method === "POST" && path === "/v1/admin/alerts/evaluate") {
        requireAdmin();
        await readJson(req);
        const result = await admin.evaluateAlerts();
        audit.log(user.id, "admin.alerts_evaluate", { queued: result.queued });
        return send(res, 200, { evaluate: result, telegram_mode: config.telegramAlertsMode }, requestId);
      }
      if (method === "POST" && path === "/v1/admin/alerts/test") {
        requireAdmin();
        const b = await readJson(req);
        const { alert } = alerts.enqueue({
          kind: "manual_test", severity: "info",
          message: str(b.message) ?? "Test alert (stub: not sent to Telegram).",
          payload: { requested_by: user.id },
        });
        return send(res, 201, { alert: publicAlert(alert), telegram_mode: config.telegramAlertsMode }, requestId);
      }
      if (method === "POST" && path === "/v1/admin/rewards/expire") {
        requireAdmin();
        await readJson(req);
        return send(res, 200, { expiry: await rewards.expireLots() }, requestId);
      }

      // ---- Fraud: review queue / holds / chargebacks (piece 11) ----
      if (method === "GET" && path === "/v1/admin/fraud/reviews") {
        requireStaff();
        const status = url.searchParams.get("status") ?? undefined;
        return send(res, 200, { reviews: fraud.listCases(status).map(publicCase) }, requestId);
      }
      const reviewMatch = path.match(/^\/v1\/admin\/fraud\/reviews\/([^/]+)\/(approve|reject|hold)$/);
      if (method === "POST" && reviewMatch) {
        requireAdmin();
        const b = await readJson(req);
        const decided = fraud.decideCase(
          decodeURIComponent(reviewMatch[1]),
          reviewMatch[2] as "approve" | "reject" | "hold",
          user.id, str(b.reason) ?? "",
        );
        return send(res, 200, { review: publicCase(decided) }, requestId);
      }
      if (method === "POST" && path === "/v1/admin/fraud/check") {
        requireStaff();
        const b = await readJson(req);
        const decision = fraud.check({
          user_id: str(b.user_id) ?? user.id,
          recipient_phone: str(b.recipient_phone) ?? "",
          amount_kobo: num(b.amount_kobo) ?? 0,
          device_id: str(b.device_id) ?? null,
          payment_method: str(b.payment_method),
          plan_id: str(b.plan_id),
        }, { dryRun: true });
        return send(res, 200, { fraud_check: decision }, requestId);
      }
      if (method === "GET" && path === "/v1/admin/fraud/holds") {
        requireStaff();
        return send(res, 200, { holds: fraud.holds.map(publicHold) }, requestId);
      }
      if (method === "POST" && path === "/v1/admin/fraud/holds") {
        requireAdmin();
        const b = await readJson(req);
        if (!str(b.user_id)) throw badRequest("USER_REQUIRED");
        const hold = fraud.placeHold({
          user_id: str(b.user_id) as string, kind: "manual",
          reason: str(b.reason) ?? "manual hold", actor_user_id: user.id,
        });
        return send(res, 201, { hold: publicHold(hold) }, requestId);
      }
      const holdMatch = path.match(/^\/v1\/admin\/fraud\/holds\/([^/]+)\/release$/);
      if (method === "POST" && holdMatch) {
        requireAdmin();
        const b = await readJson(req);
        const hold = fraud.releaseHold(decodeURIComponent(holdMatch[1]), user.id, str(b.reason) ?? "");
        return send(res, 200, { hold: publicHold(hold) }, requestId);
      }
      if (method === "GET" && path === "/v1/admin/fraud/chargebacks") {
        requireStaff();
        return send(res, 200, { chargebacks: fraud.chargebacks.map(publicChargeback) }, requestId);
      }
      if (method === "POST" && path === "/v1/admin/fraud/chargebacks") {
        requireAdmin();
        const b = await readJson(req);
        const chargeback = fraud.recordChargeback({
          user_id: str(b.user_id) ?? "",
          order_id: str(b.order_id) ?? null,
          payment_reference: str(b.payment_reference) ?? null,
          amount_kobo: num(b.amount_kobo),
          reason: str(b.reason),
          actor_user_id: user.id,
        });
        alerts.enqueue({
          kind: "fraud_hold", severity: "critical",
          message: `Chargeback recorded; account ${chargeback.user_id} frozen pending review.`,
          payload: { chargeback_id: chargeback.id, hold_id: chargeback.hold_id },
          dedupe_key: `chargeback:${chargeback.id}`,
        });
        return send(res, 201, { chargeback: publicChargeback(chargeback) }, requestId);
      }

      // ---- Admin: provider balance + sweep (pieces 7-8) ----
      if (method === "GET" && path === "/v1/admin/provider/balance") {
        if (user.role !== "admin" && user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "error.unauthorized");
        return send(res, 200, { provider_balance: await provider.balance(), provider_mode: config.providerMode }, requestId);
      }
      if (method === "POST" && path === "/v1/admin/orders/sweep") {
        if (user.role !== "admin" && user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "error.unauthorized");
        await readJson(req);
        const result = await checkout.sweep();
        audit.log(user.id, "orders.sweep", { ...result });
        return send(res, 200, { sweep: result }, requestId);
      }

      throw notFound();
    } catch (err) {
      if (err instanceof ApiError) return send(res, err.status, errorBody(err, requestId), requestId);
      console.error(requestId, err);
      return send(res, 500, errorBody(new ApiError(500, "INTERNAL", "error.validation"), requestId), requestId);
    }
  });

  return { server, auth, catalogue, audit, settings, ledger, orders, payments, wallet, refunds, provider, checkout, rewards, fraud, admin, alerts };
}
