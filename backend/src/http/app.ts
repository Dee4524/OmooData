import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import type { Config } from "../config.ts";
import { ApiError, badRequest, errorBody, notFound } from "../errors.ts";
import { AuditLog } from "../audit.ts";
import { Settings } from "../settings.ts";
import { AuthService, type OtpDelivery } from "../auth/service.ts";
import { AIRTIME_CUSTOM_MAX_KOBO, AIRTIME_CUSTOM_MIN_KOBO, Catalogue, NETWORKS } from "../catalogue/catalogue.ts";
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
import { FamilyService, publicCircle, publicGift, publicSchedule } from "../family/family.ts";
import { BeneficiaryService, publicBeneficiary } from "../beneficiaries/beneficiaries.ts";
import { SupportService, publicTicket } from "../support/support.ts";
import { NotificationOutbox, publicNotification } from "../notifications/notifications.ts";
import { RateLimiter, SECURITY_HEADERS, STATIC_SECURITY_HEADERS, type RateLimitConfig } from "../security/security.ts";
import type { StateRepository } from "../db/state-store.ts";
import { AppPersistence, restoreServices, type PersistedServices } from "../db/persistence.ts";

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
  family: FamilyService;
  beneficiaries: BeneficiaryService;
  support: SupportService;
  notifications: NotificationOutbox;
  rateLimiter: RateLimiter;
  persistence: AppPersistence | null;
}
export interface AppOptions {
  now?: Now;
  provider?: ProviderAdapter;
  refundFailpoint?: RefundFailpoint;
  rewardsConfig?: Partial<RewardsConfig>;
  fraudConfig?: Partial<FraudConfig>;
  adminConfig?: Partial<AdminConfig>;
  rateLimitConfig?: Partial<RateLimitConfig>;
  // Stage 5: when DATABASE_URL is set, /v1/health also checks Postgres.
  dbHealth?: () => Promise<{ ok: boolean; latency_ms: number; error?: string }>;
  // Stage 5 swap: state repository (Postgres app_state / in-memory).
  // Mutating requests write-through a snapshot before responding;
  // initialState (loaded by server.ts) hydrates services on boot.
  stateRepository?: StateRepository;
  initialState?: { snapshot: unknown; version: number } | null;
}

let maxBodyBytes = 64 * 1024;
async function readRaw(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > maxBodyBytes) throw new ApiError(413, "BODY_TOO_LARGE", "error.body_too_large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readRaw(req);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("not object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw badRequest("JSON_INVALID");
  }
}
function sendRaw(
  res: ServerResponse, status: number, body: object, requestId: string,
  cors: Record<string, string> = {},
): void {
  const retry = (body as { error?: { retry_after_seconds?: number } }).error?.retry_after_seconds;
  res.writeHead(status, {
    "content-type": "application/json", "x-request-id": requestId, ...cors, ...SECURITY_HEADERS,
    ...(retry ? { "retry-after": String(retry) } : {}),
  });
  res.end(JSON.stringify(body));
}
/** Malformed percent-encoding is a 400, never a 500 URIError. */
function safeDecode(value: string): string {
  try { return decodeURIComponent(value); } catch { throw badRequest("PATH_INVALID"); }
}
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);


// Stage 4: serve the responsive frontend from the same server (one origin,
// no CORS needed locally; CORS headers below cover split-origin dev).
const FRONTEND_CANDIDATES = [
  process.env.FRONTEND_DIR,
  // Bundled copy shipped inside backend/ so Docker/Railway (root
  // directory = backend/) serves the login wall at / without the
  // frontend/ sibling, which is outside the build context.
  join(import.meta.dirname, "..", "..", "public"),
  join(process.cwd(), "public"),
  join(process.cwd(), "..", "omoodata-frontend"),
  join(process.cwd(), "..", "frontend"),
  join(process.cwd(), "frontend"),
].filter(Boolean) as string[];
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".json": "application/json",
};
async function serveStatic(path: string, res: ServerResponse): Promise<boolean> {
  const rel = path === "/" ? "index.html" : path.slice(1);
  if (rel.includes("..") || !MIME[extname(rel)]) return false;
  for (const dir of FRONTEND_CANDIDATES) {
    const file = join(dir, normalize(rel));
    if (!file.startsWith(dir) || !existsSync(file)) continue;
    const body = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(rel)], ...STATIC_SECURITY_HEADERS });
    res.end(body);
    return true;
  }
  return false;
}
// CORS from config: explicit CORS_ORIGIN wins, "*" only dev/test,
// production default is same-origin (no ACAO header). Built per-app
// in createApp below.

