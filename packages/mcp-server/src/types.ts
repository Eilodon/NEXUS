/**
 * NEXUS Shared Types
 * ===================
 * Shared TypeScript types across all NEXUS packages.
 */

// ─── Regime Types (mirror Python detector) ───────────────────────────────────

export type Regime =
  | "trending_up"
  | "trending_down"
  | "ranging"
  | "high_volatility"
  | "low_volatility"
  | "transitioning"
  | "unknown";

export interface RegimeSignals {
  adx: number;
  di_plus: number;
  di_minus: number;
  ema_slope: number;
  price_vs_ema200: number;
  atr_ratio: number;
  bb_width: number;
  bb_width_ratio: number;
  rsi: number;
  macd_hist: number;
  volume_ratio: number;
}

export interface RegimeResult {
  regime: Regime;
  confidence: number;
  signals: RegimeSignals;
  primary_signal: string;
  supporting_signals: string[];
  conflicting_signals: string[];
  strategy_filter: string[];
  risk_multiplier: number;
  should_pause_execution: boolean;
  pause_reason?: string;
  is_tradeable: boolean;
}

// ─── LLM Router Types ─────────────────────────────────────────────────────────

export interface LLMMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

export interface LLMResponse {
  content: string;
  usage: TokenUsage;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface RouterConfig {
  preferCheapModels: boolean;
  maxMonthlyBudgetUsd?: number;
  fallbackToFast?: boolean;
}

export interface RoutingDecision {
  tier: "fast" | "smart" | "power";
  reason: string;
  estimatedCostUsd: number;
}

// ─── Exchange Types ────────────────────────────────────────────────────────────

export type Exchange = "binance" | "kraken" | "alpaca";
export type OrderSide = "buy" | "sell";
export type OrderType = "market" | "limit";

export interface OrderRequest {
  exchange: Exchange;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  quantity: number;
  price?: number;
  stopLoss?: number;
  takeProfit?: number;
  clientOrderId?: string;
}

export interface OrderResult {
  orderId: string;
  exchange: Exchange;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  quantity: number;
  price: number;
  status: "open" | "filled" | "partial" | "cancelled";
  createdAt: number;
}
