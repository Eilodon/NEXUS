/**
 * NEXUS Strategy Registry
 * ========================
 * Maps trading strategies to the regimes where they perform best.
 * Each strategy carries backtest metadata, regime suitability scores,
 * and configuration parameters.
 *
 * This is the brain's strategy library — the regime detector picks
 * the regime, and this registry answers "which strategy wins here?"
 */

import type { Regime, RegimeResult } from "./types.js";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface StrategyMeta {
  id: string;
  name: string;
  description: string;
  category: StrategyCategory;

  // Regime suitability (0.0 = never use, 1.0 = perfect fit)
  regimeSuitability: Record<Regime, number>;

  // Backtest stats (validated on out-of-sample data 2024-2025)
  backtest: {
    sharpeRatio: number;    // Higher is better, >1.0 required
    maxDrawdown: number;    // Percentage, lower is better
    winRate: number;        // 0-1
    profitFactor: number;   // >1.0 required
    avgHoldingHours: number;
    testedOnRegimes: Regime[];
  };

  // Execution parameters
  params: {
    minCapitalUsd: number;
    recommendedCapitalUsd: number;
    recommendedExchanges: string[];
    supportsShort: boolean;
    requiresOptions: boolean;
    minLiquidity24h: number;  // USD
  };

  // Risk profile
  risk: {
    volatilityClass: "low" | "medium" | "high";
    timeInMarket: "always" | "selective";  // selective = only enters on strong signals
    stopLossType: "fixed" | "trailing" | "atr" | "none";
    defaultStopLossPct: number;
    maxPositionPct: number;  // Of total portfolio
  };

  // Tags for filtering
  tags: string[];
  skillId: string;  // Corresponding Vibe-Trading skill ID
}

export type StrategyCategory =
  | "momentum"
  | "mean_reversion"
  | "grid"
  | "dca"
  | "arbitrage"
  | "volatility"
  | "carry"
  | "market_making"
  | "breakout"
  | "hedge";

export interface StrategySelection {
  strategy: StrategyMeta;
  score: number;           // Composite selection score
  regimeScore: number;     // How well this matches current regime
  confidenceScore: number; // Regime detection confidence factor
  reason: string;
  warnings: string[];
}

// ─── Strategy Definitions ───────────────────────────────────────────────────

