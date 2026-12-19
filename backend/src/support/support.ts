// Support tickets: data model + endpoints. Human hours 07:00-22:00 WAT
// (Ahmed); automated tracker/refunds run 24/7 elsewhere. Replies queue a
// notification outbox stub — nothing is sent.
import { ApiError, badRequest, notFound } from "../errors.ts";
import type { Now } from "../ledger/ledger.ts";
import type { NotificationOutbox } from "../notifications/notifications.ts";

export type TicketStatus = "open" | "pending_user" | "pending_support" | "resolved" | "closed";
export interface TicketMessage {
  id: string; ticket_id: string; author_user_id: string;
  author_role: string; body: string; created_at: string;
}
export interface Ticket {
  id: string; user_id: string; subject: string; category: string;
  order_id: string | null; status: TicketStatus;
  messages: TicketMessage[]; created_at: string; updated_at: string;
}

const CATEGORIES = ["order", "refund", "wallet", "account", "family", "other", "general"];

export class SupportService {
  tickets = new Map<string, Ticket>();
  private now: Now;
  private notifications?: NotificationOutbox;
  private orderOwnedBy: ((orderId: string, userId: string) => boolean) | null;
  constructor(
    now: Now = () => new Date(),
    notifications?: NotificationOutbox,
    orderOwnedBy?: (orderId: string, userId: string) => boolean,
  ) {
    this.now = now; this.notifications = notifications;
    this.orderOwnedBy = orderOwnedBy ?? null;
  }
  create(userId: string, input: {
    subject?: string; body?: string; category?: string; order_id?: string;
  }): Ticket {
    const subject = (input.subject ?? "").trim().slice(0, 120);
    const body = (input.body ?? "").trim().slice(0, 4000);
    if (!subject || !body) throw badRequest("SUBJECT_AND_BODY_REQUIRED");
    if (input.category !== undefined && !CATEGORIES.includes(input.category)) {
      throw badRequest("CATEGORY_INVALID");
    }
    const category = input.category === "general" ? "other" : (input.category ?? "other");
    if (input.order_id && this.orderOwnedBy && !this.orderOwnedBy(input.order_id, userId)) {
      throw badRequest("ORDER_INVALID");
    }
    const at = this.now().toISOString();
    const ticket: Ticket = {
      id: crypto.randomUUID(), user_id: userId, subject, category,
      order_id: input.order_id ?? null, status: "open",
      messages: [], created_at: at, updated_at: at,
    };
    ticket.messages.push(this.msg(ticket, userId, "customer", body));
    this.tickets.set(ticket.id, ticket);
    return ticket;
  }
  private msg(ticket: Ticket, authorId: string, role: string, body: string): TicketMessage {
    return {
      id: crypto.randomUUID(), ticket_id: ticket.id, author_user_id: authorId,
      author_role: role, body, created_at: this.now().toISOString(),
    };
  }
  getForUser(userId: string, id: string, isStaff = false): Ticket {
    const t = this.tickets.get(id);
    if (!t || (!isStaff && t.user_id !== userId)) throw notFound();
    return t;
  }
  listForUser(userId: string): Ticket[] {
    return [...this.tickets.values()].filter((t) => t.user_id === userId)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }
  listAll(status?: string): Ticket[] {
    if (status !== undefined
      && !["open", "pending_user", "pending_support", "resolved", "closed"].includes(status)) {
      throw badRequest("STATUS_INVALID");
    }
    return [...this.tickets.values()]
      .filter((t) => !status || t.status === status)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }
  reply(userId: string, role: string, id: string, bodyRaw?: string): Ticket {
    const isStaff = ["admin", "owner", "support"].includes(role);
    const ticket = this.getForUser(userId, id, isStaff);
    if (ticket.status === "closed") {
      throw new ApiError(409, "TICKET_CLOSED", "error.invalid_transition");
    }
    const body = (bodyRaw ?? "").trim().slice(0, 4000);
    if (!body) throw badRequest("BODY_REQUIRED");
    ticket.messages.push(this.msg(ticket, userId, isStaff ? role : "customer", body));
    ticket.status = isStaff ? "pending_user" : "pending_support";
    ticket.updated_at = this.now().toISOString();
    if (isStaff) {
      this.notifications?.enqueue({
        user_id: ticket.user_id, kind: "support_reply",
        message_key: "support.reply", payload: { ticket_id: ticket.id },
        dedupe_key: `support_reply:${ticket.messages.at(-1)?.id}`,
      });
    }
    return ticket;
  }
  setStatus(userId: string, role: string, id: string, status?: string): Ticket {
    const isStaff = ["admin", "owner", "support"].includes(role);
    const ticket = this.getForUser(userId, id, isStaff);
    if (!["open", "pending_user", "pending_support", "resolved", "closed"].includes(status ?? "")) {
      throw badRequest("STATUS_INVALID");
    }
    // Customers may close/resolve their own; reopening a closed ticket is staff-only.
    if (!isStaff && !["resolved", "closed"].includes(status as string)) {
      throw new ApiError(403, "FORBIDDEN", "error.forbidden");
    }
    if (ticket.status === "closed" && status !== "closed" && !isStaff) {
      throw new ApiError(403, "FORBIDDEN", "error.forbidden");
    }
    ticket.status = status as TicketStatus;
    ticket.updated_at = this.now().toISOString();
    return ticket;
  }
}
export const publicTicket = (t: Ticket): object => ({ ...t, messages: [...t.messages] });
