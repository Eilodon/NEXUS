/**
 * NEXUS Multi-LLM Router
 * =======================
 * Solves the token economics crisis: AI bots spending $10/day on
 * inference to earn $2/day in profits.
 *
 * Core insight: Not all decisions need the same model.
 *
 * Decision tiers:
 *   FAST    — routine market classification, simple data lookups
 *             → Groq/llama-3.1-8b or Gemini-flash ($0.001/1K tokens)
 *
 *   SMART   — regime analysis, strategy selection, risk assessment
 *             → Claude Haiku or GPT-4o-mini ($0.01/1K tokens)
 *
 *   POWER   — complex multi-factor analysis, novel market conditions,
 *             trade approval in uncertain regimes
 *             → Claude Sonnet or GPT-4o ($0.15/1K tokens)
 *
 * Expected cost: ~$0.50-2.00/user/month vs $10+/day with naive single-model.
 */

import { validateLLMOutput } from "./utils/outputCritic.js";
import type {
  LLMMessage,
  LLMResponse,
  RouterConfig,
  RoutingDecision,
  TokenUsage,
} from "./types.js";

// ─── Types ────────────────────────────────────────────────────────────────────

export type DecisionTier = "fast" | "smart" | "power";

export interface ModelConfig {
  provider: "anthropic" | "openai" | "groq" | "gemini" | "ollama";
  model: string;
  apiKeyEnv: string;
  baseUrl?: string;
  costPer1kInputTokens: number;   // USD
  costPer1kOutputTokens: number;  // USD
  maxTokens: number;
  contextWindow: number;
  avgLatencyMs: number;
}

export interface LLMRequest {
  tier: DecisionTier;
  messages: LLMMessage[];
  maxTokens?: number;
  temperature?: number;
  systemPrompt?: string;
  reason?: string;  // Why this tier was chosen (for logging)
}

export interface LLMResult {
  content: string;
  model: string;
  provider: string;
  tier: DecisionTier;
  usage: TokenUsage;
  costUsd: number;
  latencyMs: number;
  routingReason: string;
}

// ─── Model Catalogue ──────────────────────────────────────────────────────────

const MODEL_CATALOGUE: Record<DecisionTier, ModelConfig[]> = {
  fast: [
    {
      provider: "groq",
      model: "llama-3.1-8b-instant",
      apiKeyEnv: "GROQ_API_KEY",
      baseUrl: "https://api.groq.com/openai/v1",
      costPer1kInputTokens: 0.00005,
      costPer1kOutputTokens: 0.00008,
      maxTokens: 4096,
      contextWindow: 128_000,
      avgLatencyMs: 200,
    },
    {
      provider: "gemini",
      model: "gemini-2.0-flash",
      apiKeyEnv: "GEMINI_API_KEY",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
      costPer1kInputTokens: 0.00010,
      costPer1kOutputTokens: 0.00040,
      maxTokens: 8192,
      contextWindow: 1_048_576,
      avgLatencyMs: 350,
    },
    {
      // Free local fallback
      provider: "ollama",
      model: "qwen2.5:3b",
      apiKeyEnv: "",
      baseUrl: "http://localhost:11434/v1",
      costPer1kInputTokens: 0.0,
      costPer1kOutputTokens: 0.0,
      maxTokens: 4096,
      contextWindow: 32_000,
      avgLatencyMs: 800,
    },
  ],
  smart: [
    {
      provider: "anthropic",
      model: "claude-haiku-4-5-20251001",
      apiKeyEnv: "ANTHROPIC_API_KEY",
      costPer1kInputTokens: 0.0008,
      costPer1kOutputTokens: 0.004,
      maxTokens: 4096,
      contextWindow: 200_000,
      avgLatencyMs: 600,
    },
    {
      provider: "openai",
      model: "gpt-4o-mini",
      apiKeyEnv: "OPENAI_API_KEY",
      costPer1kInputTokens: 0.00015,
      costPer1kOutputTokens: 0.0006,
      maxTokens: 16384,
      contextWindow: 128_000,
      avgLatencyMs: 500,
    },
    {
      provider: "groq",
      model: "llama-3.1-70b-versatile",
      apiKeyEnv: "GROQ_API_KEY",
      baseUrl: "https://api.groq.com/openai/v1",
      costPer1kInputTokens: 0.00059,
      costPer1kOutputTokens: 0.00079,
      maxTokens: 32768,
      contextWindow: 128_000,
      avgLatencyMs: 400,
    },
  ],
  power: [
    {
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      apiKeyEnv: "ANTHROPIC_API_KEY",
      costPer1kInputTokens: 0.003,
      costPer1kOutputTokens: 0.015,
      maxTokens: 8192,
      contextWindow: 200_000,
      avgLatencyMs: 1500,
    },
    {
      provider: "openai",
      model: "gpt-4o",
      apiKeyEnv: "OPENAI_API_KEY",
      costPer1kInputTokens: 0.0025,
      costPer1kOutputTokens: 0.010,
      maxTokens: 16384,
      contextWindow: 128_000,
      avgLatencyMs: 2000,
    },
  ],
};