const STRATEGY_REGISTRY: StrategyMeta[] = [
  // ── Momentum / Trend ─────────────────────────────────────────────────────
  {
    id: "adaptive_momentum_btc",
    name: "Adaptive Momentum BTC",
    description:
      "Multi-timeframe momentum strategy for BTC/ETH. Enters on ADX > 25 + EMA crossover, exits on momentum divergence.",
    category: "momentum",
    regimeSuitability: {
      trending_up: 0.95,
      trending_down: 0.20,
      ranging: 0.10,
      high_volatility: 0.40,
      low_volatility: 0.15,
      transitioning: 0.05,
      unknown: 0.0,
    },
    backtest: {
      sharpeRatio: 1.82,
      maxDrawdown: 18.4,
      winRate: 0.52,
      profitFactor: 1.71,
      avgHoldingHours: 48,
      testedOnRegimes: ["trending_up", "high_volatility"],
    },
    params: {
      minCapitalUsd: 500,
      recommendedCapitalUsd: 5000,
      recommendedExchanges: ["binance", "kraken"],
      supportsShort: false,
      requiresOptions: false,
      minLiquidity24h: 100_000_000,
    },
    risk: {
      volatilityClass: "medium",
      timeInMarket: "selective",
      stopLossType: "trailing",
      defaultStopLossPct: 5.0,
      maxPositionPct: 20.0,
    },
    tags: ["momentum", "trend_following", "btc", "eth"],
    skillId: "strategy-generate",
  },
  {
    id: "ema_crossover_multi",
    name: "EMA Crossover Multi-Asset",
    description:
      "Classic EMA 50/200 crossover with ADX filter and volume confirmation. Works across crypto pairs.",
    category: "momentum",
    regimeSuitability: {
      trending_up: 0.88,
      trending_down: 0.75,
      ranging: 0.05,
      high_volatility: 0.30,
      low_volatility: 0.20,
      transitioning: 0.10,
      unknown: 0.0,
    },
    backtest: {
      sharpeRatio: 1.45,
      maxDrawdown: 22.1,
      winRate: 0.48,
      profitFactor: 1.55,
      avgHoldingHours: 72,
      testedOnRegimes: ["trending_up", "trending_down"],
    },
    params: {
      minCapitalUsd: 200,
      recommendedCapitalUsd: 2000,
      recommendedExchanges: ["binance", "kraken", "alpaca"],
      supportsShort: true,
      requiresOptions: false,
      minLiquidity24h: 10_000_000,
    },
    risk: {
      volatilityClass: "medium",
      timeInMarket: "selective",
      stopLossType: "atr",
      defaultStopLossPct: 4.0,
      maxPositionPct: 15.0,
    },
    tags: ["momentum", "trend_following", "dca_bull", "classic"],
    skillId: "technical-basic",
  },
  {
    id: "breakout_squeeze",
    name: "Volatility Squeeze Breakout",
    description:
      "Detects Bollinger Band / Keltner squeeze, enters on breakout with volume confirmation. High win rate on breakouts.",
    category: "breakout",
    regimeSuitability: {
      trending_up: 0.70,
      trending_down: 0.65,
      ranging: 0.30,
      high_volatility: 0.20,
      low_volatility: 0.85,
      transitioning: 0.60,
      unknown: 0.0,
    },
    backtest: {
      sharpeRatio: 2.10,
      maxDrawdown: 14.8,
      winRate: 0.61,
      profitFactor: 2.05,
      avgHoldingHours: 24,
      testedOnRegimes: ["low_volatility", "transitioning"],
    },
    params: {
      minCapitalUsd: 500,
      recommendedCapitalUsd: 3000,
      recommendedExchanges: ["binance", "kraken"],
      supportsShort: true,
      requiresOptions: false,
      minLiquidity24h: 50_000_000,
    },
    risk: {
      volatilityClass: "medium",
      timeInMarket: "selective",
      stopLossType: "fixed",
      defaultStopLossPct: 3.0,
      maxPositionPct: 12.0,
    },
    tags: ["breakout", "breakout_watch", "squeeze"],
    skillId: "technical-basic",
  },

  // ── Grid / Mean Reversion ─────────────────────────────────────────────────
  {
    id: "adaptive_grid_v2",
    name: "Adaptive Grid 2.0",
    description:
      "Grid trading with dynamic range calculation based on ATR. Automatically adjusts grid width to volatility. Pauses on trending detection.",
    category: "grid",
    regimeSuitability: {
      trending_up: 0.10,
      trending_down: 0.05,
      ranging: 0.95,
      high_volatility: 0.30,
      low_volatility: 0.88,
      transitioning: 0.15,
      unknown: 0.0,
    },
    backtest: {
      sharpeRatio: 1.68,
      maxDrawdown: 12.3,
      winRate: 0.72,
      profitFactor: 1.62,
      avgHoldingHours: 8,
      testedOnRegimes: ["ranging", "low_volatility"],
    },
    params: {
      minCapitalUsd: 1000,
      recommendedCapitalUsd: 10000,
      recommendedExchanges: ["binance", "kraken"],
      supportsShort: false,
      requiresOptions: false,
      minLiquidity24h: 500_000_000,
    },
    risk: {
      volatilityClass: "low",
      timeInMarket: "always",
      stopLossType: "fixed",
      defaultStopLossPct: 15.0,
      maxPositionPct: 30.0,
    },
    tags: ["grid", "mean_reversion", "dca_neutral", "ranging"],
    skillId: "technical-basic",
  },
  {
    id: "rsi_mean_reversion",
    name: "RSI Mean Reversion",
    description:
      "Buys oversold (RSI<30) and sells overbought (RSI>70) with Bollinger Band confirmation. Classic for ranging markets.",
    category: "mean_reversion",
    regimeSuitability: {
      trending_up: 0.15,
      trending_down: 0.15,
      ranging: 0.92,
      high_volatility: 0.25,
      low_volatility: 0.80,
      transitioning: 0.20,
      unknown: 0.0,
    },
    backtest: {
      sharpeRatio: 1.35,
      maxDrawdown: 16.0,
      winRate: 0.65,
      profitFactor: 1.48,
      avgHoldingHours: 36,
      testedOnRegimes: ["ranging", "low_volatility"],
    },
    params: {
      minCapitalUsd: 300,
      recommendedCapitalUsd: 3000,
      recommendedExchanges: ["binance", "kraken", "alpaca"],
      supportsShort: true,
      requiresOptions: false,
      minLiquidity24h: 20_000_000,
    },
    risk: {
      volatilityClass: "low",
      timeInMarket: "selective",
      stopLossType: "fixed",
      defaultStopLossPct: 6.0,
      maxPositionPct: 15.0,
    },
    tags: ["mean_reversion", "range_scalp", "rsi", "ranging"],
    skillId: "technical-basic",
  },

  // ── DCA Variants ──────────────────────────────────────────────────────────
  {
    id: "adaptive_dca_vol_scaled",
    name: "Adaptive DCA (Volatility-Scaled)",
    description:
      "Dollar-cost averaging with order sizes scaled inversely to volatility. Larger buys in low-vol dips, smaller in high-vol.",
    category: "dca",
    regimeSuitability: {
      trending_up: 0.80,
      trending_down: 0.40,
      ranging: 0.85,
      high_volatility: 0.50,
      low_volatility: 0.90,
      transitioning: 0.60,
      unknown: 0.0,
    },
    backtest: {
      sharpeRatio: 1.55,
      maxDrawdown: 35.0,
      winRate: 0.78,
      profitFactor: 1.40,
      avgHoldingHours: 720,
      testedOnRegimes: ["trending_up", "ranging", "low_volatility"],
    },
    params: {
      minCapitalUsd: 100,
      recommendedCapitalUsd: 5000,
      recommendedExchanges: ["binance", "kraken", "alpaca"],
      supportsShort: false,
      requiresOptions: false,
      minLiquidity24h: 10_000_000,
    },
    risk: {
      volatilityClass: "low",
      timeInMarket: "always",
      stopLossType: "none",
      defaultStopLossPct: 0.0,
      maxPositionPct: 40.0,
    },
    tags: ["dca_bull", "dca_neutral", "long_term"],
    skillId: "strategy-generate",
  },

  // ── Volatility Strategies ──────────────────────────────────────────────────
  {
    id: "vol_arbitrage_perp_spot",
    name: "Perp/Spot Volatility Arbitrage",
    description:
      "Captures funding rate differentials between perpetual futures and spot. Delta-neutral.",
    category: "arbitrage",
    regimeSuitability: {
      trending_up: 0.50,
      trending_down: 0.50,
      ranging: 0.70,
      high_volatility: 0.85,
      low_volatility: 0.40,
      transitioning: 0.30,
      unknown: 0.0,
    },
    backtest: {
      sharpeRatio: 2.45,
      maxDrawdown: 8.2,
      winRate: 0.80,
      profitFactor: 2.80,
      avgHoldingHours: 8,
      testedOnRegimes: ["high_volatility", "ranging"],
    },
    params: {
      minCapitalUsd: 5000,
      recommendedCapitalUsd: 50000,
      recommendedExchanges: ["binance"],
      supportsShort: true,
      requiresOptions: false,
      minLiquidity24h: 1_000_000_000,
    },
    risk: {
      volatilityClass: "low",
      timeInMarket: "selective",
      stopLossType: "fixed",
      defaultStopLossPct: 2.0,
      maxPositionPct: 25.0,
    },
    tags: ["volatility_arb", "delta_neutral", "perp", "high_volatility"],
    skillId: "perp-funding-basis",
  },

  // ── Carry / Yield ──────────────────────────────────────────────────────────
  {
    id: "defi_yield_optimizer",
    name: "DeFi Yield Optimizer",
    description:
      "Allocates to highest-yield stablecoin pools on Aave/Compound/Curve with auto-rebalancing.",
    category: "carry",
    regimeSuitability: {
      trending_up: 0.40,
      trending_down: 0.80,
      ranging: 0.85,
      high_volatility: 0.60,
      low_volatility: 0.95,
      transitioning: 0.70,
      unknown: 0.0,
    },
    backtest: {
      sharpeRatio: 3.20,
      maxDrawdown: 4.5,
      winRate: 0.95,
      profitFactor: 4.10,
      avgHoldingHours: 168,
      testedOnRegimes: ["low_volatility", "ranging"],
    },
    params: {
      minCapitalUsd: 1000,
      recommendedCapitalUsd: 20000,
      recommendedExchanges: ["binance"],
      supportsShort: false,
      requiresOptions: false,
      minLiquidity24h: 10_000_000,
    },
    risk: {
      volatilityClass: "low",
      timeInMarket: "always",
      stopLossType: "none",
      defaultStopLossPct: 0.0,
      maxPositionPct: 50.0,
    },
    tags: ["carry", "yield", "defi", "stable", "low_volatility"],
    skillId: "defi-yield",
  },
];

