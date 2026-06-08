import { getDatabase } from "./Database.js";
import type { DomainEvent, EventType } from "../types.js";

function newId(): string {
  return `evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function appendEvent(
  type: EventType,
  tenantId: string,
  payload: Record<string, unknown>
): DomainEvent {
  const event: DomainEvent = {
    id: newId(),
    type,
    tenantId,
    payload,
    createdAt: Date.now(),
  };

  getDatabase()
    .prepare(
      "INSERT INTO events (id, type, tenant_id, payload, created_at) VALUES (?, ?, ?, ?, ?)"
    )
    .run(event.id, event.type, event.tenantId, JSON.stringify(event.payload), event.createdAt);

  return event;
}

export function getEvents(
  tenantId: string,
  opts: { type?: EventType; limit?: number; since?: number } = {}
): DomainEvent[] {
  const { type, limit = 100, since = 0 } = opts;
  const rows = type
    ? getDatabase()
        .prepare(
          "SELECT * FROM events WHERE tenant_id = ? AND type = ? AND created_at > ? ORDER BY created_at DESC LIMIT ?"
        )
        .all(tenantId, type, since, limit)
    : getDatabase()
        .prepare(
          "SELECT * FROM events WHERE tenant_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT ?"
        )
        .all(tenantId, since, limit);

  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    type: r.type as EventType,
    tenantId: r.tenant_id as string,
    payload: JSON.parse(r.payload as string),
    createdAt: r.created_at as number,
  }));
}

export function saveSnapshot(
  tenantId: string,
  label: string,
  state: Record<string, unknown>
): string {
  const id = newId();
  getDatabase()
    .prepare(
      "INSERT INTO snapshots (id, tenant_id, label, state_json, created_at) VALUES (?, ?, ?, ?, ?)"
    )
    .run(id, tenantId, label, JSON.stringify(state), Date.now());
  return id;
}

export function getLatestSnapshot(
  tenantId: string
): { id: string; label: string; state: Record<string, unknown>; createdAt: number } | null {
  const row = getDatabase()
    .prepare(
      "SELECT * FROM snapshots WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1"
    )
    .get(tenantId) as Record<string, unknown> | undefined;

  if (!row) return null;
  return {
    id: row.id as string,
    label: row.label as string,
    state: JSON.parse(row.state_json as string),
    createdAt: row.created_at as number,
  };
}
