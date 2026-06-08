export enum Regime {
  TRENDING_UP = "trending_up",
  TRENDING_DOWN = "trending_down",
  RANGING = "ranging",
  HIGH_VOLATILITY = "high_volatility",
  LOW_VOLATILITY = "low_volatility",
  TRANSITIONING = "transitioning",
  UNKNOWN = "unknown",
}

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
  candles_in_regime?: number;
  prev_regime?: Regime | null;
}

export interface RegimeResult {
  regime: Regime;
  confidence: number;
  should_pause_execution: boolean;
  pause_reason?: string | null;
}

export class RegimeDetector {
  private lastRegime: Regime | null = null;
  private changes = 0;

  classify(signals: RegimeSignals): RegimeResult {
    let regime = Regime.RANGING;
    let confidence = 0.55;
    let shouldPause = false;
    let pauseReason: string | null = null;

    if (signals.atr_ratio >= 3 || signals.bb_width_ratio >= 2.4) {
      regime = Regime.HIGH_VOLATILITY;
      confidence = 0.85;
      shouldPause = true;
      pauseReason = "Extreme volatility";
    } else if (signals.atr_ratio >= 1.8 && signals.bb_width_ratio >= 1.6) {
      regime = Regime.HIGH_VOLATILITY;
      confidence = 0.75;
    } else if (signals.atr_ratio <= 0.5 && signals.bb_width_ratio <= 0.5) {
      regime = Regime.LOW_VOLATILITY;
      confidence = 0.75;
    } else if (signals.adx >= 25 && signals.di_plus > signals.di_minus && signals.price_vs_ema200 > 0 && signals.rsi >= 55) {
      regime = Regime.TRENDING_UP;
      confidence = 0.75;
    } else if (signals.adx >= 25 && signals.di_minus > signals.di_plus && signals.price_vs_ema200 < 0 && signals.rsi <= 45) {
      regime = Regime.TRENDING_DOWN;
      confidence = 0.75;
    } else if (signals.adx < 18 && Math.abs(signals.price_vs_ema200) <= 0.02) {
      regime = Regime.RANGING;
      confidence = 0.70;
    }

    if (this.lastRegime === regime) confidence = Math.min(0.99, confidence + 0.05);
    if (this.lastRegime && this.lastRegime !== regime) this.changes++;
    this.lastRegime = regime;

    if (confidence < 0.45) {
      shouldPause = true;
      pauseReason = "Low confidence";
    }
    return { regime, confidence, should_pause_execution: shouldPause, pause_reason: pauseReason };
  }

  detect_regime_change(): boolean {
    return this.changes > 0;
  }
}
