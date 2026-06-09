/**
 * NEXUS Structured Error System — ported from Fortuna
 *
 * Key insight: MCP tools should return { isError: true, content: [...] }
 * instead of throwing. Throwing causes protocol-level failures that AI agents
 * cannot parse or recover from gracefully.
 *
 * NEXUS-specific error codes cover both Fortuna's execution errors
 * AND NEXUS's unique layers: regime gate, strategy mismatch, bridge blocks.
 */

export type NexusErrorCode =
  // Regime layer
  | "REGIME_FETCH_FAILED"
  | "REGIME_CONFIDENCE_TOO_LOW"
  | "REGIME_EXECUTION_PAUSED"
  | "REGIME_NOT_ALLOWED"
  // Strategy layer
  | "STRATEGY_NOT_FOUND"
  | "STRATEGY_SUITABILITY_TOO_LOW"
  | "NO_STRATEGY_AVAILABLE"
  // Bridge layer
  | "BRIDGE_BLOCKED"
  | "BRIDGE_DAILY_LOSS_LIMIT"
  | "BRIDGE_DAILY_ORDER_LIMIT"
  | "BRIDGE_ORDER_SIZE_EXCEEDED"
  | "BRIDGE_POSITION_PCT_EXCEEDED"
  | "BRIDGE_EMERGENCY_PAUSE"
  | "BRIDGE_PROPOSAL_EXPIRED"
  // Autonomy layer
  | "AUTONOMY_LEVEL_BLOCKED"
  | "REQUIRES_HUMAN_CONFIRM"
  // Exchange layer
  | "EXCHANGE_NOT_CONNECTED"
  | "EXCHANGE_ADAPTER_ERROR"
  | "EXCHANGE_UNKNOWN"
  // LLM Router
  | "LLM_ALL_MODELS_FAILED"
  | "LLM_COST_LIMIT_EXCEEDED"
  | "LLM_OUTPUT_INVALID"
  // Input / security
  | "PROMPT_INJECTION_DETECTED"
  | "INPUT_TOO_LONG"
  | "INPUT_TOO_DEEP"
  | "INPUT_ARRAY_TOO_LARGE"
  | "INVALID_ARGUMENT"
  // Execution
  | "ORDER_QUANTITY_ZERO"
  | "DUPLICATE_REQUEST"
  // Rate / quota
  | "RATE_LIMIT_EXCEEDED"
  // Safety
  | "EMERGENCY_STOP_ACTIVE"
  // Auth
  | "UNAUTHORIZED"
  // Generic
  | "UNKNOWN_ERROR";

export class NexusError extends Error {
  readonly code: NexusErrorCode;
  readonly context?: Record<string, unknown>;
  readonly retryable: boolean;

  constructor(
    code: NexusErrorCode,
    message: string,
    options?: { context?: Record<string, unknown>; retryable?: boolean }
  ) {
    super(message);
    this.name = "NexusError";
    this.code = code;
    this.context = options?.context;
    this.retryable = options?.retryable ?? false;
  }
}

/**
 * MCP-compliant tool error response.
 * Returns { isError: true } so AI agents can inspect the code programmatically.
 */
export function toolError(
  code: NexusErrorCode,
  message: string,
  context?: Record<string, unknown>
): { content: Array<{ type: "text"; text: string }>; isError: true } {
  return {
    isError: true,
    content: [{
      type: "text",
      text: JSON.stringify({
        error: true,
        code,
        message,
        retryable: RETRYABLE_CODES.has(code),
        ...(context ?? {}),
      }),
    }],
  };
}

/** Convert BridgeDecision blockers into a structured toolError. */
export function bridgeBlockedError(
  blockers: string[],
  regimeGated: boolean,
  regime?: string
): ReturnType<typeof toolError> {
  const code: NexusErrorCode = regimeGated ? "REGIME_NOT_ALLOWED" : "BRIDGE_BLOCKED";
  return toolError(code, blockers[0] ?? "Trade blocked by Trust Bridge", {
    blockers,
    regime,
    hint: regimeGated
      ? "Current regime is not in your allowedRegimes list. Adjust riskLimits or wait for regime change."
      : "Check bridge audit log for full blocker details: nexus_get_audit",
  });
}

export function toNexusError(error: unknown): NexusError {
  if (error instanceof NexusError) return error;
  if (error instanceof Error) {
    return new NexusError("UNKNOWN_ERROR", error.message);
  }
  return new NexusError("UNKNOWN_ERROR", String(error));
}

const RETRYABLE_CODES = new Set<NexusErrorCode>([
  "REGIME_FETCH_FAILED",
  "LLM_ALL_MODELS_FAILED",
  "EXCHANGE_ADAPTER_ERROR",
  "RATE_LIMIT_EXCEEDED",
]);
