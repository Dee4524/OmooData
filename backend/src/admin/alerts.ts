// Piece 10 (alerts half): Telegram alert STUB.
//
// This never sends anything. There is no bot token, no chat id, and no
// network call in this file or anywhere else for Telegram; config
// refuses TELEGRAM_ALERTS_MODE != "stub". Alerts are queued + logged
// (in-memory store mirroring migration 010's alert_queue table) so the
// admin panel and tests can see exactly what WOULD be sent. Wiring the
// real bot is a later review gate (token handling, chat id, retries).
import type { Now } from "../ledger/ledger.ts";
import type { AuditLog } from "../audit.ts";

export type AlertSeverity = "info" | "warning" | "critical";
export interface QueuedAlert {
  id: string;
  channel: "telegram";
  kind: string; // stuck_orders | needs_review | low_float | reconciliation_mismatch | fraud_hold | manual_test ...
  severity: AlertSeverity;
  message: string;
  payload: Record<string, unknown>;
  status: "queued"; // stub: queued forever, sent_at always null
  delivery: "stub_no_send";
  dedupe_key: string | null;
  created_at: string;
  sent_at: null;
}

export class AlertQueue {
  alerts: QueuedAlert[] = [];
  private now: Now;
  private audit: AuditLog | null;

  constructor(deps: { now?: Now; audit?: AuditLog } = {}) {
    this.now = deps.now ?? (() => new Date());
    this.audit = deps.audit ?? null;
  }

  /**
   * Queue an alert for Telegram (stub: log only). With a dedupe_key,
   * re-queueing the same still-queued alert returns the existing one
   * instead of spamming the queue on every evaluation run.
   */
  enqueue(input: {
    kind: string;
    severity?: AlertSeverity;
    message: string;
    payload?: Record<string, unknown>;
    dedupe_key?: string;
  }): { alert: QueuedAlert; deduplicated: boolean } {
    if (input.dedupe_key) {
      const existing = this.alerts.find(
        (a) => a.dedupe_key === input.dedupe_key && a.status === "queued",
      );
      if (existing) return { alert: existing, deduplicated: true };
    }
    const alert: QueuedAlert = {
      id: crypto.randomUUID(),
      channel: "telegram",
      kind: input.kind,
      severity: input.severity ?? "warning",
      message: input.message,
      payload: input.payload ?? {},
      status: "queued",
      delivery: "stub_no_send",
      dedupe_key: input.dedupe_key ?? null,
      created_at: this.now().toISOString(),
      sent_at: null,
    };
    this.alerts.push(alert);
    this.audit?.log(null, "alert.queued_stub", {
      alert_id: alert.id, kind: alert.kind, severity: alert.severity,
    });
    return { alert, deduplicated: false };
  }

  list(limit = 100): QueuedAlert[] {
    return [...this.alerts]
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit);
  }
}

export function publicAlert(a: QueuedAlert): object {
  return { ...a };
}