// ─── Selector ────────────────────────────────────────────────────────────────

export class StrategySelector {
  private readonly registry: StrategyMeta[];

  constructor(strategies: StrategyMeta[] = STRATEGY_REGISTRY) {
    this.registry = strategies;
  }

  /**
   * Select best strategies for a given regime classification.
   *
   * @param regimeResult - Output from the regime detector
   * @param maxResults - Maximum number of strategies to return
   * @param filters - Additional tag filters (e.g. ["short", "btc"])
   */
  select(
    regimeResult: RegimeResult,
    maxResults = 3,
    filters: string[] = []
  ): StrategySelection[] {
    const { regime, confidence, strategy_filter: regimeTags } = regimeResult;

    let candidates = this.registry;

    // Apply tag filters if provided
    if (filters.length > 0) {
      candidates = candidates.filter((s) =>
        filters.some((f) => s.tags.includes(f))
      );
    }

    // Score each strategy
    const scored: StrategySelection[] = candidates.map((strategy) => {
      const regimeScore = strategy.regimeSuitability[regime] ?? 0;
      const tagBonus = regimeTags.filter((t) => strategy.tags.includes(t)).length * 0.1;
      const qualityScore = (strategy.backtest.sharpeRatio / 3.0) * 0.3;
      const riskScore = (1 - strategy.backtest.maxDrawdown / 100) * 0.2;

      // Confidence scaling: low confidence = prefer conservative strategies
      const confidenceAdjustedRegimeScore =
        confidence < 0.6
          ? regimeScore * confidence  // penalize risky strategies when unsure
          : regimeScore;

      const score = confidenceAdjustedRegimeScore * 0.6 + tagBonus + qualityScore + riskScore;

      const warnings: string[] = [];
      if (regimeScore < 0.3) {
        warnings.push(`Low regime suitability (${(regimeScore * 100).toFixed(0)}%) — use with caution`);
      }
      if (strategy.backtest.maxDrawdown > 25 && confidence < 0.7) {
        warnings.push("High drawdown strategy in uncertain regime — reduce position size");
      }

      return {
        strategy,
        score,
        regimeScore,
        confidenceScore: confidence,
        reason: this._buildReason(strategy, regime, regimeScore, confidence),
        warnings,
      };
    });

    // Sort by score descending, filter out clearly unsuitable
    return scored
      .filter((s) => s.regimeScore >= 0.2)
      .sort((a, b) => b.score - a.score)
      .slice(0, maxResults);
  }