export function createApp(config: Config, deliverOtp?: OtpDelivery, options: AppOptions = {}): App {
  const now = options.now ?? (() => new Date());
  const audit = new AuditLog();
  const settings = new Settings();
  const corsHeaders: Record<string, string> = {
    ...(config.corsOrigin ? { "access-control-allow-origin": config.corsOrigin } : {}),
    "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "access-control-allow-headers": "content-type,authorization,idempotency-key,x-device-id",
  };
  // OTP delivery via webhook when configured and no explicit callback
  // (tests inject a capture callback). Fire-and-forget, never logs OTP.
  const otpDelivery: OtpDelivery | undefined = deliverOtp ?? (config.otpWebhookUrl
    ? (user, otp) => {
        void fetch(config.otpWebhookUrl as string, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            user_id: user.id, email: user.email, phone: user.phone,
            otp, purpose: "password_recovery",
          }),
          signal: AbortSignal.timeout(5_000),
        }).catch(() => { /* delivery failure must not break recovery */ });
      }
    : undefined);
  const auth = new AuthService(config, audit, otpDelivery);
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
    userExists: (userId) => auth.users.has(userId),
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

  const notifications = new NotificationOutbox(now);
  const beneficiaries = new BeneficiaryService(orders, now);
  const support = new SupportService(now, notifications,
    (orderId, userId) => orders.orders.get(orderId)?.user_id === userId);
  const family = new FamilyService({ catalogue, ledger, checkout, now, notifications, audit });
  const rateLimiter = new RateLimiter(options.rateLimitConfig, now);
  const persistedServices = {
    auth, catalogue, audit, settings, ledger, orders, payments, refunds,
    rewards, fraud, admin, alerts, family, beneficiaries, support, notifications,
  } as unknown as PersistedServices;
  if (options.initialState) restoreServices(persistedServices, options.initialState.snapshot);
  const persistence = options.stateRepository
    ? new AppPersistence(options.stateRepository, persistedServices, options.initialState?.version ?? 0)
    : null;
  maxBodyBytes = rateLimiter.maxBodyBytes;

  const server = createServer(async (req, res) => {
    const requestId = crypto.randomUUID();
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";
    // Write-through persistence: successful mutations snapshot to the
    // state repository BEFORE the response; save failure = 500, never a
    // silent success that a restart would lose.
    const send = async (r: ServerResponse, status: number, body: object, rid: string): Promise<void> => {
      if (persistence && ["POST", "PATCH", "PUT", "DELETE"].includes(method)) {
        // Persist even on domain errors: failed logins, fraud cases and
        // refund intents are state too. Only a would-be success becomes
        // a 500 when the save fails.
        try { await persistence.save(); }
        catch (e) {
          if (status < 400) {
            return sendRaw(r, 500, errorBody(new ApiError(500, "PERSISTENCE_FAILED", "error.validation"), rid), rid, corsHeaders);
          }
          console.error("persistence save failed on error response", e);
        }
      }
      return sendRaw(r, status, body, rid, corsHeaders);
    };
    try {
      if (method === "OPTIONS") { res.writeHead(204, corsHeaders); return res.end(); }
      if ((method === "GET" || method === "HEAD") && !path.startsWith("/v1") && path !== "/health") {
        if (await serveStatic(path, res)) return;
      }
      const isAuthRoute = path.startsWith("/v1/auth/");
      const forwarded = req.headers["x-forwarded-for"];
      const clientIp = (Array.isArray(forwarded) ? forwarded[0] : forwarded)
        ?.split(",")[0]?.trim() || req.socket.remoteAddress || "unknown";
      rateLimiter.check(clientIp, isAuthRoute);
      // Public: health + auth entry points + signed payment webhook.
      // Everything else is behind the login wall.
      if ((method === "GET" || method === "HEAD") && (path === "/health" || path === "/v1/health")) {
        const db = options.dbHealth
          ? await options.dbHealth().catch((e: Error) => ({ ok: false, latency_ms: 0, error: e.message }))
          : null;
        const ok = db ? db.ok : true;
        return send(res, ok ? 200 : 503, { ok, service: "omoodata-backend", version: "0.6.0", payments_mode: config.paymentsMode, provider_mode: config.providerMode, database: db ? (db.ok ? "ok" : "error") : (persistence ? persistence.mode : "in_memory"), persistence: persistence ? persistence.mode : "none", state_version: persistence?.currentVersion ?? null, ...(db ? { db_latency_ms: db.latency_ms } : {}), time: now().toISOString() }, requestId);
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
        return send(res, 200, { plans: catalogue.listPlans(network, url.searchParams.get("kind") ?? undefined), airtime_custom: { min_kobo: AIRTIME_CUSTOM_MIN_KOBO, max_kobo: AIRTIME_CUSTOM_MAX_KOBO } }, requestId);
      }
      if (method === "POST" && path === "/v1/catalogue/quote") {
        const b = await readJson(req);
        // override_reason is admin-only; customers cannot override margin block.
        const override = user.role === "admin" || user.role === "owner" ? str(b.override_reason) : undefined;
        return send(res, 200, { quote: catalogue.publicQuote({ plan_id: str(b.plan_id), recipient_phone: str(b.recipient_phone), payment_method: str(b.payment_method), override_reason: override }) }, requestId);
      }
      if (method === "GET" && path === "/v1/settings") {
        return send(res, 200, { settings: settings.customerSafe() }, requestId);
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
        if (result.order.status === "delivered") notifications.enqueue({
          user_id: user.id, kind: "order_delivered", message_key: "order.delivered",
          payload: { order_id: result.order.id, plan_id: result.order.plan_id },
          dedupe_key: `order_delivered:${result.order.id}`,
        });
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
        // Staff may load any order by id (refund/support); customers
        // only their own (404, no existence leak). Payment initialise
        // stays owner-only below.
        const orderId = safeDecode(orderMatch[1]);
        const order = isStaff && orderMatch[2] !== "/payment/initialise"
          ? orders.get(orderId)
          : orders.getForUser(user.id, orderId);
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
          if (!isStaff && !existing) {
            // Customers: failed orders anytime; needs_review only once
            // the auto-refund window/flag says it is truly stuck (an
            // ambiguous buy minutes old may still deliver — refunding
            // then would double-pay). Delivered stays staff-only.
            const windowMs = config.refundInitiateAfterMinutes * 60_000;
            const stuck = order.auto_refund_flag
              || (order.ambiguous_since !== null
                && now().getTime() - new Date(order.ambiguous_since).getTime() >= windowMs);
            const allowed = order.status === "failed"
              || (order.status === "needs_review" && stuck);
            if (!allowed) {
              throw new ApiError(403, "REFUND_NOT_ALLOWED", "error.invalid_transition");
            }
          }
          const refund = await checkout.refund(order, str(b.reason) ?? "customer_request");
          audit.log(user.id, "order.refund", { order_id: order.id, refund_id: refund.id, status: refund.status });
          return send(res, 200, { order: publicOrder(order), refund: publicRefund(refund) }, requestId);
        }
      }

      // ---- Payments polling fallback + mock simulation (piece 6) ----
      const paymentMatch = path.match(/^\/v1\/payments\/([^/]+)\/(poll|mock\/simulate-success)$/);
      if (method === "POST" && paymentMatch) {
        const reference = safeDecode(paymentMatch[1]);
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
          reconciliation: publicReconciliation(admin.getReconciliation(safeDecode(reconMatch[1]))),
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
          safeDecode(reviewMatch[1]),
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
        const hold = fraud.releaseHold(safeDecode(holdMatch[1]), user.id, str(b.reason) ?? "");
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


      // ---- Beneficiaries + recent (piece 12) ----
      if (method === "GET" && path === "/v1/beneficiaries") {
        return send(res, 200, { beneficiaries: beneficiaries.list(user.id).map(publicBeneficiary) }, requestId);
      }
      if (method === "POST" && path === "/v1/beneficiaries") {
        const b = await readJson(req);
        const created = beneficiaries.create(user.id, { label: str(b.label), phone: str(b.phone), network: str(b.network) });
        return send(res, 201, { beneficiary: publicBeneficiary(created) }, requestId);
      }
      if (method === "GET" && path === "/v1/beneficiaries/recent") {
        return send(res, 200, { recent: beneficiaries.recent(user.id, Number(url.searchParams.get("limit") ?? 10)) }, requestId);
      }
      const benMatch = path.match(/^\/v1\/beneficiaries\/([^/]+)$/);
      if (benMatch && method === "PATCH") {
        const b = await readJson(req);
        const updated = beneficiaries.update(user.id, safeDecode(benMatch[1]), { label: str(b.label), network: str(b.network) });
        return send(res, 200, { beneficiary: publicBeneficiary(updated) }, requestId);
      }
      if (benMatch && method === "DELETE") {
        beneficiaries.remove(user.id, safeDecode(benMatch[1]));
        return send(res, 200, { ok: true }, requestId);
      }

      // ---- Family percentage gifting (piece 12) ----
      if (method === "GET" && path === "/v1/family/circles") {
        return send(res, 200, { circles: family.listCircles(user.id).map(publicCircle) }, requestId);
      }
      if (method === "POST" && path === "/v1/family/circles") {
        const b = await readJson(req);
        const circle = family.createCircle(user.id, { name: str(b.name), members: b.members as never });
        return send(res, 201, { circle: publicCircle(circle) }, requestId);
      }
      const circleMatch = path.match(/^\/v1\/family\/circles\/([^/]+)(\/quote|\/gift|\/schedules)?$/);
      if (circleMatch) {
        const circleId = safeDecode(circleMatch[1]);
        const sub = circleMatch[2];
        if (method === "GET" && !sub) {
          return send(res, 200, { circle: publicCircle(family.getCircle(user.id, circleId)) }, requestId);
        }
        if (method === "PATCH" && !sub) {
          const b = await readJson(req);
          const circle = family.updateCircle(user.id, circleId, { name: str(b.name), members: b.members as never });
          return send(res, 200, { circle: publicCircle(circle) }, requestId);
        }
        if (method === "POST" && sub === "/quote") {
          const b = await readJson(req);
          const quote = family.quote(family.getCircle(user.id, circleId), { total_mb: num(b.total_mb), budget_kobo: num(b.budget_kobo) });
          return send(res, 200, { quote }, requestId);
        }
        if (method === "POST" && sub === "/gift") {
          const b = await readJson(req);
          const result = await family.execute(user.id, circleId, {
            total_mb: num(b.total_mb), budget_kobo: num(b.budget_kobo),
            idempotency_key: idempotencyKey(b),
            device_id: str(b.device_id) ?? (req.headers["x-device-id"] as string | undefined) ?? null,
          });
          return send(res, result.replayed ? 200 : 201, {
            gift: publicGift(result.gift), wallet: wallet.balances(user.id),
          }, requestId);
        }
        if (method === "POST" && sub === "/schedules") {
          const b = await readJson(req);
          const schedule = family.createSchedule(user.id, circleId, {
            total_mb: num(b.total_mb), budget_kobo: num(b.budget_kobo),
            cadence: str(b.cadence), next_run_at: str(b.next_run_at),
          });
          return send(res, 201, { schedule: publicSchedule(schedule) }, requestId);
        }
      }
      if (method === "GET" && path === "/v1/family/schedules") {
        return send(res, 200, { schedules: family.listSchedules(user.id).map(publicSchedule) }, requestId);
      }
      const schedMatch = path.match(/^\/v1\/family\/schedules\/([^/]+)\/(pause|resume|cancel)$/);
      if (method === "POST" && schedMatch) {
        await readJson(req);
        const status = schedMatch[2] === "pause" ? "paused" : schedMatch[2] === "resume" ? "active" : "cancelled";
        const schedule = family.setScheduleStatus(user.id, safeDecode(schedMatch[1]), status);
        return send(res, 200, { schedule: publicSchedule(schedule) }, requestId);
      }
      if (method === "POST" && path === "/v1/admin/family/schedules/run-due") {
        if (!isAdmin) throw new ApiError(403, "FORBIDDEN", "error.forbidden");
        await readJson(req);
        return send(res, 200, { run: await family.runDueSchedules() }, requestId);
      }

      // ---- Support tickets (piece 13) ----
      if (method === "POST" && path === "/v1/support/tickets") {
        const b = await readJson(req);
        const ticket = support.create(user.id, {
          subject: str(b.subject), body: str(b.body),
          category: str(b.category), order_id: str(b.order_id),
        });
        return send(res, 201, { ticket: publicTicket(ticket) }, requestId);
      }
      if (method === "GET" && path === "/v1/support/tickets") {
        return send(res, 200, { tickets: support.listForUser(user.id).map(publicTicket) }, requestId);
      }
      if (method === "GET" && path === "/v1/admin/support/tickets") {
        requireStaff();
        return send(res, 200, { tickets: support.listAll(url.searchParams.get("status") ?? undefined).map(publicTicket) }, requestId);
      }
      const ticketMatch = path.match(/^\/v1\/support\/tickets\/([^/]+)(\/reply|\/status)?$/);
      if (ticketMatch) {
        const ticketId = safeDecode(ticketMatch[1]);
        if (method === "GET" && !ticketMatch[2]) {
          return send(res, 200, { ticket: publicTicket(support.getForUser(user.id, ticketId, isStaff)) }, requestId);
        }
        if (method === "POST" && ticketMatch[2] === "/reply") {
          const b = await readJson(req);
          return send(res, 200, { ticket: publicTicket(support.reply(user.id, user.role, ticketId, str(b.body))) }, requestId);
        }
        if (method === "POST" && ticketMatch[2] === "/status") {
          const b = await readJson(req);
          return send(res, 200, { ticket: publicTicket(support.setStatus(user.id, user.role, ticketId, str(b.status))) }, requestId);
        }
      }

      // ---- Notifications outbox stub (piece 13): queued, never sent ----
      if (method === "GET" && path === "/v1/notifications") {
        return send(res, 200, {
          notifications: notifications.listForUser(user.id).map(publicNotification),
          delivery: "stub_no_send",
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

  return { server, auth, catalogue, audit, settings, ledger, orders, payments, wallet, refunds, provider, checkout, rewards, fraud, admin, alerts, family, beneficiaries, support, notifications, rateLimiter, persistence };
}
