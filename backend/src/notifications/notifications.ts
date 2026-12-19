// Notifications outbox STUB: records are queued/logged, never sent.
// No SMS/email/WhatsApp/Telegram sender, token or key exists here.
// Production sender drains this outbox (review gate: OTP delivery,
// WhatsApp Business, Telegram bot — see docs/BETA-READINESS.md).
import { badRequest, notFound } from "../errors.ts";
import type { Now } from "../ledger/ledger.ts";

export type NotificationChannel = "sms" | "email" | "whatsapp" | "telegram" | "in_app";
export type NotificationKind =
  | "order_delivered" | "order_failed" | "refund_initiated" | "refund_completed"
  | "family_gift_delivered" | "support_reply" | "otp" | "generic";

export interface Notification {
  id: string; user_id: string; channel: NotificationChannel; kind: NotificationKind;
  message_key: string; payload: Record<string, unknown>;
  status: "queued_stub"; delivery: "stub_no_send"; sent_at: null;
  dedupe_key: string; created_at: string;
}

export class NotificationOutbox {
  items: Notification[] = [];
  private byDedupe = new Map<string, Notification>();
  private now: Now;
  constructor(now: Now = () => new Date()) { this.now = now; }

  enqueue(input: {
    user_id: string; channel?: NotificationChannel; kind: NotificationKind;
    message_key: string; payload?: Record<string, unknown>; dedupe_key?: string;
  }): { notification: Notification; deduplicated: boolean } {
    if (!input.user_id) throw badRequest("USER_REQUIRED");
    const dedupe = input.dedupe_key ?? crypto.randomUUID();
    // Per-user dedupe: the same key for another user is a different
    // notification, never a leak/suppression across accounts.
    const existing = this.byDedupe.get(`${input.user_id}:${dedupe}`);
    if (existing) return { notification: existing, deduplicated: true };
    const n: Notification = {
      id: crypto.randomUUID(), user_id: input.user_id,
      channel: input.channel ?? "in_app", kind: input.kind,
      message_key: input.message_key, payload: input.payload ?? {},
      status: "queued_stub", delivery: "stub_no_send", sent_at: null,
      dedupe_key: dedupe, created_at: this.now().toISOString(),
    };
    this.items.push(n); this.byDedupe.set(`${input.user_id}:${dedupe}`, n);
    return { notification: n, deduplicated: false };
  }
  listForUser(userId: string): Notification[] {
    return this.items.filter((n) => n.user_id === userId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  get(id: string): Notification {
    const n = this.items.find((x) => x.id === id);
    if (!n) throw notFound();
    return n;
  }
}
export const publicNotification = (n: Notification): object => {
  const { dedupe_key: _dk, ...rest } = n;
  return { ...rest };
};