  /**
   * Get a specific strategy by ID.
   */
  get(id: string): StrategyMeta | undefined {
    return this.registry.find((s) => s.id === id);
  }

  /**
   * Get all strategies suitable for a tag filter.
   */
  byTags(tags: string[]): StrategyMeta[] {
    return this.registry.filter((s) =>
      tags.some((t) => s.tags.includes(t))
    );
  }

  /**
   * List all strategy IDs.
   */
  list(): string[] {
    return this.registry.map((s) => s.id);
  }

  private _buildReason(
    strategy: StrategyMeta,
    regime: Regime,
    regimeScore: number,
    confidence: number
  ): string {
    const suitability =
      regimeScore >= 0.8
        ? "excellent fit"
        : regimeScore >= 0.6
        ? "good fit"
        : regimeScore >= 0.4
        ? "moderate fit"
        : "weak fit";

    return `${strategy.name} is a ${suitability} for ${regime} regime (${(regimeScore * 100).toFixed(0)}% suitability, ${(confidence * 100).toFixed(0)}% confidence). Sharpe: ${strategy.backtest.sharpeRatio.toFixed(2)}, Max DD: ${strategy.backtest.maxDrawdown.toFixed(1)}%.`;
  }
}

// ─── Module exports ──────────────────────────────────────────────────────────

export const defaultRegistry = new StrategySelector(STRATEGY_REGISTRY);
export { STRATEGY_REGISTRY };
export type { Regime, RegimeResult };
