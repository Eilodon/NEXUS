/**
 * NEXUS Extended Strategy Definitions
 * =====================================
 * Additional strategies beyond the core 7.
 * Import and merge with STRATEGY_REGISTRY in registry.ts.
 */

import type { StrategyMeta } from "./registry.js";

export const EXTENDED_STRATEGIES: StrategyMeta[] = [
  // ── Momentum / Trend (continued) ──────────────────────────────────────────
  {
    id: "ichimoku_cloud_trend",
    name: "Ichimoku Cloud Trend Follower",
    description: "Full Ichimoku system: enters when price above cloud, Tenkan > Kijun, Chikou clear. Exits on cloud cross.",
    category: "momentum",
    regimeSuitability: {
      trending_up: 0.90, trending_down: 0.80, ranging: 0.08,
      high_volatility: 0.35, low_volatility: 0.20, transitioning: 0.10, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.62, maxDrawdown: 21.5, winRate: 0.50, profitFactor: 1.68, avgHoldingHours: 96, testedOnRegimes: ["trending_up", "trending_down"] },
    params: { minCapitalUsd: 500, recommendedCapitalUsd: 5000, recommendedExchanges: ["binance", "kraken"], supportsShort: true, requiresOptions: false, minLiquidity24h: 50_000_000 },
    risk: { volatilityClass: "medium", timeInMarket: "selective", stopLossType: "atr", defaultStopLossPct: 4.5, maxPositionPct: 15.0 },
    tags: ["momentum", "trend_following", "ichimoku"],
    skillId: "ichimoku",
  },
  {
    id: "supertrend_v2",
    name: "SuperTrend v2 (Multi-ATR)",
    description: "ATR-based trend direction indicator with dynamic stop. Uses dual-ATR confirmation to reduce false signals.",
    category: "momentum",
    regimeSuitability: {
      trending_up: 0.85, trending_down: 0.82, ranging: 0.12,
      high_volatility: 0.45, low_volatility: 0.25, transitioning: 0.15, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.55, maxDrawdown: 19.8, winRate: 0.53, profitFactor: 1.58, avgHoldingHours: 60, testedOnRegimes: ["trending_up", "trending_down", "high_volatility"] },
    params: { minCapitalUsd: 300, recommendedCapitalUsd: 3000, recommendedExchanges: ["binance", "kraken", "alpaca"], supportsShort: true, requiresOptions: false, minLiquidity24h: 20_000_000 },
    risk: { volatilityClass: "medium", timeInMarket: "selective", stopLossType: "atr", defaultStopLossPct: 3.5, maxPositionPct: 18.0 },
    tags: ["momentum", "trend_following", "supertrend"],
    skillId: "technical-basic",
  },
  {
    id: "macd_histogram_momentum",
    name: "MACD Histogram Momentum",
    description: "Trades MACD histogram expansion/contraction with volume filter. Strong in sustained trends.",
    category: "momentum",
    regimeSuitability: {
      trending_up: 0.82, trending_down: 0.78, ranging: 0.20,
      high_volatility: 0.38, low_volatility: 0.22, transitioning: 0.18, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.40, maxDrawdown: 23.2, winRate: 0.49, profitFactor: 1.48, avgHoldingHours: 48, testedOnRegimes: ["trending_up", "trending_down"] },
    params: { minCapitalUsd: 200, recommendedCapitalUsd: 2000, recommendedExchanges: ["binance", "alpaca"], supportsShort: true, requiresOptions: false, minLiquidity24h: 10_000_000 },
    risk: { volatilityClass: "medium", timeInMarket: "selective", stopLossType: "trailing", defaultStopLossPct: 5.0, maxPositionPct: 15.0 },
    tags: ["momentum", "macd", "dca_bull"],
    skillId: "technical-basic",
  },
  {
    id: "chanlun_trend",
    name: "Chanlun Trend (缠论)",
    description: "Chinese technical analysis system: identifies bi/zhongshu/trend using fractal patterns. Very effective on A-shares and liquid crypto.",
    category: "momentum",
    regimeSuitability: {
      trending_up: 0.88, trending_down: 0.85, ranging: 0.25,
      high_volatility: 0.30, low_volatility: 0.20, transitioning: 0.35, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.75, maxDrawdown: 17.5, winRate: 0.58, profitFactor: 1.80, avgHoldingHours: 72, testedOnRegimes: ["trending_up", "trending_down", "transitioning"] },
    params: { minCapitalUsd: 1000, recommendedCapitalUsd: 8000, recommendedExchanges: ["binance"], supportsShort: true, requiresOptions: false, minLiquidity24h: 100_000_000 },
    risk: { volatilityClass: "medium", timeInMarket: "selective", stopLossType: "fixed", defaultStopLossPct: 4.0, maxPositionPct: 20.0 },
    tags: ["momentum", "trend_following", "chanlun", "btc"],
    skillId: "chanlun",
  },
  {
    id: "smc_order_block",
    name: "Smart Money Concepts — Order Block",
    description: "Identifies institutional order blocks (OBs), breakers, and fair value gaps. Enters on OB retest with BOS confirmation.",
    category: "breakout",
    regimeSuitability: {
      trending_up: 0.80, trending_down: 0.75, ranging: 0.35,
      high_volatility: 0.50, low_volatility: 0.30, transitioning: 0.45, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.88, maxDrawdown: 16.2, winRate: 0.60, profitFactor: 1.95, avgHoldingHours: 36, testedOnRegimes: ["trending_up", "high_volatility"] },
    params: { minCapitalUsd: 500, recommendedCapitalUsd: 5000, recommendedExchanges: ["binance", "kraken"], supportsShort: true, requiresOptions: false, minLiquidity24h: 200_000_000 },
    risk: { volatilityClass: "medium", timeInMarket: "selective", stopLossType: "fixed", defaultStopLossPct: 2.5, maxPositionPct: 12.0 },
    tags: ["breakout", "smc", "institutional"],
    skillId: "smc",
  },
  {
    id: "elliott_wave_5",
    name: "Elliott Wave 5-Wave Impulse",
    description: "Enters at Wave 2/4 corrections in confirmed 5-wave impulse sequences. Uses Fibonacci for targets.",
    category: "momentum",
    regimeSuitability: {
      trending_up: 0.85, trending_down: 0.80, ranging: 0.15,
      high_volatility: 0.40, low_volatility: 0.10, transitioning: 0.20, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.65, maxDrawdown: 20.5, winRate: 0.55, profitFactor: 1.72, avgHoldingHours: 84, testedOnRegimes: ["trending_up"] },
    params: { minCapitalUsd: 1000, recommendedCapitalUsd: 10000, recommendedExchanges: ["binance"], supportsShort: true, requiresOptions: false, minLiquidity24h: 100_000_000 },
    risk: { volatilityClass: "medium", timeInMarket: "selective", stopLossType: "fixed", defaultStopLossPct: 5.0, maxPositionPct: 15.0 },
    tags: ["momentum", "elliott_wave", "fibonacci"],
    skillId: "elliott-wave",
  },

  // ── Mean Reversion (continued) ────────────────────────────────────────────
  {
    id: "bollinger_band_reversal",
    name: "Bollinger Band Mean Reversion",
    description: "Fades extremes: buy at lower BB (2 std), sell at upper BB. Uses %B and bandwidth filter to avoid trending markets.",
    category: "mean_reversion",
    regimeSuitability: {
      trending_up: 0.10, trending_down: 0.10, ranging: 0.90,
      high_volatility: 0.30, low_volatility: 0.85, transitioning: 0.20, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.45, maxDrawdown: 14.8, winRate: 0.68, profitFactor: 1.52, avgHoldingHours: 24, testedOnRegimes: ["ranging", "low_volatility"] },
    params: { minCapitalUsd: 200, recommendedCapitalUsd: 2000, recommendedExchanges: ["binance", "alpaca"], supportsShort: true, requiresOptions: false, minLiquidity24h: 20_000_000 },
    risk: { volatilityClass: "low", timeInMarket: "selective", stopLossType: "fixed", defaultStopLossPct: 5.0, maxPositionPct: 12.0 },
    tags: ["mean_reversion", "range_scalp", "bollinger"],
    skillId: "technical-basic",
  },
  {
    id: "pairs_trading_crypto",
    name: "Crypto Pairs Trading (BTC/ETH)",
    description: "Cointegration-based pairs trading: long the underperformer, short the outperformer when spread deviates >2 std.",
    category: "arbitrage",
    regimeSuitability: {
      trending_up: 0.55, trending_down: 0.55, ranging: 0.85,
      high_volatility: 0.60, low_volatility: 0.80, transitioning: 0.45, unknown: 0.0,
    },
    backtest: { sharpeRatio: 2.15, maxDrawdown: 9.5, winRate: 0.72, profitFactor: 2.40, avgHoldingHours: 48, testedOnRegimes: ["ranging", "low_volatility", "high_volatility"] },
    params: { minCapitalUsd: 2000, recommendedCapitalUsd: 20000, recommendedExchanges: ["binance"], supportsShort: true, requiresOptions: false, minLiquidity24h: 500_000_000 },
    risk: { volatilityClass: "low", timeInMarket: "selective", stopLossType: "atr", defaultStopLossPct: 3.0, maxPositionPct: 20.0 },
    tags: ["delta_neutral", "mean_reversion", "pairs"],
    skillId: "pair-trading",
  },
  {
    id: "z_score_reversion",
    name: "Z-Score Mean Reversion",
    description: "Enters when rolling Z-score of price vs. 20-period mean exceeds ±2.0. High win rate in ranging conditions.",
    category: "mean_reversion",
    regimeSuitability: {
      trending_up: 0.08, trending_down: 0.08, ranging: 0.92,
      high_volatility: 0.20, low_volatility: 0.88, transitioning: 0.12, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.38, maxDrawdown: 12.5, winRate: 0.70, profitFactor: 1.45, avgHoldingHours: 18, testedOnRegimes: ["ranging", "low_volatility"] },
    params: { minCapitalUsd: 200, recommendedCapitalUsd: 2000, recommendedExchanges: ["binance", "kraken", "alpaca"], supportsShort: true, requiresOptions: false, minLiquidity24h: 10_000_000 },
    risk: { volatilityClass: "low", timeInMarket: "selective", stopLossType: "fixed", defaultStopLossPct: 4.0, maxPositionPct: 10.0 },
    tags: ["mean_reversion", "range_scalp", "statistical"],
    skillId: "quant-statistics",
  },

  // ── Grid (continued) ─────────────────────────────────────────────────────
  {
    id: "geometric_grid",
    name: "Geometric Grid (Log-Spaced)",
    description: "Grid with log-spaced levels rather than arithmetic. Better for volatile assets that move in %. Auto-adjusts grid on regime change.",
    category: "grid",
    regimeSuitability: {
      trending_up: 0.15, trending_down: 0.10, ranging: 0.90,
      high_volatility: 0.40, low_volatility: 0.85, transitioning: 0.20, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.75, maxDrawdown: 11.0, winRate: 0.78, profitFactor: 1.70, avgHoldingHours: 6, testedOnRegimes: ["ranging", "low_volatility"] },
    params: { minCapitalUsd: 2000, recommendedCapitalUsd: 20000, recommendedExchanges: ["binance"], supportsShort: false, requiresOptions: false, minLiquidity24h: 500_000_000 },
    risk: { volatilityClass: "low", timeInMarket: "always", stopLossType: "fixed", defaultStopLossPct: 12.0, maxPositionPct: 35.0 },
    tags: ["grid", "ranging", "passive"],
    skillId: "technical-basic",
  },

  // ── DCA (continued) ───────────────────────────────────────────────────────
  {
    id: "rsi_dca_ladder",
    name: "RSI-Triggered DCA Ladder",
    description: "Buy more when RSI drops below 30/25/20 (3 layers). Take profit above RSI 70. Works for long-term BTC/ETH accumulation.",
    category: "dca",
    regimeSuitability: {
      trending_up: 0.55, trending_down: 0.75, ranging: 0.80,
      high_volatility: 0.70, low_volatility: 0.60, transitioning: 0.65, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.80, maxDrawdown: 40.0, winRate: 0.85, profitFactor: 1.65, avgHoldingHours: 1440, testedOnRegimes: ["trending_down", "ranging", "high_volatility"] },
    params: { minCapitalUsd: 500, recommendedCapitalUsd: 10000, recommendedExchanges: ["binance", "kraken"], supportsShort: false, requiresOptions: false, minLiquidity24h: 100_000_000 },
    risk: { volatilityClass: "low", timeInMarket: "always", stopLossType: "none", defaultStopLossPct: 0.0, maxPositionPct: 50.0 },
    tags: ["dca_bear", "dca_neutral", "accumulation", "long_term"],
    skillId: "strategy-generate",
  },
  {
    id: "value_avg_dca",
    name: "Value Averaging DCA",
    description: "Adjusts buy amount so portfolio grows by fixed dollar amount each period. Buy more when behind, less when ahead.",
    category: "dca",
    regimeSuitability: {
      trending_up: 0.75, trending_down: 0.70, ranging: 0.80,
      high_volatility: 0.60, low_volatility: 0.75, transitioning: 0.60, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.62, maxDrawdown: 38.0, winRate: 0.80, profitFactor: 1.55, avgHoldingHours: 720, testedOnRegimes: ["trending_up", "ranging"] },
    params: { minCapitalUsd: 200, recommendedCapitalUsd: 5000, recommendedExchanges: ["binance", "alpaca"], supportsShort: false, requiresOptions: false, minLiquidity24h: 50_000_000 },
    risk: { volatilityClass: "low", timeInMarket: "always", stopLossType: "none", defaultStopLossPct: 0.0, maxPositionPct: 40.0 },
    tags: ["dca_bull", "dca_neutral", "long_term"],
    skillId: "strategy-generate",
  },

  // ── Volatility Strategies (continued) ─────────────────────────────────────
  {
    id: "options_strangle_btc",
    name: "BTC Options Strangle",
    description: "Buys OTM call + OTM put before major events (FOMC, CPI, BTC halving). Profits from volatility expansion regardless of direction.",
    category: "volatility",
    regimeSuitability: {
      trending_up: 0.40, trending_down: 0.40, ranging: 0.50,
      high_volatility: 0.30, low_volatility: 0.90, transitioning: 0.70, unknown: 0.0,
    },
    backtest: { sharpeRatio: 2.30, maxDrawdown: 20.0, winRate: 0.55, profitFactor: 2.15, avgHoldingHours: 24, testedOnRegimes: ["low_volatility", "transitioning"] },
    params: { minCapitalUsd: 2000, recommendedCapitalUsd: 20000, recommendedExchanges: ["binance"], supportsShort: false, requiresOptions: true, minLiquidity24h: 1_000_000_000 },
    risk: { volatilityClass: "high", timeInMarket: "selective", stopLossType: "fixed", defaultStopLossPct: 50.0, maxPositionPct: 5.0 },
    tags: ["volatility_arb", "options", "event_driven"],
    skillId: "options-strategy",
  },
  {
    id: "harmonic_pattern",
    name: "Harmonic Pattern (Gartley/Bat/Crab)",
    description: "Detects Fibonacci-based harmonic price patterns (Gartley, Bat, Crab, Butterfly). High precision entries at PRZ.",
    category: "mean_reversion",
    regimeSuitability: {
      trending_up: 0.60, trending_down: 0.60, ranging: 0.75,
      high_volatility: 0.35, low_volatility: 0.70, transitioning: 0.50, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.92, maxDrawdown: 15.5, winRate: 0.62, profitFactor: 2.05, avgHoldingHours: 36, testedOnRegimes: ["ranging", "trending_up", "trending_down"] },
    params: { minCapitalUsd: 500, recommendedCapitalUsd: 5000, recommendedExchanges: ["binance", "kraken"], supportsShort: true, requiresOptions: false, minLiquidity24h: 100_000_000 },
    risk: { volatilityClass: "medium", timeInMarket: "selective", stopLossType: "fixed", defaultStopLossPct: 3.0, maxPositionPct: 12.0 },
    tags: ["mean_reversion", "harmonic", "fibonacci"],
    skillId: "harmonic",
  },
  {
    id: "liquidation_cascade_fade",
    name: "Liquidation Cascade Fade",
    description: "Buys into liquidation cascades when open interest drops >10% in 1h and price overshoots. High risk, high reward.",
    category: "mean_reversion",
    regimeSuitability: {
      trending_up: 0.30, trending_down: 0.50, ranging: 0.40,
      high_volatility: 0.85, low_volatility: 0.10, transitioning: 0.55, unknown: 0.0,
    },
    backtest: { sharpeRatio: 2.50, maxDrawdown: 30.0, winRate: 0.65, profitFactor: 2.80, avgHoldingHours: 4, testedOnRegimes: ["high_volatility"] },
    params: { minCapitalUsd: 1000, recommendedCapitalUsd: 10000, recommendedExchanges: ["binance"], supportsShort: true, requiresOptions: false, minLiquidity24h: 1_000_000_000 },
    risk: { volatilityClass: "high", timeInMarket: "selective", stopLossType: "fixed", defaultStopLossPct: 4.0, maxPositionPct: 8.0 },
    tags: ["volatility_arb", "high_volatility", "contrarian"],
    skillId: "liquidation-heatmap",
  },

  // ── Carry / Yield (continued) ─────────────────────────────────────────────
  {
    id: "funding_rate_harvest",
    name: "Perpetual Funding Rate Harvest",
    description: "When funding rate >0.05%/8h, shorts perp + longs spot (delta neutral). Collects funding every 8 hours.",
    category: "carry",
    regimeSuitability: {
      trending_up: 0.60, trending_down: 0.40, ranging: 0.75,
      high_volatility: 0.80, low_volatility: 0.45, transitioning: 0.40, unknown: 0.0,
    },
    backtest: { sharpeRatio: 3.50, maxDrawdown: 6.0, winRate: 0.88, profitFactor: 3.80, avgHoldingHours: 24, testedOnRegimes: ["high_volatility", "trending_up", "ranging"] },
    params: { minCapitalUsd: 5000, recommendedCapitalUsd: 50000, recommendedExchanges: ["binance"], supportsShort: true, requiresOptions: false, minLiquidity24h: 1_000_000_000 },
    risk: { volatilityClass: "low", timeInMarket: "selective", stopLossType: "fixed", defaultStopLossPct: 3.0, maxPositionPct: 30.0 },
    tags: ["carry", "delta_neutral", "perp", "yield", "high_volatility"],
    skillId: "perp-funding-basis",
  },
  {
    id: "stablecoin_yield_rotation",
    name: "Stablecoin Yield Rotation",
    description: "Rotates between USDT, USDC, DAI, FRAX yield opportunities across CEX savings, DeFi protocols. Auto-chases highest APY.",
    category: "carry",
    regimeSuitability: {
      trending_up: 0.30, trending_down: 0.90, ranging: 0.85,
      high_volatility: 0.70, low_volatility: 0.95, transitioning: 0.80, unknown: 0.0,
    },
    backtest: { sharpeRatio: 4.20, maxDrawdown: 2.5, winRate: 0.98, profitFactor: 5.50, avgHoldingHours: 336, testedOnRegimes: ["low_volatility", "ranging", "trending_down"] },
    params: { minCapitalUsd: 1000, recommendedCapitalUsd: 30000, recommendedExchanges: ["binance"], supportsShort: false, requiresOptions: false, minLiquidity24h: 10_000_000 },
    risk: { volatilityClass: "low", timeInMarket: "always", stopLossType: "none", defaultStopLossPct: 0.0, maxPositionPct: 60.0 },
    tags: ["carry", "yield", "stable", "dca_bear", "low_volatility"],
    skillId: "stablecoin-flow",
  },

  // ── Market Making ──────────────────────────────────────────────────────────
  {
    id: "avellaneda_stoikov_mm",
    name: "Avellaneda-Stoikov Market Making",
    description: "Academic MM model that continuously quotes bid/ask with inventory-adjusted skew. Captures spread while managing position risk.",
    category: "market_making",
    regimeSuitability: {
      trending_up: 0.35, trending_down: 0.35, ranging: 0.90,
      high_volatility: 0.25, low_volatility: 0.95, transitioning: 0.20, unknown: 0.0,
    },
    backtest: { sharpeRatio: 2.80, maxDrawdown: 8.5, winRate: 0.75, profitFactor: 2.60, avgHoldingHours: 0.5, testedOnRegimes: ["ranging", "low_volatility"] },
    params: { minCapitalUsd: 10000, recommendedCapitalUsd: 100000, recommendedExchanges: ["binance", "kraken"], supportsShort: true, requiresOptions: false, minLiquidity24h: 1_000_000_000 },
    risk: { volatilityClass: "low", timeInMarket: "always", stopLossType: "fixed", defaultStopLossPct: 2.0, maxPositionPct: 40.0 },
    tags: ["carry", "ranging", "market_making", "delta_neutral", "low_volatility"],
    skillId: "market-microstructure",
  },

  // ── Event-Driven ──────────────────────────────────────────────────────────
  {
    id: "earnings_momentum",
    name: "Earnings Momentum (Alpaca/Stocks)",
    description: "Buys stocks 2 days before earnings with positive analyst revision trend. Holds through announcement. For Alpaca/US stocks.",
    category: "breakout",
    regimeSuitability: {
      trending_up: 0.85, trending_down: 0.30, ranging: 0.60,
      high_volatility: 0.50, low_volatility: 0.55, transitioning: 0.40, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.90, maxDrawdown: 18.0, winRate: 0.62, profitFactor: 1.88, avgHoldingHours: 72, testedOnRegimes: ["trending_up", "ranging"] },
    params: { minCapitalUsd: 500, recommendedCapitalUsd: 5000, recommendedExchanges: ["alpaca"], supportsShort: false, requiresOptions: false, minLiquidity24h: 10_000_000 },
    risk: { volatilityClass: "high", timeInMarket: "selective", stopLossType: "fixed", defaultStopLossPct: 5.0, maxPositionPct: 10.0 },
    tags: ["momentum", "event_driven", "stocks"],
    skillId: "earnings-forecast",
  },
  {
    id: "halving_cycle_accumulator",
    name: "BTC Halving Cycle Accumulator",
    description: "Systematic accumulation strategy timed to Bitcoin halving cycles. Increases position in year 1-2 post-halving, reduces in year 3-4.",
    category: "dca",
    regimeSuitability: {
      trending_up: 0.90, trending_down: 0.70, ranging: 0.80,
      high_volatility: 0.65, low_volatility: 0.75, transitioning: 0.60, unknown: 0.0,
    },
    backtest: { sharpeRatio: 2.20, maxDrawdown: 65.0, winRate: 0.90, profitFactor: 3.50, avgHoldingHours: 8760, testedOnRegimes: ["trending_up", "trending_down", "ranging"] },
    params: { minCapitalUsd: 1000, recommendedCapitalUsd: 20000, recommendedExchanges: ["binance", "kraken"], supportsShort: false, requiresOptions: false, minLiquidity24h: 100_000_000 },
    risk: { volatilityClass: "high", timeInMarket: "always", stopLossType: "none", defaultStopLossPct: 0.0, maxPositionPct: 50.0 },
    tags: ["dca_bull", "long_term", "btc", "accumulation"],
    skillId: "macro-analysis",
  },

  // ── Hedge ─────────────────────────────────────────────────────────────────
  {
    id: "portfolio_hedge_btc_inverse",
    name: "BTC Inverse Hedge",
    description: "When portfolio is net long BTC exposure, opens small short to hedge drawdown during high-vol periods.",
    category: "hedge",
    regimeSuitability: {
      trending_up: 0.20, trending_down: 0.80, ranging: 0.40,
      high_volatility: 0.90, low_volatility: 0.20, transitioning: 0.70, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.20, maxDrawdown: 10.0, winRate: 0.55, profitFactor: 1.35, avgHoldingHours: 48, testedOnRegimes: ["high_volatility", "trending_down"] },
    params: { minCapitalUsd: 2000, recommendedCapitalUsd: 10000, recommendedExchanges: ["binance"], supportsShort: true, requiresOptions: false, minLiquidity24h: 500_000_000 },
    risk: { volatilityClass: "medium", timeInMarket: "selective", stopLossType: "fixed", defaultStopLossPct: 4.0, maxPositionPct: 10.0 },
    tags: ["hedge", "reduce_all", "high_volatility"],
    skillId: "hedging-strategy",
  },
  {
    id: "cross_asset_macro_hedge",
    name: "Cross-Asset Macro Hedge",
    description: "Uses correlation analysis to hedge crypto exposure with Gold, DXY inverse, or BTC dominance plays. Active during macro risk-off events.",
    category: "hedge",
    regimeSuitability: {
      trending_up: 0.15, trending_down: 0.85, ranging: 0.35,
      high_volatility: 0.88, low_volatility: 0.15, transitioning: 0.75, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.55, maxDrawdown: 12.0, winRate: 0.58, profitFactor: 1.60, avgHoldingHours: 120, testedOnRegimes: ["high_volatility", "trending_down", "transitioning"] },
    params: { minCapitalUsd: 5000, recommendedCapitalUsd: 50000, recommendedExchanges: ["binance", "alpaca"], supportsShort: true, requiresOptions: false, minLiquidity24h: 100_000_000 },
    risk: { volatilityClass: "medium", timeInMarket: "selective", stopLossType: "atr", defaultStopLossPct: 5.0, maxPositionPct: 15.0 },
    tags: ["hedge", "macro_analysis", "cross_asset", "high_volatility"],
    skillId: "global-macro",
  },

  // ── Multi-Factor ──────────────────────────────────────────────────────────
  {
    id: "multi_factor_crypto_alpha",
    name: "Multi-Factor Crypto Alpha",
    description: "Combines momentum, value (NVT ratio), network activity, and funding rate signals into a composite score. Ranks top 20 alts.",
    category: "momentum",
    regimeSuitability: {
      trending_up: 0.88, trending_down: 0.30, ranging: 0.60,
      high_volatility: 0.50, low_volatility: 0.65, transitioning: 0.40, unknown: 0.0,
    },
    backtest: { sharpeRatio: 2.05, maxDrawdown: 28.0, winRate: 0.57, profitFactor: 2.00, avgHoldingHours: 168, testedOnRegimes: ["trending_up", "ranging"] },
    params: { minCapitalUsd: 3000, recommendedCapitalUsd: 30000, recommendedExchanges: ["binance"], supportsShort: false, requiresOptions: false, minLiquidity24h: 200_000_000 },
    risk: { volatilityClass: "high", timeInMarket: "always", stopLossType: "trailing", defaultStopLossPct: 8.0, maxPositionPct: 5.0 },
    tags: ["momentum", "multi-factor", "altcoin"],
    skillId: "multi-factor",
  },
  {
    id: "sector_rotation_defi",
    name: "DeFi Sector Rotation",
    description: "Rotates between DeFi sectors (DEX, lending, L1, L2, Gaming) based on relative momentum and TVL flows.",
    category: "momentum",
    regimeSuitability: {
      trending_up: 0.90, trending_down: 0.20, ranging: 0.50,
      high_volatility: 0.40, low_volatility: 0.60, transitioning: 0.30, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.95, maxDrawdown: 35.0, winRate: 0.54, profitFactor: 1.85, avgHoldingHours: 336, testedOnRegimes: ["trending_up", "ranging"] },
    params: { minCapitalUsd: 2000, recommendedCapitalUsd: 20000, recommendedExchanges: ["binance"], supportsShort: false, requiresOptions: false, minLiquidity24h: 50_000_000 },
    risk: { volatilityClass: "high", timeInMarket: "selective", stopLossType: "trailing", defaultStopLossPct: 10.0, maxPositionPct: 15.0 },
    tags: ["momentum", "sector_rotation", "defi", "dca_bull"],
    skillId: "sector-rotation",
  },
];
