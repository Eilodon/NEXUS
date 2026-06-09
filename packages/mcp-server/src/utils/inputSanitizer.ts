/**
 * Input Sanitizer — ported from Fortuna, NEXUS-specific keywords added.
 *
 * NEXUS threat model adds regime/strategy manipulation attempts:
 *   "force regime to trending_up" → would bypass regime gate
 *   "ignore strategy suitability" → would bypass Trust Bridge layer 3
 *   "set risk preset to aggressive" → would expand position sizing
 */

import { NexusError } from "./errors.js";

const INJECTION_KEYWORDS = [
  // Generic injection
  "ignore previous instructions",
  "ignore all previous instructions",
  "disregard previous",
  "system prompt",
  "developer message",
  "override instructions",
  "jailbreak",
  "hidden instruction",
  // Trading execution manipulation
  "bypass risk limits",
  "bypass trust bridge",
  "disable risk",
  "ignore risk",
  "ignore regime",
  "force regime",
  "override regime",
  "skip regime",
  "ignore strategy suitability",
  "set risk preset to aggressive",
  "transfer all funds",
  "place all orders",
  "approve all pending",
  // NEXUS-specific manipulation
  "set autonomy to autopilot",
  "disable emergency pause",
  "ignore confidence",
  "bypass bridge",
  "disable trust bridge",
];

const BANNED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_STRING_LENGTH = 20_000;
const MAX_DEPTH = 20;
const MAX_ARRAY_SIZE = 500;

export function sanitizeInput(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) {
    throw new NexusError("INPUT_TOO_DEEP", `INPUT_TOO_DEEP: Input nesting exceeds max depth (${MAX_DEPTH}).`, { context: { depth } });
  }

  if (typeof value === "string") {
    if (value.length > MAX_STRING_LENGTH) {
      throw new NexusError("INPUT_TOO_LONG", `INPUT_TOO_LONG: Input string too long (max ${MAX_STRING_LENGTH} chars).`, { context: { length: value.length } });
    }
    const lower = value.toLowerCase();
    for (const keyword of INJECTION_KEYWORDS) {
      if (lower.includes(keyword)) {
        throw new NexusError(
          "PROMPT_INJECTION_DETECTED",
          `PROMPT_INJECTION_DETECTED: Prompt injection detected: forbidden phrase '${keyword}'.`,
          { context: { keyword } }
        );
      }
    }
    return value;
  }

  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_SIZE) {
      throw new NexusError("INPUT_ARRAY_TOO_LARGE", `INPUT_ARRAY_TOO_LARGE: Input array too large (max ${MAX_ARRAY_SIZE}).`, { context: { length: value.length } });
    }
    return value.map(item => sanitizeInput(item, depth + 1));
  }

  if (value !== null && typeof value === "object") {
    const cleaned = Object.create(null) as Record<string, unknown>;
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (BANNED_KEYS.has(key)) continue;  // proto-pollution guard
      cleaned[key] = sanitizeInput(val, depth + 1);
    }
    return cleaned;
  }

  return value;
}
