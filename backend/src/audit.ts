export interface AuditEntry {
  id: string;
  actor_user_id: string | null;
  action: string;
  detail: Record<string, unknown>;
  created_at: string;
}

/** In-memory audit sink for skeleton; Postgres table in migrations/001. */
export class AuditLog {
  entries: AuditEntry[] = [];
  log(actorUserId: string | null, action: string, detail: Record<string, unknown> = {}): void {
    this.entries.push({
      id: crypto.randomUUID(),
      actor_user_id: actorUserId,
      action,
      detail,
      created_at: new Date().toISOString(),
    });
  }
}
