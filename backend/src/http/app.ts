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

// Plain Node http (zero runtime deps). Modular services are
// framework-agnostic, so swapping in Fastify/NestJS later only touches
// this file. See README justification.
// Pieces 4-8: ledger, orders, payments (TEST MODE MOCK), provider (MOCK),
// refunds + wallet. No real money, no live keys, no deployment.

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
}
export interface AppOptions {
  now?: Now;
  provider?: ProviderAdapter;
  refundFailpoint?: RefundFailpoint;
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
  const checkout = new CheckoutService({
    catalogue, ledger, orders, payments, wallet, refunds, provider, now,
    refundInitiateAfterMinutes: config.refundInitiateAfterMinutes,
    providerMaxAttempts: config.providerMaxAttempts,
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
        return send(res, 200, { ok: true, service: "omoodata-backend", version: "0.2.0", payments_mode: config.paymentsMode, provider_mode: config.providerMode, time: now().toISOString() }, requestId);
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

  return { server, auth, catalogue, audit, settings, ledger, orders, payments, wallet, refunds, provider, checkout };
}
