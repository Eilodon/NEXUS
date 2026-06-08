import { randomBytes } from "crypto";

/**
 * NEXUS Capability Contract — Tool Policy + Scope-Based Access Control
 * =====================================================================
 * Ported from Fortuna Sprint 5 capability_contract.ts.
 *
 * Sprint 10 adds: 3-tier scope model for API key access control.
 * Previously: single X-API-Key = full access including emergency stop.
 * Now:
 *   nexus:read  → market data + portfolio (read-only, no trades, no credentials)
 *   nexus:trade → all toolsets except admin/keyvault (full trading access)
 *   nexus:admin → all toolsets including emergency stop, DEK rotation (operator)
 *
 * Use case: give trading bot a nexus:trade key, give monitoring dashboard
 * a nexus:read key, keep nexus:admin key in secure vault (humans only).
 *
 * Implementation: scope is embedded in the API key itself via prefix:
 *   nexus_read_<random>   → nexus:read scope
 *   nexus_trade_<random>  → nexus:trade scope
 *   nexus_admin_<random>  → nexus:admin scope
 * Prefix parsing is constant-time (string split) — no DB lookup needed.
 */

export type NexusToolset =
  | "market_data"
  | "portfolio"
  | "execution"
  | "autonomy_control"
  | "credentials"
  | "keyvault"
  | "admin";

export type NexusScope = "nexus:read" | "nexus:trade" | "nexus:admin";

// ─── Toolset → Tool mapping ───────────────────────────────────────────────────

export const NEXUS_TOOLSETS: Record<NexusToolset, string[]> = {
  market_data: [
    "nexus_get_regime",
    "nexus_get_regime_history",
    "nexus_recommend_strategy",
    "nexus_list_strategies",
    "nexus_run_backtest",
  ],
  portfolio: [
    "nexus_get_account",
    "nexus_get_positions",
    "nexus_cost_report",
    "nexus_connected_exchanges",
  ],
  execution: [
    "nexus_propose_trade",
    "nexus_approve_trade",
    "nexus_reject_trade",
  ],
  autonomy_control: [
    "nexus_set_autonomy",
  ],
  credentials: [
    "nexus_connect_exchange",
    "nexus_disconnect_exchange",
  ],
  keyvault: [
    "nexus_erase_credentials",
  ],
  admin: [
    "nexus_emergency_stop",
    "nexus_get_audit",
    "nexus_update_risk",
  ],
};

// ─── Scope → allowed toolsets ─────────────────────────────────────────────────

/**
 * Which toolsets each scope grants access to.
 *
 * nexus:read  — safe for monitoring dashboards, third-party data consumers
 * nexus:trade — safe for trading bots, AI agents with bounded autonomy
 * nexus:admin — for human operators only; includes emergency stop + DEK rotation
 */
export const TOOLSET_SCOPE_MAP: Record<NexusToolset, NexusScope[]> = {
  market_data:     ["nexus:read", "nexus:trade", "nexus:admin"],
  portfolio:       ["nexus:read", "nexus:trade", "nexus:admin"],
  execution:       ["nexus:trade", "nexus:admin"],
  autonomy_control:["nexus:trade", "nexus:admin"],
  credentials:     ["nexus:trade", "nexus:admin"],
  keyvault:        ["nexus:admin"],
  admin:           ["nexus:admin"],
};

// ─── SAFE_MODE_BLOCKED (tools blocked when safe_mode=true) ───────────────────

export const SAFE_MODE_BLOCKED_TOOLS = new Set<string>([
  "nexus_propose_trade",
  "nexus_approve_trade",
  "nexus_set_autonomy",
  "nexus_connect_exchange",
  "nexus_disconnect_exchange",
  "nexus_emergency_stop",
  "nexus_erase_credentials",
  "nexus_update_risk",
]);

// ─── API key scope parsing ────────────────────────────────────────────────────

/**
 * Parse the scope from a NEXUS API key prefix.
 * Key format: nexus_<scope>_<random>
 *   nexus_read_abc123   → nexus:read
 *   nexus_trade_xyz789  → nexus:trade
 *   nexus_admin_def456  → nexus:admin
 *   (anything else)     → null (invalid)
 */
export function parseScopeFromApiKey(apiKey: string): NexusScope | null {
  if (!apiKey.startsWith("nexus_")) return null;
  const parts = apiKey.split("_");
  if (parts.length < 3) return null; // must be nexus_<scope>_<random>
  const scopePart = parts[1];
  const scopeMap: Record<string, NexusScope> = {
    read:  "nexus:read",
    trade: "nexus:trade",
    admin: "nexus:admin",
  };
  return scopeMap[scopePart] ?? null;
}

/**
 * Generate a new scoped API key for a given scope.
 * The key embeds its own scope — no DB lookup required at auth time.
 */
export function generateScopedApiKey(scope: NexusScope): string {
  const scopePrefix = scope.split(":")[1]; // "read" | "trade" | "admin"
  const random = randomBytes(16).toString("hex");
  return `nexus_${scopePrefix}_${random}`;
}

// ─── Scope enforcement ────────────────────────────────────────────────────────

/**
 * Check if the given scope grants access to a toolset.
 */
export function isScopeAllowed(toolset: NexusToolset, callerScope: NexusScope | null): boolean {
  if (!callerScope) return false;
  return (TOOLSET_SCOPE_MAP[toolset] as NexusScope[]).includes(callerScope);
}

/**
 * Get the toolset a tool belongs to, and check if the scope grants access.
 */
export function isToolAllowedForScope(toolName: string, callerScope: NexusScope | null): boolean {
  if (!callerScope) return false;
  // Admin scope has full access
  if (callerScope === "nexus:admin") return true;

  for (const [toolset, tools] of Object.entries(NEXUS_TOOLSETS)) {
    if (tools.includes(toolName)) {
      return isScopeAllowed(toolset as NexusToolset, callerScope);
    }
  }
  return false; // unknown tool — deny by default
}

/**
 * Filter enabled toolsets to those the caller's scope permits.
 */
export function filterToolsetsByScope(
  toolsets: NexusToolset[],
  callerScope: NexusScope | null
): NexusToolset[] {
  return toolsets.filter(ts => isScopeAllowed(ts, callerScope));
}

// ─── Capability policy (per-tool metadata) ────────────────────────────────────

export interface NexusToolPolicy {
  toolset: NexusToolset;
  safe_mode_blocked: boolean;
  minScope: NexusScope;
  description?: string;
}

// Build tool → policy map from toolsets and scope map
const TOOL_POLICY_MAP = new Map<string, NexusToolPolicy>();

for (const [toolset, tools] of Object.entries(NEXUS_TOOLSETS) as [NexusToolset, string[]][]) {
  // Minimum scope needed = the most restrictive scope that grants access
  const allowedScopes = TOOLSET_SCOPE_MAP[toolset] as NexusScope[];
  const minScope: NexusScope = allowedScopes.includes("nexus:read")
    ? "nexus:read"
    : allowedScopes.includes("nexus:trade")
    ? "nexus:trade"
    : "nexus:admin";

  for (const tool of tools) {
    TOOL_POLICY_MAP.set(tool, {
      toolset,
      safe_mode_blocked: SAFE_MODE_BLOCKED_TOOLS.has(tool),
      minScope,
    });
  }
}

export function getToolPolicy(toolName: string): NexusToolPolicy | null {
  return TOOL_POLICY_MAP.get(toolName) ?? null;
}

export function getAllToolsets(): NexusToolset[] {
  return Object.keys(NEXUS_TOOLSETS) as NexusToolset[];
}
