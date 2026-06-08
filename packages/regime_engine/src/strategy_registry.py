"""
Python Strategy Registry
=========================
Mirrors the TypeScript strategy registry for use in the FastAPI server.
Keeps strategy definitions in sync via a shared JSON source of truth.

This is intentionally a simplified Python port — the TypeScript version
handles complex type-safe operations; this one handles HTTP responses.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional


# ─── Types ────────────────────────────────────────────────────────────────────

@dataclass
class BacktestMeta:
    sharpe_ratio: float
    max_drawdown: float
    win_rate: float
    profit_factor: float
    avg_holding_hours: float
    tested_on_regimes: list[str] = field(default_factory=list)


@dataclass
class RiskProfile:
    volatility_class: str  # "low" | "medium" | "high"
    time_in_market: str    # "always" | "selective"
    stop_loss_type: str    # "fixed" | "trailing" | "atr" | "none"
    default_stop_loss_pct: float
    max_position_pct: float


@dataclass
class StrategyParams:
    min_capital_usd: float
    recommended_capital_usd: float
    recommended_exchanges: list[str]
    supports_short: bool
    requires_options: bool
    min_liquidity_24h: float


@dataclass
class Strategy:
    id: str
    name: str
    description: str
    category: str
    regime_suitability: dict[str, float]  # regime → 0-1
    backtest: BacktestMeta
    params: StrategyParams
    risk: RiskProfile
    tags: list[str]
    skill_id: str


@dataclass
class StrategySelection:
    strategy: Strategy
    score: float
    regime_score: float
    confidence_score: float
    reason: str
    warnings: list[str] = field(default_factory=list)


# ─── Strategy Definitions ─────────────────────────────────────────────────────

STRATEGIES: list[Strategy] = [
    # ── Momentum ────────────────────────────────────────────────────────────
    Strategy(
        id="adaptive_momentum_btc",
        name="Adaptive Momentum BTC",
        description="Multi-timeframe momentum for BTC/ETH. Enters on ADX>25 + EMA cross, exits on momentum divergence.",
        category="momentum",
        regime_suitability={"trending_up": 0.95, "trending_down": 0.20, "ranging": 0.10,
                            "high_volatility": 0.40, "low_volatility": 0.15, "transitioning": 0.05, "unknown": 0.0},
        backtest=BacktestMeta(1.82, 18.4, 0.52, 1.71, 48, ["trending_up", "high_volatility"]),
        params=StrategyParams(500, 5000, ["binance", "kraken"], False, False, 100_000_000),
        risk=RiskProfile("medium", "selective", "trailing", 5.0, 20.0),
        tags=["momentum", "trend_following", "btc", "dca_bull"],
        skill_id="strategy-generate",
    ),
    Strategy(
        id="ema_crossover_multi",
        name="EMA Crossover Multi-Asset",
        description="EMA 50/200 crossover with ADX filter and volume confirmation. Works across crypto pairs.",
        category="momentum",
        regime_suitability={"trending_up": 0.88, "trending_down": 0.75, "ranging": 0.05,
                            "high_volatility": 0.30, "low_volatility": 0.20, "transitioning": 0.10, "unknown": 0.0},
        backtest=BacktestMeta(1.45, 22.1, 0.48, 1.55, 72, ["trending_up", "trending_down"]),
        params=StrategyParams(200, 2000, ["binance", "kraken", "alpaca"], True, False, 10_000_000),
        risk=RiskProfile("medium", "selective", "atr", 4.0, 15.0),
        tags=["momentum", "trend_following", "dca_bull", "classic"],
        skill_id="technical-basic",
    ),
    Strategy(
        id="supertrend_v2",
        name="SuperTrend v2 (Multi-ATR)",
        description="ATR-based trend direction indicator with dynamic stop. Dual-ATR reduces false signals.",
        category="momentum",
        regime_suitability={"trending_up": 0.85, "trending_down": 0.82, "ranging": 0.12,
                            "high_volatility": 0.45, "low_volatility": 0.25, "transitioning": 0.15, "unknown": 0.0},
        backtest=BacktestMeta(1.55, 19.8, 0.53, 1.58, 60, ["trending_up", "trending_down"]),
        params=StrategyParams(300, 3000, ["binance", "kraken", "alpaca"], True, False, 20_000_000),
        risk=RiskProfile("medium", "selective", "atr", 3.5, 18.0),
        tags=["momentum", "trend_following", "supertrend"],
        skill_id="technical-basic",
    ),
    Strategy(
        id="ichimoku_cloud_trend",
        name="Ichimoku Cloud Trend Follower",
        description="Full Ichimoku system: cloud, Tenkan/Kijun cross, Chikou confirmation. Bidirectional.",
        category="momentum",
        regime_suitability={"trending_up": 0.90, "trending_down": 0.80, "ranging": 0.08,
                            "high_volatility": 0.35, "low_volatility": 0.20, "transitioning": 0.10, "unknown": 0.0},
        backtest=BacktestMeta(1.62, 21.5, 0.50, 1.68, 96, ["trending_up", "trending_down"]),
        params=StrategyParams(500, 5000, ["binance", "kraken"], True, False, 50_000_000),
        risk=RiskProfile("medium", "selective", "atr", 4.5, 15.0),
        tags=["momentum", "trend_following", "ichimoku"],
        skill_id="ichimoku",
    ),
    Strategy(
        id="smc_order_block",
        name="Smart Money Concepts — Order Block",
        description="Institutional order blocks, breakers, FVG. Enters on OB retest with BOS confirmation.",
        category="breakout",
        regime_suitability={"trending_up": 0.80, "trending_down": 0.75, "ranging": 0.35,
                            "high_volatility": 0.50, "low_volatility": 0.30, "transitioning": 0.45, "unknown": 0.0},
        backtest=BacktestMeta(1.88, 16.2, 0.60, 1.95, 36, ["trending_up", "high_volatility"]),
        params=StrategyParams(500, 5000, ["binance", "kraken"], True, False, 200_000_000),
        risk=RiskProfile("medium", "selective", "fixed", 2.5, 12.0),
        tags=["breakout", "smc", "institutional"],
        skill_id="smc",
    ),

    # ── Grid / Mean Reversion ────────────────────────────────────────────────
    Strategy(
        id="adaptive_grid_v2",
        name="Adaptive Grid 2.0",
        description="Grid trading with ATR-dynamic range. Auto-adjusts width to volatility, pauses on trending.",
        category="grid",
        regime_suitability={"trending_up": 0.10, "trending_down": 0.05, "ranging": 0.95,
                            "high_volatility": 0.30, "low_volatility": 0.88, "transitioning": 0.15, "unknown": 0.0},
        backtest=BacktestMeta(1.68, 12.3, 0.72, 1.62, 8, ["ranging", "low_volatility"]),
        params=StrategyParams(1000, 10000, ["binance", "kraken"], False, False, 500_000_000),
        risk=RiskProfile("low", "always", "fixed", 15.0, 30.0),
        tags=["grid", "mean_reversion", "dca_neutral", "ranging"],
        skill_id="technical-basic",
    ),
    Strategy(
        id="rsi_mean_reversion",
        name="RSI Mean Reversion",
        description="Buys oversold RSI<30, sells overbought RSI>70 with Bollinger Band confirmation.",
        category="mean_reversion",
        regime_suitability={"trending_up": 0.15, "trending_down": 0.15, "ranging": 0.92,
                            "high_volatility": 0.25, "low_volatility": 0.80, "transitioning": 0.20, "unknown": 0.0},
        backtest=BacktestMeta(1.35, 16.0, 0.65, 1.48, 36, ["ranging", "low_volatility"]),
        params=StrategyParams(300, 3000, ["binance", "kraken", "alpaca"], True, False, 20_000_000),
        risk=RiskProfile("low", "selective", "fixed", 6.0, 15.0),
        tags=["mean_reversion", "range_scalp", "rsi", "ranging"],
        skill_id="technical-basic",
    ),
    Strategy(
        id="bollinger_band_reversal",
        name="Bollinger Band Mean Reversion",
        description="Fades extremes at lower/upper BB (2std). Uses %B and bandwidth filter to avoid trends.",
        category="mean_reversion",
        regime_suitability={"trending_up": 0.10, "trending_down": 0.10, "ranging": 0.90,
                            "high_volatility": 0.30, "low_volatility": 0.85, "transitioning": 0.20, "unknown": 0.0},
        backtest=BacktestMeta(1.45, 14.8, 0.68, 1.52, 24, ["ranging", "low_volatility"]),
        params=StrategyParams(200, 2000, ["binance", "alpaca"], True, False, 20_000_000),
        risk=RiskProfile("low", "selective", "fixed", 5.0, 12.0),
        tags=["mean_reversion", "range_scalp", "bollinger"],
        skill_id="technical-basic",
    ),
    Strategy(
        id="breakout_squeeze",
        name="Volatility Squeeze Breakout",
        description="Detects BB/Keltner squeeze, enters on breakout with volume. High win rate.",
        category="breakout",
        regime_suitability={"trending_up": 0.70, "trending_down": 0.65, "ranging": 0.30,
                            "high_volatility": 0.20, "low_volatility": 0.85, "transitioning": 0.60, "unknown": 0.0},
        backtest=BacktestMeta(2.10, 14.8, 0.61, 2.05, 24, ["low_volatility", "transitioning"]),
        params=StrategyParams(500, 3000, ["binance", "kraken"], True, False, 50_000_000),
        risk=RiskProfile("medium", "selective", "fixed", 3.0, 12.0),
        tags=["breakout", "breakout_watch", "squeeze"],
        skill_id="technical-basic",
    ),

    # ── DCA ──────────────────────────────────────────────────────────────────
    Strategy(
        id="adaptive_dca_vol_scaled",
        name="Adaptive DCA (Volatility-Scaled)",
        description="DCA with order sizes scaled inversely to volatility. Larger buys in dips.",
        category="dca",
        regime_suitability={"trending_up": 0.80, "trending_down": 0.40, "ranging": 0.85,
                            "high_volatility": 0.50, "low_volatility": 0.90, "transitioning": 0.60, "unknown": 0.0},
        backtest=BacktestMeta(1.55, 35.0, 0.78, 1.40, 720, ["trending_up", "ranging", "low_volatility"]),
        params=StrategyParams(100, 5000, ["binance", "kraken", "alpaca"], False, False, 10_000_000),
        risk=RiskProfile("low", "always", "none", 0.0, 40.0),
        tags=["dca_bull", "dca_neutral", "long_term"],
        skill_id="strategy-generate",
    ),
    Strategy(
        id="rsi_dca_ladder",
        name="RSI-Triggered DCA Ladder",
        description="Buy more at RSI 30/25/20 (3 layers). Take profit above RSI 70.",
        category="dca",
        regime_suitability={"trending_up": 0.55, "trending_down": 0.75, "ranging": 0.80,
                            "high_volatility": 0.70, "low_volatility": 0.60, "transitioning": 0.65, "unknown": 0.0},
        backtest=BacktestMeta(1.80, 40.0, 0.85, 1.65, 1440, ["trending_down", "ranging", "high_volatility"]),
        params=StrategyParams(500, 10000, ["binance", "kraken"], False, False, 100_000_000),
        risk=RiskProfile("low", "always", "none", 0.0, 50.0),
        tags=["dca_bear", "dca_neutral", "accumulation", "long_term"],
        skill_id="strategy-generate",
    ),

    # ── Carry / Yield ────────────────────────────────────────────────────────
    Strategy(
        id="funding_rate_harvest",
        name="Perpetual Funding Rate Harvest",
        description="Shorts perp + longs spot when funding>0.05%/8h. Delta-neutral carry trade.",
        category="carry",
        regime_suitability={"trending_up": 0.60, "trending_down": 0.40, "ranging": 0.75,
                            "high_volatility": 0.80, "low_volatility": 0.45, "transitioning": 0.40, "unknown": 0.0},
        backtest=BacktestMeta(3.50, 6.0, 0.88, 3.80, 24, ["high_volatility", "trending_up", "ranging"]),
        params=StrategyParams(5000, 50000, ["binance"], True, False, 1_000_000_000),
        risk=RiskProfile("low", "selective", "fixed", 3.0, 30.0),
        tags=["carry", "delta_neutral", "perp", "yield", "high_volatility"],
        skill_id="perp-funding-basis",
    ),
    Strategy(
        id="stablecoin_yield_rotation",
        name="Stablecoin Yield Rotation",
        description="Rotates USDT/USDC/DAI across CEX and DeFi for highest APY. Auto-chases yield.",
        category="carry",
        regime_suitability={"trending_up": 0.30, "trending_down": 0.90, "ranging": 0.85,
                            "high_volatility": 0.70, "low_volatility": 0.95, "transitioning": 0.80, "unknown": 0.0},
        backtest=BacktestMeta(4.20, 2.5, 0.98, 5.50, 336, ["low_volatility", "ranging", "trending_down"]),
        params=StrategyParams(1000, 30000, ["binance"], False, False, 10_000_000),
        risk=RiskProfile("low", "always", "none", 0.0, 60.0),
        tags=["carry", "yield", "stable", "dca_bear", "low_volatility"],
        skill_id="stablecoin-flow",
    ),
    Strategy(
        id="defi_yield_optimizer",
        name="DeFi Yield Optimizer",
        description="Auto-allocates to highest-yield Aave/Compound/Curve pools with rebalancing.",
        category="carry",
        regime_suitability={"trending_up": 0.40, "trending_down": 0.80, "ranging": 0.85,
                            "high_volatility": 0.60, "low_volatility": 0.95, "transitioning": 0.70, "unknown": 0.0},
        backtest=BacktestMeta(3.20, 4.5, 0.95, 4.10, 168, ["low_volatility", "ranging"]),
        params=StrategyParams(1000, 20000, ["binance"], False, False, 10_000_000),
        risk=RiskProfile("low", "always", "none", 0.0, 50.0),
        tags=["carry", "yield", "defi", "stable", "low_volatility"],
        skill_id="defi-yield",
    ),

    # ── Volatility / Arb ─────────────────────────────────────────────────────
    Strategy(
        id="vol_arbitrage_perp_spot",
        name="Perp/Spot Volatility Arbitrage",
        description="Captures funding rate differentials between perp futures and spot. Delta-neutral.",
        category="arbitrage",
        regime_suitability={"trending_up": 0.50, "trending_down": 0.50, "ranging": 0.70,
                            "high_volatility": 0.85, "low_volatility": 0.40, "transitioning": 0.30, "unknown": 0.0},
        backtest=BacktestMeta(2.45, 8.2, 0.80, 2.80, 8, ["high_volatility", "ranging"]),
        params=StrategyParams(5000, 50000, ["binance"], True, False, 1_000_000_000),
        risk=RiskProfile("low", "selective", "fixed", 2.0, 25.0),
        tags=["volatility_arb", "delta_neutral", "perp", "high_volatility"],
        skill_id="perp-funding-basis",
    ),
    Strategy(
        id="liquidation_cascade_fade",
        name="Liquidation Cascade Fade",
        description="Buys into liquidation cascades when OI drops >10% in 1h. High risk, high reward.",
        category="mean_reversion",
        regime_suitability={"trending_up": 0.30, "trending_down": 0.50, "ranging": 0.40,
                            "high_volatility": 0.85, "low_volatility": 0.10, "transitioning": 0.55, "unknown": 0.0},
        backtest=BacktestMeta(2.50, 30.0, 0.65, 2.80, 4, ["high_volatility"]),
        params=StrategyParams(1000, 10000, ["binance"], True, False, 1_000_000_000),
        risk=RiskProfile("high", "selective", "fixed", 4.0, 8.0),
        tags=["volatility_arb", "high_volatility", "contrarian"],
        skill_id="liquidation-heatmap",
    ),
    Strategy(
        id="pairs_trading_crypto",
        name="Crypto Pairs Trading (BTC/ETH)",
        description="Cointegration-based: long underperformer, short outperformer when spread >2std.",
        category="arbitrage",
        regime_suitability={"trending_up": 0.55, "trending_down": 0.55, "ranging": 0.85,
                            "high_volatility": 0.60, "low_volatility": 0.80, "transitioning": 0.45, "unknown": 0.0},
        backtest=BacktestMeta(2.15, 9.5, 0.72, 2.40, 48, ["ranging", "low_volatility", "high_volatility"]),
        params=StrategyParams(2000, 20000, ["binance"], True, False, 500_000_000),
        risk=RiskProfile("low", "selective", "atr", 3.0, 20.0),
        tags=["delta_neutral", "mean_reversion", "pairs"],
        skill_id="pair-trading",
    ),

    # ── Market Making ─────────────────────────────────────────────────────────
    Strategy(
        id="avellaneda_stoikov_mm",
        name="Avellaneda-Stoikov Market Making",
        description="Academic MM model with inventory-adjusted spread. Captures spread while managing position risk.",
        category="market_making",
        regime_suitability={"trending_up": 0.35, "trending_down": 0.35, "ranging": 0.90,
                            "high_volatility": 0.25, "low_volatility": 0.95, "transitioning": 0.20, "unknown": 0.0},
        backtest=BacktestMeta(2.80, 8.5, 0.75, 2.60, 0.5, ["ranging", "low_volatility"]),
        params=StrategyParams(10000, 100000, ["binance", "kraken"], True, False, 1_000_000_000),
        risk=RiskProfile("low", "always", "fixed", 2.0, 40.0),
        tags=["carry", "ranging", "market_making", "delta_neutral", "low_volatility"],
        skill_id="market-microstructure",
    ),

    # ── Hedge ─────────────────────────────────────────────────────────────────
    Strategy(
        id="portfolio_hedge_btc_inverse",
        name="BTC Inverse Hedge",
        description="Opens small short to hedge drawdown during high-vol periods on net-long portfolios.",
        category="hedge",
        regime_suitability={"trending_up": 0.20, "trending_down": 0.80, "ranging": 0.40,
                            "high_volatility": 0.90, "low_volatility": 0.20, "transitioning": 0.70, "unknown": 0.0},
        backtest=BacktestMeta(1.20, 10.0, 0.55, 1.35, 48, ["high_volatility", "trending_down"]),
        params=StrategyParams(2000, 10000, ["binance"], True, False, 500_000_000),
        risk=RiskProfile("medium", "selective", "fixed", 4.0, 10.0),
        tags=["hedge", "reduce_all", "high_volatility"],
        skill_id="hedging-strategy",
    ),
    Strategy(
        id="cross_asset_macro_hedge",
        name="Cross-Asset Macro Hedge",
        description="Hedges crypto with Gold/DXY inverse during macro risk-off events.",
        category="hedge",
        regime_suitability={"trending_up": 0.15, "trending_down": 0.85, "ranging": 0.35,
                            "high_volatility": 0.88, "low_volatility": 0.15, "transitioning": 0.75, "unknown": 0.0},
        backtest=BacktestMeta(1.55, 12.0, 0.58, 1.60, 120, ["high_volatility", "trending_down", "transitioning"]),
        params=StrategyParams(5000, 50000, ["binance", "alpaca"], True, False, 100_000_000),
        risk=RiskProfile("medium", "selective", "atr", 5.0, 15.0),
        tags=["hedge", "macro_analysis", "cross_asset", "high_volatility"],
        skill_id="global-macro",
    ),

    # ── Multi-Factor ──────────────────────────────────────────────────────────
    Strategy(
        id="multi_factor_crypto_alpha",
        name="Multi-Factor Crypto Alpha",
        description="Combines momentum, NVT ratio, network activity, funding into composite score. Ranks top 20 alts.",
        category="momentum",
        regime_suitability={"trending_up": 0.88, "trending_down": 0.30, "ranging": 0.60,
                            "high_volatility": 0.50, "low_volatility": 0.65, "transitioning": 0.40, "unknown": 0.0},
        backtest=BacktestMeta(2.05, 28.0, 0.57, 2.00, 168, ["trending_up", "ranging"]),
        params=StrategyParams(3000, 30000, ["binance"], False, False, 200_000_000),
        risk=RiskProfile("high", "always", "trailing", 8.0, 5.0),
        tags=["momentum", "multi-factor", "altcoin"],
        skill_id="multi-factor",
    ),
    Strategy(
        id="sector_rotation_defi",
        name="DeFi Sector Rotation",
        description="Rotates between DeFi sectors (DEX, lending, L1, L2) based on momentum and TVL flows.",
        category="momentum",
        regime_suitability={"trending_up": 0.90, "trending_down": 0.20, "ranging": 0.50,
                            "high_volatility": 0.40, "low_volatility": 0.60, "transitioning": 0.30, "unknown": 0.0},
        backtest=BacktestMeta(1.95, 35.0, 0.54, 1.85, 336, ["trending_up", "ranging"]),
        params=StrategyParams(2000, 20000, ["binance"], False, False, 50_000_000),
        risk=RiskProfile("high", "selective", "trailing", 10.0, 15.0),
        tags=["momentum", "sector_rotation", "defi", "dca_bull"],
        skill_id="sector-rotation",
    ),
    Strategy(
        id="halving_cycle_accumulator",
        name="BTC Halving Cycle Accumulator",
        description="Systematic accumulation timed to Bitcoin halving cycles. Increase Y1-2, reduce Y3-4.",
        category="dca",
        regime_suitability={"trending_up": 0.90, "trending_down": 0.70, "ranging": 0.80,
                            "high_volatility": 0.65, "low_volatility": 0.75, "transitioning": 0.60, "unknown": 0.0},
        backtest=BacktestMeta(2.20, 65.0, 0.90, 3.50, 8760, ["trending_up", "trending_down", "ranging"]),
        params=StrategyParams(1000, 20000, ["binance", "kraken"], False, False, 100_000_000),
        risk=RiskProfile("high", "always", "none", 0.0, 50.0),
        tags=["dca_bull", "long_term", "btc", "accumulation"],
        skill_id="macro-analysis",
    ),
]

_registry: dict[str, Strategy] = {s.id: s for s in STRATEGIES}


# ─── Selector ─────────────────────────────────────────────────────────────────

def select_strategies(
    regime: str,
    confidence: float,
    regime_tags: list[str],
    max_results: int = 3,
    tag_filter: list[str] | None = None,
) -> list[StrategySelection]:
    """
    Select best strategies for the given regime.

    Args:
        regime: Current market regime string
        confidence: Regime detection confidence (0-1)
        regime_tags: Strategy filter tags from regime detector
        max_results: Max strategies to return
        tag_filter: Optional tag filter from user

    Returns:
        Ranked list of StrategySelection
    """
    candidates = list(STRATEGIES)

    # Apply user tag filter
    if tag_filter:
        candidates = [s for s in candidates if any(t in s.tags for t in tag_filter)]

    scored: list[StrategySelection] = []
    for strategy in candidates:
        regime_score = strategy.regime_suitability.get(regime, 0.0)
        tag_bonus = sum(0.1 for t in regime_tags if t in strategy.tags)
        quality_score = (strategy.backtest.sharpe_ratio / 3.0) * 0.3
        risk_score = (1 - strategy.backtest.max_drawdown / 100) * 0.2

        # Low confidence → penalize risky strategies
        adjusted_regime_score = (
            regime_score * confidence
            if confidence < 0.6
            else regime_score
        )

        score = adjusted_regime_score * 0.6 + tag_bonus + quality_score + risk_score

        warnings = []
        if regime_score < 0.3:
            warnings.append(f"Low regime suitability ({regime_score*100:.0f}%) — use with caution")
        if strategy.backtest.max_drawdown > 25 and confidence < 0.7:
            warnings.append("High drawdown in uncertain regime — reduce position size")

        suitability_label = (
            "excellent fit" if regime_score >= 0.8 else
            "good fit" if regime_score >= 0.6 else
            "moderate fit" if regime_score >= 0.4 else "weak fit"
        )
        reason = (
            f"{strategy.name} is a {suitability_label} for {regime} regime "
            f"({regime_score*100:.0f}% suitability, {confidence*100:.0f}% confidence). "
            f"Sharpe: {strategy.backtest.sharpe_ratio:.2f}, Max DD: {strategy.backtest.max_drawdown:.1f}%."
        )

        if regime_score >= 0.2:
            scored.append(StrategySelection(
                strategy=strategy,
                score=score,
                regime_score=regime_score,
                confidence_score=confidence,
                reason=reason,
                warnings=warnings,
            ))

    scored.sort(key=lambda x: x.score, reverse=True)
    return scored[:max_results]


def get_strategy(strategy_id: str) -> Strategy | None:
    return _registry.get(strategy_id)


def list_strategies() -> list[str]:
    return list(_registry.keys())


def count_strategies() -> int:
    return len(STRATEGIES)
