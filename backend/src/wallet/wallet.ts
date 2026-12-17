// Piece 8 (wallet half): wallet is a ledger account, not a stored number.
// Top-up credit and order spend are balanced ledger posts; spend relies on
// the ledger's serialized protected-balance check, so concurrent spends
// cannot overspend. Cashback is posted ONLY after delivery (0.5%
// card/transfer, 1% wallet, 0 on Glo — rate snapshotted on the order) and
// reversed on refund. Coins account exists now; earning/redeeming is
// piece 9 (rewards).
import { badRequest } from "../errors.ts";
import { Ledger } from "../ledger/ledger.ts";
import type { Order } from "../orders/orders.ts";

export class WalletService {
  private ledger: Ledger;
  constructor(ledger: Ledger) {
    this.ledger = ledger;
  }

  balanceKobo(userId: string): number {
    return this.ledger.balance(this.ledger.userWallet(userId).id);
  }
  coinsBalance(userId: string): number {
    return this.ledger.balance(this.ledger.userCoins(userId).id);
  }
  balances(userId: string): object {
    return {
      wallet_balance_kobo: this.balanceKobo(userId),
      coins_balance: this.coinsBalance(userId),
      currency: "NGN",
    };
  }
  transactions(userId: string): object[] {
    const account = this.ledger.userWallet(userId);
    return this.ledger.entriesForAccount(account.id).map((e) => ({ ...e }));
  }

  /** Credit a wallet top-up paid via gateway. Idempotent per payment reference. */
  async creditTopup(userId: string, amountKobo: number, paymentReference: string): Promise<void> {
    if (!Number.isInteger(amountKobo) || amountKobo <= 0) throw badRequest("AMOUNT_INVALID");
    await this.ledger.post({
      idempotency_key: `wallet_topup:${paymentReference}`,
      reference_type: "wallet_topup",
      reference_id: paymentReference,
      memo: "wallet top-up via gateway (test mode)",
      lines: [
        { account_id: this.ledger.system("gateway_clearing").id, direction: "debit", amount_minor: amountKobo },
        { account_id: this.ledger.userWallet(userId).id, direction: "credit", amount_minor: amountKobo },
      ],
    });
  }

  /** Spend wallet on an order. Throws 422 INSUFFICIENT_FUNDS if short. */
  async spendForOrder(order: Order): Promise<void> {
    await this.ledger.post({
      idempotency_key: `order:${order.id}:wallet_spend`,
      reference_type: "order",
      reference_id: order.id,
      memo: `wallet payment for ${order.plan_id}`,
      lines: [
        { account_id: this.ledger.userWallet(order.user_id).id, direction: "debit", amount_minor: order.price_kobo },
        { account_id: this.ledger.system("platform_revenue").id, direction: "credit", amount_minor: order.price_kobo },
      ],
    });
  }

  /**
   * Post cashback. Caller must only call after delivery; we re-check here
   * so no code path can credit cashback on an undelivered order. Glo /
   * zero cashback posts nothing. Idempotent per order.
   */
  async creditCashback(order: Order): Promise<number> {
    if (order.status !== "delivered") throw badRequest("CASHBACK_REQUIRES_DELIVERY");
    if (order.cashback_kobo <= 0) return 0; // Glo: no cashback, ever
    await this.ledger.post({
      idempotency_key: `cashback:${order.id}`,
      reference_type: "cashback",
      reference_id: order.id,
      memo: `cashback ${order.cashback_rate_percent}% on delivered order`,
      lines: [
        { account_id: this.ledger.system("cashback_expense").id, direction: "debit", amount_minor: order.cashback_kobo },
        { account_id: this.ledger.userWallet(order.user_id).id, direction: "credit", amount_minor: order.cashback_kobo },
      ],
    });
    return order.cashback_kobo;
  }

  cashbackPosted(order: Order): boolean {
    return this.ledger.findByIdempotencyKey(`cashback:${order.id}`) !== null;
  }

  /**
   * Reverse cashback on refund. If the user already spent it, the wallet
   * cannot go negative: claw back what is there and record the rest as a
   * user receivable (debt to platform) instead of blocking the refund.
   * Idempotent per order.
   */
  async reverseCashback(order: Order): Promise<number> {
    if (!this.cashbackPosted(order) || order.cashback_kobo <= 0) return 0;
    if (this.ledger.findByIdempotencyKey(`cashback:${order.id}:reversal`)) return order.cashback_kobo;
    const available = Math.min(this.balanceKobo(order.user_id), order.cashback_kobo);
    const shortfall = order.cashback_kobo - available;
    const lines = [
      ...(available > 0
        ? [{ account_id: this.ledger.userWallet(order.user_id).id, direction: "debit" as const, amount_minor: available }]
        : []),
      ...(shortfall > 0
        ? [{ account_id: this.ledger.userReceivable(order.user_id).id, direction: "debit" as const, amount_minor: shortfall }]
        : []),
      { account_id: this.ledger.system("cashback_expense").id, direction: "credit" as const, amount_minor: order.cashback_kobo },
    ];
    await this.ledger.post({
      idempotency_key: `cashback:${order.id}:reversal`,
      reference_type: "cashback",
      reference_id: order.id,
      memo: shortfall > 0 ? "cashback reversed on refund (part as user receivable)" : "cashback reversed on refund",
      lines,
    });
    return order.cashback_kobo;
  }
}
