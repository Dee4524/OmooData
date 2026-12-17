// Shared stack builder for pieces 4-8 tests. All mock/test-mode.
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { Ledger } from "../src/ledger/ledger.ts";
import { OrderService } from "../src/orders/orders.ts";
import { PaymentService } from "../src/payments/payments.ts";
import { MockProvider } from "../src/provider/provider.ts";
import { WalletService } from "../src/wallet/wallet.ts";
import { RefundService, type RefundFailpoint } from "../src/refunds/refunds.ts";
import { CheckoutService } from "../src/checkout/service.ts";
import { RewardsService, type RewardsConfig } from "../src/rewards/rewards.ts";
import { FraudService, type FraudConfig } from "../src/fraud/fraud.ts";
import { AdminService, type AdminConfig } from "../src/admin/admin.ts";
import { AlertQueue } from "../src/admin/alerts.ts";
import { AuditLog } from "../src/audit.ts";

export const TEST_WEBHOOK_SECRET = "test-webhook-secret-for-tests";

export function buildStack(opts: {
  startAt?: Date;
  refundInitiateAfterMinutes?: number;
  refundFailpoint?: RefundFailpoint;
  rewardsConfig?: Partial<RewardsConfig>;
  fraudConfig?: Partial<FraudConfig>;
  adminConfig?: Partial<AdminConfig>;
  /** Account creation times for fraud new-account limits (fake users). */
  accountCreatedAt?: Record<string, string>;
} = {}) {
  let current = opts.startAt ?? new Date("2026-12-17T12:00:00.000Z");
  const now = () => new Date(current);
  const advanceMinutes = (minutes: number) => {
    current = new Date(current.getTime() + minutes * 60_000);
  };
  const advanceDays = (days: number) => advanceMinutes(days * 24 * 60);
  const catalogue = new Catalogue();
  const ledger = new Ledger(now);
  const orders = new OrderService(catalogue, now);
  const payments = new PaymentService(TEST_WEBHOOK_SECRET, now);
  const wallet = new WalletService(ledger);
  const refunds = new RefundService({
    ledger, orders, wallet, payments, now, failpoint: opts.refundFailpoint,
  });
  const provider = new MockProvider();
  const audit = new AuditLog();
  const fraud = new FraudService({
    orders, now, audit, config: opts.fraudConfig,
    getAccountCreatedAt: (userId) => opts.accountCreatedAt?.[userId] ?? null,
  });
  const rewards = new RewardsService({
    ledger, orders, now, audit, config: opts.rewardsConfig,
    isFrozen: (userId) => fraud.isFrozen(userId),
  });
  const alerts = new AlertQueue({ now, audit });
  const admin = new AdminService({
    ledger, orders, payments, refunds, provider, rewards, fraud, alerts,
    now, audit, config: opts.adminConfig,
  });
  const checkout = new CheckoutService({
    catalogue, ledger, orders, payments, wallet, refunds, provider, now,
    refundInitiateAfterMinutes: opts.refundInitiateAfterMinutes ?? 15,
    providerMaxAttempts: 3,
    fraud,
  });
  return {
    catalogue, ledger, orders, payments, wallet, refunds, provider, checkout,
    rewards, fraud, admin, alerts, audit, now, advanceMinutes, advanceDays,
  };
}

export async function topUpWallet(
  stack: ReturnType<typeof buildStack>, userId: string, amountKobo: number, key = "topup-key-0001",
) {
  const init = await stack.checkout.initialiseWalletTopup({
    user_id: userId, amount_kobo: amountKobo, payment_method: "transfer", idempotency_key: key,
  });
  stack.payments.mockGatewayPay(init.payment.reference);
  const { rawBody, signature } = stack.payments.mockWebhook(init.payment.reference);
  await stack.checkout.handleWebhook(rawBody, signature);
  return init.payment;
}