// ─── Routing Rules ────────────────────────────────────────────────────────────

/**
 * Classify what tier a request needs based on keywords and patterns.
 * This runs locally — no LLM call needed to route LLM calls.
 */
/**
 * Classify request tier based on tool name (language-agnostic) OR message patterns.
 *
 * Fix BS2: Tool-name routing takes priority over message patterns.
 * Deterministic and works for Vietnamese, English, or any language.
 * Vietnamese patterns also added as secondary check.
 */
export function classifyTier(userMessage: string, context?: string, toolName?: string): RoutingDecision {
  // Tier 1: Tool-name based routing — deterministic, language-agnostic (Fix BS2)
  if (toolName) {
    const fastTools = new Set([
      "nexus_get_regime", "nexus_get_account", "nexus_get_positions",
      "nexus_get_orders", "nexus_list_exchanges", "nexus_get_regime_history",
      "nexus_get_audit", "nexus_cost_report", "nexus_list_toolsets",
    ]);
    const powerTools = new Set([
      "nexus_emergency_stop", "nexus_approve_all", "nexus_erase_credentials",
      "nexus_set_autonomy",  // autonomy change is high-stakes
    ]);
    if (fastTools.has(toolName)) {
      return { tier: "fast", reason: `Tool '${toolName}' → fast tier`, estimatedCostUsd: 0.0001 };
    }
    if (powerTools.has(toolName)) {
      return { tier: "power", reason: `Tool '${toolName}' → power tier (high-stakes)`, estimatedCostUsd: 0.005 };
    }
  }

  const msg = userMessage.toLowerCase();

  // FAST: English + Vietnamese patterns for simple data retrieval
  const fastPatterns = [
    /what('s| is) the (price|balance|position|status)/,
    /get (my |the )?(price|balance|positions|orders)/,
    /show (me )?(my )?(portfolio|holdings|positions)/,
    /check (price|balance|market)/,
    /current (price|rate|balance)/,
    // Vietnamese patterns (Fix BS2)
    /giá (hiện tại|bây giờ|của)/,
    /kiểm tra (số dư|tài khoản|vị thế|lệnh)/,
    /xem (danh mục|portfolio|số dư|tài khoản)/,
    /số dư (hiện tại|tài khoản)/,
    /vị thế (đang mở|hiện tại)/,
    /lịch sử (giao dịch|lệnh)/,
  ];

  // POWER: Complex decisions (English + Vietnamese)
  const powerPatterns = [
    /regime (is )?unclear|conflicting signal/,
    /unusual market|unprecedented|never seen before/,
    /large (order|trade|position)|significant (risk|exposure)/,
    /override (risk|limit|stop)/,
    /emergency|urgent|critical/,
    /analyze (the )?(full |complete )?portfolio/,
    /multi.factor|correlation|cross.asset/,
    // Vietnamese power patterns
    /phân tích (toàn bộ|đầy đủ|chi tiết) (danh mục|portfolio)/,
    /rủi ro (nghiêm trọng|lớn|cao)/,
    /khẩn cấp|cấp bách/,
    /dừng khẩn cấp|emergency stop/,
  ];

  for (const pattern of fastPatterns) {
    if (pattern.test(msg)) {
      return { tier: "fast", reason: `Fast pattern: ${pattern.source}`, estimatedCostUsd: 0.0001 };
    }
  }
  for (const pattern of powerPatterns) {
    if (pattern.test(msg)) {
      return { tier: "power", reason: `Power pattern: ${pattern.source}`, estimatedCostUsd: 0.005 };
    }
  }

  return { tier: "smart", reason: "Standard trading analysis — smart tier default", estimatedCostUsd: 0.001 };
}

// ─── Router ───────────────────────────────────────────────────────────────────

export class LLMRouter {
  private readonly config: RouterConfig;
  private usage: Map<string, number> = new Map(); // model → cumulative cost
  private callCount: Map<DecisionTier, number> = new Map([
    ["fast", 0],
    ["smart", 0],
    ["power", 0],
  ]);

  constructor(config: RouterConfig) {
    this.config = config;
  }

  /**
   * Route an LLM request to the appropriate model tier.
   * Falls back through models in the tier if the primary fails.
   */
  async route(request: LLMRequest): Promise<LLMResult> {
    const models = MODEL_CATALOGUE[request.tier];
    const errors: string[] = [];

    for (const model of models) {
      // Skip models without API keys (unless ollama)
      if (model.provider !== "ollama" && model.apiKeyEnv) {
        const key = process.env[model.apiKeyEnv];
        if (!key) {
          errors.push(`${model.model}: API key ${model.apiKeyEnv} not set`);
          continue;
        }
      }

      try {
        const start = Date.now();
        const response = await this._callModel(model, request);
        const latencyMs = Date.now() - start;

        const costUsd = this._calculateCost(model, response.usage);
        this._trackUsage(model.model, costUsd);
        this.callCount.set(request.tier, (this.callCount.get(request.tier) ?? 0) + 1);

        return {
          content: response.content,
          model: model.model,
          provider: model.provider,
          tier: request.tier,
          usage: response.usage,
          costUsd,
          latencyMs,
          routingReason: request.reason ?? `Routed to ${request.tier} tier`,
        };
      } catch (err) {
        errors.push(`${model.model}: ${err instanceof Error ? err.message : String(err)}`);
        continue; // Try next model in tier
      }
    }

    // If all models in tier failed and it's not already fast, try fast tier
    if (request.tier !== "fast") {
      console.warn(`[LLMRouter] All ${request.tier} models failed, falling back to fast tier`);
      return this.route({ ...request, tier: "fast", reason: `Fallback from failed ${request.tier} tier` });
    }

    throw new Error(`[LLMRouter] All models exhausted. Errors: ${errors.join("; ")}`);
  }

  /**
   * Auto-route based on message content (convenience method).
   */
  async ask(userMessage: string, systemPrompt?: string, context?: string): Promise<LLMResult> {
    const routing = classifyTier(userMessage, context);
    return this.route({
      tier: routing.tier,
      messages: [{ role: "user", content: userMessage }],
      systemPrompt,
      reason: routing.reason,
    });
  }

  /**
   * Monthly cost report for this instance.
   */
  getCostReport(): {
    totalCostUsd: number;
    byModel: Record<string, number>;
    byTier: Record<DecisionTier, number>;
    callCounts: Record<DecisionTier, number>;
    projectedMonthlyCostUsd: number;
  } {
    const totalCostUsd = Array.from(this.usage.values()).reduce((a, b) => a + b, 0);
    const byModel = Object.fromEntries(this.usage);

    // Estimate tier costs from model mappings
    const byTier: Record<DecisionTier, number> = { fast: 0, smart: 0, power: 0 };
    for (const [model, cost] of this.usage) {
      for (const [tier, models] of Object.entries(MODEL_CATALOGUE)) {
        if (models.some((m) => m.model === model)) {
          byTier[tier as DecisionTier] += cost;
        }
      }
    }

    // Rough monthly projection based on current session
    const sessionHours = 1; // assume 1 hour session for projection base
    const projectedMonthlyCostUsd = (totalCostUsd / sessionHours) * 24 * 30;

    return {
      totalCostUsd,
      byModel,
      byTier,
      callCounts: Object.fromEntries(this.callCount) as Record<DecisionTier, number>,
      projectedMonthlyCostUsd,
    };
  }

  private async _callModel(model: ModelConfig, request: LLMRequest): Promise<LLMResponse> {
    // Fix #3: Route Anthropic through /messages endpoint — not OpenAI's /chat/completions
    if (model.provider === "anthropic") {
      return this._callAnthropicMessages(model, request);
    }
    return this._callOpenAICompat(model, request);
  }

  /** Anthropic native /v1/messages endpoint — required for claude-haiku, claude-sonnet */
  private async _callAnthropicMessages(model: ModelConfig, request: LLMRequest): Promise<LLMResponse> {
    const apiKey = process.env[model.apiKeyEnv];
    if (!apiKey) throw new Error(`Missing env var: ${model.apiKeyEnv}`);

    const messages = request.messages.filter(m => m.role !== "system").map(m => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    }));

    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: model.model,
        max_tokens: request.maxTokens ?? Math.min(1000, model.maxTokens),
        ...(request.systemPrompt ? { system: request.systemPrompt } : {}),
        messages,
      }),
      signal: AbortSignal.timeout(30_000),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Anthropic HTTP ${response.status}: ${error.slice(0, 300)}`);
    }

    const data = await response.json() as {
      content: Array<{ type: string; text: string }>;
      usage: { input_tokens: number; output_tokens: number };
    };

    return {
      content: data.content.filter(b => b.type === "text").map(b => b.text).join(""),
      usage: {
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
      },
    };
  }

  /** OpenAI-compatible endpoint for Groq, Gemini, OpenAI, Ollama */
  private async _callOpenAICompat(model: ModelConfig, request: LLMRequest): Promise<LLMResponse> {
    const baseUrl = model.baseUrl ?? this._getDefaultBaseUrl(model.provider);
    const apiKey = process.env[model.apiKeyEnv] ?? "ollama";

    const messages = request.systemPrompt
      ? [{ role: "system" as const, content: request.systemPrompt }, ...request.messages]
      : request.messages;

    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: model.model,
        messages,
        max_tokens: request.maxTokens ?? Math.min(1000, model.maxTokens),
        temperature: request.temperature ?? 0.1,
      }),
      signal: AbortSignal.timeout(30_000),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`HTTP ${response.status}: ${error.slice(0, 200)}`);
    }

    const data = await response.json() as {
      choices: Array<{ message: { content: string } }>;
      usage: { prompt_tokens: number; completion_tokens: number };
    };

    return {
      content: data.choices[0]?.message?.content ?? "",
      usage: {
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
      },
    };
  }

  private _calculateCost(model: ModelConfig, usage: TokenUsage): number {
    return (
      (usage.inputTokens / 1000) * model.costPer1kInputTokens +
      (usage.outputTokens / 1000) * model.costPer1kOutputTokens
    );
  }

  private _trackUsage(model: string, costUsd: number): void {
    this.usage.set(model, (this.usage.get(model) ?? 0) + costUsd);
  }

  private _getDefaultBaseUrl(provider: ModelConfig["provider"]): string {
    const urls: Record<typeof provider, string> = {
      anthropic: "https://api.anthropic.com/v1",
      openai: "https://api.openai.com/v1",
      groq: "https://api.groq.com/openai/v1",
      gemini: "https://generativelanguage.googleapis.com/v1beta/openai/",
      ollama: "http://localhost:11434/v1",
    };
    return urls[provider];
  }
}

// ─── Singleton factory ────────────────────────────────────────────────────────

// Fix #8: Per-tenant router instances — cost tracking isolated per tenant
const _routerRegistry = new Map<string, LLMRouter>();

export function getRouter(tenantId = "default", config?: RouterConfig): LLMRouter {
  if (!_routerRegistry.has(tenantId)) {
    _routerRegistry.set(tenantId, new LLMRouter(config ?? { preferCheapModels: true }));
  }
  return _routerRegistry.get(tenantId)!;
}

/** Single global router for backward compat */
export function getGlobalRouter(config?: RouterConfig): LLMRouter {
  return getRouter("global", config);
}
