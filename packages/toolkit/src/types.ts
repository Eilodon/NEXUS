/**
 * @nexus/toolkit — Shared Types
 * Canonical type definitions used across all NEXUS packages.
 */

// ─── Exchange ─────────────────────────────────────────────────────────────────

export type Exchange = "binance" | "kraken" | "alpaca" | "ssi";
export type OrderSide = "buy" | "sell";
export type OrderType = "market" | "limit" | "stop_limit";
export type OrderStatus = "pending" | "open" | "filled" | "partial" | "cancelled" | "rejected";
export type PositionSide = "long" | "short" | "both";

export interface OrderRequest {
  exchange: Exchange;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  quantity: number;
  price?: number;
  stopPrice?: number;
  clientOrderId?: string;
  timeInForce?: "GTC" | "IOC" | "FOK";
  reduceOnly?: boolean;
}

export interface OrderResult {
  orderId: string;
  clientOrderId?: string;
  exchange: Exchange;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  quantity: number;
  filledQuantity: number;
  price: number;
  avgFillPrice?: number;
  status: OrderStatus;
  fee?: number;
  feeCurrency?: string;
  createdAt: number;
  updatedAt: number;
  raw?: unknown;
}

export interface Position {
  exchange: Exchange;
  symbol: string;
  side: PositionSide;
  quantity: number;
  avgEntryPrice: number;
  currentPrice: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  marginUsed?: number;
  leverage?: number;
  updatedAt: number;
}

export interface AccountBalance {
  exchange: Exchange;
  totalUsd: number;
  availableUsd: number;
  usedUsd: number;
  currencies: Record<string, { free: number; used: number; total: number }>;
  updatedAt: number;
}

export interface Ticker {
  exchange: Exchange;
  symbol: string;
  bid: number;
  ask: number;
  last: number;
  volume24h: number;
  priceChange24h: number;
  priceChangePct24h: number;
  high24h: number;
  low24h: number;
  updatedAt: number;
}

export interface OHLCV {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// ─── Credential ───────────────────────────────────────────────────────────────

export interface Credential {
  exchange: Exchange;
  encryptedKey: string;
  encryptedSecret: string;
  createdAt: number;
  label?: string;
  oauthAccessToken?: string;
  oauthRefreshToken?: string;
  oauthTokenExpiry?: number;
}

// ─── Events ───────────────────────────────────────────────────────────────────

export type EventType =
  | "order_placed" | "order_filled" | "order_cancelled"
  | "position_opened" | "position_closed"
  | "regime_changed" | "strategy_switched"
  | "risk_limit_hit" | "emergency_stop"
  | "trade_proposed" | "trade_approved" | "trade_rejected"
  | "autonomy_changed";

export interface DomainEvent {
  id: string;
  type: EventType;
  tenantId: string;
  payload: Record<string, unknown>;
  createdAt: number;
}

// ─── Audit ────────────────────────────────────────────────────────────────────

export interface AuditEntry {
  id: string;
  action: string;
  actor: "ai_agent" | "human" | "system";
  exchange?: Exchange;
  symbol?: string;
  details: Record<string, unknown>;
  result: "approved" | "rejected" | "pending" | "error";
  tenantId: string;
  createdAt: number;
}

// ─── Regime (mirrored from Python detector) ──────────────────────────────────

export type Regime =
  | "trending_up" | "trending_down" | "ranging"
  | "high_volatility" | "low_volatility"
  | "transitioning" | "unknown";

export interface RegimeSignals {
  adx: number; di_plus: number; di_minus: number;
  ema_slope: number; price_vs_ema200: number;
  atr_ratio: number; bb_width: number; bb_width_ratio: number;
  rsi: number; macd_hist: number; volume_ratio: number;
}

export interface RegimeResult {
  symbol: string; exchange: string; timeframe: string;
  regime: Regime; confidence: number;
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
