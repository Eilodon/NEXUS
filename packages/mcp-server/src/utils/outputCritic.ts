/**
 * NEXUS OutputCritic — LLM Output Validation Layer
 * ==================================================
 * Ported from Fortuna Sprint 5 output_critic pattern.
 *
 * Problem: NEXUS LLM Router feeds output directly to Trust Bridge.
 * If the LLM hallucinates:
 *   "confidence": NaN         → risk_multiplier * NaN = NaN → position sizing broken
 *   "quantity": Infinity      → Trust Bridge allows infinite size order
 *   "regime": ""              → empty string breaks regime gate lookup
 *   "{"                       → incomplete JSON → JSON.parse throws unhandled
 *
 * OutputCritic runs BEFORE Trust Bridge evaluation — pure string/number
 * operations, zero external calls, <1ms overhead per call.
 *
 * Design philosophy: fail loud, fail fast, fail structured.
 * A rejected LLM output returns a toolError with code LLM_OUTPUT_INVALID
 * so the caller can retry with a different model tier.
 */

import { toolError } from "./errors.js";

export interface CriticResult {
  valid: boolean;
  issues: string[];
  sanitized?: Record<string, unknown>;
}

// ─── Core validation helpers ─────────────────────────────────────────────────

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && isFinite(v) && !isNaN(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function sanitizeNumber(v: unknown, fallback: number, min?: number, max?: number): number {
  if (!isFiniteNumber(v)) return fallback;
  if (min !== undefined && v < min) return min;
  if (max !== undefined && v > max) return max;
  return v;
}

// ─── Domain-specific validators ───────────────────────────────────────────────

/**
 * Validate LLM-generated regime detection output before Trust Bridge consumes it.
 * Regime decisions drive position sizing — a NaN confidence score would propagate
 * through risk_multiplier calculations and produce garbage trade sizes.
 */
export function validateRegimeOutput(raw: unknown): CriticResult {
  const issues: string[] = [];

  if (raw === null || raw === undefined) {
    return { valid: false, issues: ["Regime output is null or undefined"] };
  }
  if (typeof raw !== "object") {
    return { valid: false, issues: [`Regime output must be an object, got ${typeof raw}`] };
  }

  const obj = raw as Record<string, unknown>;

  // Required string fields
  for (const field of ["regime", "primary_signal"] as const) {
    if (!isNonEmptyString(obj[field])) {
      issues.push(`${field} is missing or empty string (got: ${JSON.stringify(obj[field])})`);
    }
  }

  // Confidence: must be [0, 1]
  if (!isFiniteNumber(obj.confidence)) {
    issues.push(`confidence is not a finite number (got: ${obj.confidence})`);
  } else if ((obj.confidence as number) < 0 || (obj.confidence as number) > 1) {
    issues.push(`confidence out of range [0,1]: ${obj.confidence}`);
  }

  // risk_multiplier: must be (0, 10]
  if (obj.risk_multiplier !== undefined) {
    if (!isFiniteNumber(obj.risk_multiplier)) {
      issues.push(`risk_multiplier is not finite (got: ${obj.risk_multiplier})`);
    } else if ((obj.risk_multiplier as number) <= 0 || (obj.risk_multiplier as number) > 10) {
      issues.push(`risk_multiplier out of range (0, 10]: ${obj.risk_multiplier}`);
    }
  }

  // Arrays must be arrays
  for (const field of ["supporting_signals", "conflicting_signals", "strategy_filter"] as const) {
    if (obj[field] !== undefined && !Array.isArray(obj[field])) {
      issues.push(`${field} must be an array (got: ${typeof obj[field]})`);
    }
  }

  if (issues.length > 0) {
    return { valid: false, issues };
  }

  // Sanitize — clamp values to safe ranges even if they passed validation
  const sanitized: Record<string, unknown> = {
    ...obj,
    confidence: sanitizeNumber(obj.confidence, 0.5, 0, 1),
    risk_multiplier: sanitizeNumber(obj.risk_multiplier ?? 1.0, 1.0, 0.1, 3.0),
    supporting_signals: Array.isArray(obj.supporting_signals) ? obj.supporting_signals : [],
    conflicting_signals: Array.isArray(obj.conflicting_signals) ? obj.conflicting_signals : [],
    strategy_filter: Array.isArray(obj.strategy_filter) ? obj.strategy_filter : [],
  };

  return { valid: true, issues: [], sanitized };
}

/**
 * Validate LLM-generated trade proposal parameters before pipeline execution.
 * A NaN quantity or Infinity price would bypass Trust Bridge math checks
 * and potentially create orders with invalid parameters on the exchange.
 */
export function validateTradeOutput(raw: unknown): CriticResult {
  const issues: string[] = [];

  if (!raw || typeof raw !== "object") {
    return { valid: false, issues: ["Trade output must be a non-null object"] };
  }

  const obj = raw as Record<string, unknown>;

  // Quantity: must be finite positive number
  if (!isFiniteNumber(obj.quantity) || (obj.quantity as number) <= 0) {
    issues.push(`quantity must be a finite positive number (got: ${obj.quantity})`);
  }

  // Price: if present, must be finite positive
  if (obj.price !== undefined) {
    if (!isFiniteNumber(obj.price) || (obj.price as number) <= 0) {
      issues.push(`price must be a finite positive number (got: ${obj.price})`);
    }
  }

  // Side: must be "buy" or "sell"
  if (!["buy", "sell"].includes(obj.side as string)) {
    issues.push(`side must be "buy" or "sell" (got: ${JSON.stringify(obj.side)})`);
  }

  // Symbol: non-empty string
  if (!isNonEmptyString(obj.symbol)) {
    issues.push(`symbol must be a non-empty string (got: ${JSON.stringify(obj.symbol)})`);
  }

  if (issues.length > 0) {
    return { valid: false, issues };
  }

  // Sanitize — cap quantity to realistic bounds (max 1M units — exchange will reject anyway)
  const sanitized: Record<string, unknown> = {
    ...obj,
    quantity: Math.min((obj.quantity as number), 1_000_000),
    price: obj.price ? Math.min((obj.price as number), 1_000_000_000) : undefined,
  };

  return { valid: true, issues: [], sanitized };
}

/**
 * Generic LLM output critic — validates JSON parsability, non-empty,
 * and absence of NaN/Infinity in numeric fields.
 * Use this for analyze_market and other free-form LLM responses.
 */
export function validateLLMOutput(rawText: string, minLength = 10): CriticResult {
  const issues: string[] = [];

  if (!rawText || rawText.trim().length === 0) {
    return { valid: false, issues: ["LLM output is empty"] };
  }

  if (rawText.trim().length < minLength) {
    issues.push(`LLM output is suspiciously short (${rawText.trim().length} chars, min ${minLength})`);
  }

  // Check for common hallucination markers
  const lower = rawText.toLowerCase();
  const hallucinationMarkers = [
    "i cannot", "i'm unable", "i don't have access",
    "as an ai", "i am an ai", "error:", "[error]",
  ];
  for (const marker of hallucinationMarkers) {
    if (lower.includes(marker)) {
      issues.push(`LLM output contains refusal/error marker: "${marker}"`);
      break; // one issue is enough
    }
  }

  // If it looks like JSON, validate it
  const trimmed = rawText.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      // Check for NaN/Infinity in parsed object (JSON.parse converts them to null but still)
      const serialized = JSON.stringify(parsed);
      if (serialized.includes("null") && (trimmed.includes("NaN") || trimmed.includes("Infinity"))) {
        issues.push("LLM JSON output contained NaN or Infinity values (coerced to null)");
      }
    } catch {
      issues.push("LLM output appears to be JSON but failed to parse");
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    sanitized: { text: rawText.trim() },
  };
}

/**
 * Convert a CriticResult failure into an MCP toolError response.
 * Use when you want to surface critic failures back to the AI agent.
 */
export function criticFailureToToolError(
  result: CriticResult,
  context?: string
) {
  return toolError(
    "LLM_OUTPUT_INVALID",
    `LLM output failed validation${context ? ` (${context})` : ""}: ${result.issues.join("; ")}`,
    {
      issues: result.issues,
      hint: "Retry with a higher-tier model (nexus_analyze_market with power tier) or rephrase the request.",
    }
  );
}
