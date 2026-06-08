export type Regime =
  | "trending_up"
  | "trending_down"
  | "ranging"
  | "high_volatility"
  | "low_volatility"
  | "transitioning"
  | "unknown";

export interface RegimeResult {
  regime: Regime;
  confidence: number;
  strategy_filter: string[];
  risk_multiplier?: number;
  should_pause_execution?: boolean;
  pause_reason?: string;
}
