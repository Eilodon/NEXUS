/**
 * NEXUS Tool Runtime Utilities — ported from Fortuna
 *
 * Three patterns from Fortuna combined into one module:
 *
 * 1. Serial execution queue — prevents interleaved state mutations.
 *    In NEXUS this matters especially for Trust Bridge state (audit log,
 *    autonomy level changes) which must be consistent.
 *
 * 2. Idempotency — critical for order tools. If Claude retries a trade
 *    because of a timeout, the duplicate must return the cached result
 *    instead of placing a second live order.
 *    SQLite-backed for persistence across MCP reconnects.
 *
 * 3. normalizeToolResult — enriches every tool response with structuredContent
 *    including NEXUS-specific context: current regime, trust bridge decision,
 *    LLM cost used. Makes Claude's reasoning about NEXUS state much richer.
 */

import { getDatabase } from "@nexus/toolkit";

// ─── 1. Serial Execution Queue ────────────────────────────────────────────────

let _queue: Promise<void> = Promise.resolve();

export function enqueue<T>(run: () => Promise<T>): Promise<T> {
  const result = _queue.then(run, run);
  _queue = result.then(() => undefined, () => undefined);
  return result;
}

// ─── 2. Idempotency ──────────────────────────────────────────────────────────

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24h

function ensureIdempotencyTable(): void {
  getDatabase().exec(`
    CREATE TABLE IF NOT EXISTS idempotency_cache (
      request_id  TEXT PRIMARY KEY,
      tenant_id   TEXT NOT NULL,
      tool_name   TEXT NOT NULL,
      response    TEXT NOT NULL,
      created_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_idem_tenant
      ON idempotency_cache(tenant_id, created_at);
  `);
}

export function getCachedResponse(
  requestId: string,
  tenantId: string
): { content: Array<{ type: "text"; text: string }> } | null {
  try {
    ensureIdempotencyTable();
    const cutoff = Date.now() - IDEMPOTENCY_TTL_MS;
    const row = getDatabase()
      .prepare("SELECT response FROM idempotency_cache WHERE request_id=? AND tenant_id=? AND created_at>?")
      .get(requestId, tenantId, cutoff) as { response: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.response);
  } catch {
    return null;
  }
}

export function cacheResponse(
  requestId: string,
  tenantId: string,
  toolName: string,
  response: { content: Array<{ type: "text"; text: string }> }
): void {
  try {
    ensureIdempotencyTable();
    // Prune expired entries on every write (lazy cleanup)
    getDatabase()
      .prepare("DELETE FROM idempotency_cache WHERE created_at < ?")
      .run(Date.now() - IDEMPOTENCY_TTL_MS);

    getDatabase()
      .prepare(`
        INSERT OR REPLACE INTO idempotency_cache (request_id, tenant_id, tool_name, response, created_at)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(requestId, tenantId, toolName, JSON.stringify(response), Date.now());
  } catch {
    // Best-effort — never fail an order because idempotency cache write failed
  }
}

// ─── 3. Regime-aware normalizeToolResult ─────────────────────────────────────

export interface NexusToolMeta {
  toolName: string;
  regime?: string;
  regimeConfidence?: number;
  bridgeDecision?: "approved" | "blocked" | "pending_confirm";
  llmCostUsd?: number;
  latencyMs?: number;
}

/**
 * Enrich every tool response with structuredContent.
 * NEXUS-specific: includes regime context + bridge decision in every response.
 * AI agents use structuredContent to make better next-tool decisions.
 */
export function normalizeToolResult(
  result: { content: Array<{ type: string; text: string }>; isError?: true },
  meta: NexusToolMeta
): typeof result & { structuredContent?: Record<string, unknown> } {
  if (result.isError) return result;

  const text = result.content.filter(i => i.type === "text").map(i => i.text).join("\n\n");

  // Build rich title from context
  let title = meta.toolName.replace("nexus_", "").replace(/_/g, " ");
  let summary = `${meta.toolName} completed.`;

  try {
    const parsed = JSON.parse(text);
    if (parsed.regime) title = `${parsed.regime.toUpperCase()} — ${title}`;
    else if (parsed.strategyName) title = `${parsed.strategyName}`;
    if (parsed.decision?.decisionReason) summary = parsed.decision.decisionReason;
    else if (parsed.message) summary = String(parsed.message);
  } catch { /* non-JSON */ }

  // Suggest next actions based on tool name — helps agent workflow
  const nextActions = _getNextActions(meta.toolName, meta.bridgeDecision);

  return {
    ...result,
    structuredContent: {
      title,
      summary,
      regime: meta.regime,
      regime_confidence: meta.regimeConfidence,
      bridge_decision: meta.bridgeDecision,
      llm_cost_usd: meta.llmCostUsd,
      latency_ms: meta.latencyMs,
      next_actions: nextActions,
      payload: { text },
    },
  };
}

function _getNextActions(toolName: string, bridgeDecision?: string): string[] {
  if (toolName === "nexus_get_regime") return ["nexus_recommend_strategy", "nexus_propose_trade"];
  if (toolName === "nexus_recommend_strategy") return ["nexus_propose_trade", "nexus_run_backtest"];
  if (toolName === "nexus_propose_trade") {
    if (bridgeDecision === "pending_confirm") return ["nexus_approve_trade", "nexus_reject_trade"];
    if (bridgeDecision === "blocked") return ["nexus_get_regime", "nexus_get_audit"];
    return ["nexus_get_positions", "nexus_get_audit"];
  }
  if (toolName === "nexus_approve_trade") return ["nexus_get_positions", "nexus_get_audit"];
  if (toolName === "nexus_connect_exchange") return ["nexus_get_regime", "nexus_get_account"];
  return [];
}
