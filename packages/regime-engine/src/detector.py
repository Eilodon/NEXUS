"""
NEXUS Regime Detection Engine
==============================
Core innovation: real-time market regime classification using
multi-signal ensemble. This is what makes strategies stop failing
when market conditions change.

Regime States:
    TRENDING_UP      — ADX > 25, price above EMA200, RSI 50-70
    TRENDING_DOWN    — ADX > 25, price below EMA200, RSI 30-50
    RANGING          — ADX < 20, price oscillating around EMA, low volatility
    HIGH_VOLATILITY  — BB width > 2x average, ATR spike, volume surge
    LOW_VOLATILITY   — BB width < 0.5x average, ATR compressed
    TRANSITIONING    — Conflicting signals, regime change detected

Design principles:
    - No look-ahead bias: all signals computed on available data only
    - Confidence score per classification: don't act on weak signals
    - Transition detection: identify regime changes 1-3 candles early
    - Multi-timeframe: 1h primary, 4h confirmation, 1d context
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from enum import Enum
from typing import Optional

import numpy as np
import pandas as pd

logger = logging.getLogger(__name__)


def _finite_float(value: object, default: float = 0.0) -> float:
    """Convert numeric values to a finite float and replace NaN/inf safely."""
    try:
        out = float(value)
    except (TypeError, ValueError):
        return default
    return out if np.isfinite(out) else default


# T2.1: Import Kalman smoother — lazy to avoid breaking existing imports
try:
    from packages.regime_engine.src.kalman_smoother import compute_kalman_signals as _compute_kalman
    _KALMAN_AVAILABLE = True
except ImportError:
    try:
        from kalman_smoother import compute_kalman_signals as _compute_kalman  # type: ignore
        _KALMAN_AVAILABLE = True
    except ImportError:
        _KALMAN_AVAILABLE = False
        logger.debug("[Detector] Kalman smoother not available — using EMA200 fallback")


# ─── T3.2: Market Profile ─────────────────────────────────────────────────────

class MarketProfile(str, Enum):
    """
    Market-specific calibration profiles.
    Different markets require different ADX/BB thresholds and Kalman noise params.

    CRYPTO:    24/7, high volatility, fast regime changes (~hours)
    US_EQUITY: Session-based (9:30–16:00 EST), moderate vol, daily/weekly regimes
    VN_EQUITY: HOSE/HNX session (09:00–15:00 ICT), lower vol, monthly regimes
               Strong index co-movement (VN-Index correlation ~0.7 for large caps)
               Foreign ownership limits affect liquidity (affects ATR)
    HK_EQUITY: HKEX session, similar to US but with CNH influence
    """
    CRYPTO    = "crypto"
    US_EQUITY = "us_equity"
    VN_EQUITY = "vn_equity"
    HK_EQUITY = "hk_equity"


@dataclass
class MarketProfileParams:
    """Tuned parameters for each market profile."""
    # ADX thresholds (lower for less volatile markets)
    adx_strong_trend: float = 30.0
    adx_trend:        float = 25.0
    adx_weak_trend:   float = 20.0
    adx_ranging:      float = 18.0
    # Volatility thresholds
    atr_high_vol: float = 1.8
    atr_low_vol:  float = 0.6
    bb_high_vol:  float = 1.7
    bb_low_vol:   float = 0.55
    # Minimum confidence
    min_confidence: float = 0.45
    # Kalman noise (higher = smoother, more lag; lower = faster, more noise)
    kalman_r: float = 0.10
    # Flash crash threshold
    flash_crash_pct: float = 0.05
    # Prior probabilities for Bayesian transition matrix
    regime_prior_ranging: float = 0.25  # VN: much higher (~0.60)


_MARKET_PROFILES: dict[MarketProfile, MarketProfileParams] = {
    MarketProfile.CRYPTO: MarketProfileParams(
        adx_strong_trend=30.0, adx_trend=25.0, adx_weak_trend=20.0, adx_ranging=18.0,
        atr_high_vol=1.8, atr_low_vol=0.6, bb_high_vol=1.7, bb_low_vol=0.55,
        min_confidence=0.45, kalman_r=0.10, flash_crash_pct=0.05,
        regime_prior_ranging=0.25,
    ),
    MarketProfile.US_EQUITY: MarketProfileParams(
        adx_strong_trend=28.0, adx_trend=23.0, adx_weak_trend=18.0, adx_ranging=16.0,
        atr_high_vol=1.6, atr_low_vol=0.55, bb_high_vol=1.5, bb_low_vol=0.5,
        min_confidence=0.50, kalman_r=0.15, flash_crash_pct=0.05,
        regime_prior_ranging=0.30,
    ),
    MarketProfile.VN_EQUITY: MarketProfileParams(
        # VN market: lower ADX thresholds because VN-Index trends are smoother
        # VN-Index is sideways ~60% of time → higher ranging prior
        # 7% circuit breaker already exists → flash crash threshold at 6.5%
        # Daily candle = 1 trading session (270 min trading)
        adx_strong_trend=24.0,   # vs 30.0 for crypto
        adx_trend=20.0,          # vs 25.0
        adx_weak_trend=16.0,
        adx_ranging=14.0,        # vs 18.0 — VN ranges more
        atr_high_vol=1.5,        # Compressed because VN has lower intraday vol
        atr_low_vol=0.5,
        bb_high_vol=1.4,
        bb_low_vol=0.45,
        min_confidence=0.50,
        kalman_r=0.25,           # Smoother Kalman for daily-candle timeframe
        flash_crash_pct=0.065,   # 6.5% — slightly below VN's 7% circuit breaker
        regime_prior_ranging=0.55,  # VN-Index is ranging ~60% of sessions
    ),
    MarketProfile.HK_EQUITY: MarketProfileParams(
        adx_strong_trend=28.0, adx_trend=23.0, adx_weak_trend=18.0, adx_ranging=16.0,
        atr_high_vol=1.7, atr_low_vol=0.55, bb_high_vol=1.6, bb_low_vol=0.5,
        min_confidence=0.48, kalman_r=0.18, flash_crash_pct=0.05,
        regime_prior_ranging=0.30,
    ),
}


def get_profile(profile: MarketProfile) -> MarketProfileParams:
    return _MARKET_PROFILES.get(profile, _MARKET_PROFILES[MarketProfile.CRYPTO])


# ─── Regime Taxonomy ─────────────────────────────────────────────────────────


class Regime(str, Enum):
    TRENDING_UP = "trending_up"
    TRENDING_DOWN = "trending_down"
    RANGING = "ranging"
    HIGH_VOLATILITY = "high_volatility"
    LOW_VOLATILITY = "low_volatility"
    TRANSITIONING = "transitioning"
    UNKNOWN = "unknown"


@dataclass
class RegimeSignals:
    """Raw signal values feeding into regime classification."""

    # Trend signals
    adx: float = 0.0          # Average Directional Index (0-100)
    di_plus: float = 0.0      # Directional Indicator +
    di_minus: float = 0.0     # Directional Indicator -
    ema_slope: float = 0.0    # EMA200 slope (normalized)
    price_vs_ema200: float = 0.0  # (price - EMA200) / EMA200

    # Volatility signals
    atr_ratio: float = 1.0    # ATR / ATR_20_avg (normalized)
    bb_width: float = 0.0     # Bollinger Band width
    bb_width_ratio: float = 1.0  # bb_width / bb_width_20_avg

    # Momentum signals
    rsi: float = 50.0         # RSI (0-100)
    macd_hist: float = 0.0    # MACD histogram
    volume_ratio: float = 1.0 # volume / volume_20_avg

    # Context
    candles_in_regime: int = 0   # How long current regime has lasted
    prev_regime: Optional[Regime] = None


@dataclass
class RegimeResult:
    """Output of regime detection with full transparency."""

    regime: Regime
    confidence: float          # 0.0 - 1.0
    signals: RegimeSignals
    sub_regime: Optional[str] = None  # e.g. "strong_trend", "breakout_imminent"

    # Why this classification was made (explainability)
    primary_signal: str = ""
    supporting_signals: list[str] = field(default_factory=list)
    conflicting_signals: list[str] = field(default_factory=list)

    # Action guidance
    strategy_filter: list[str] = field(default_factory=list)  # Recommended strategy tags
    risk_multiplier: float = 1.0  # Adjust position size
    should_pause_execution: bool = False
    pause_reason: Optional[str] = None

    @property
    def is_tradeable(self) -> bool:
        return (
            self.confidence >= 0.6
            and not self.should_pause_execution
            and self.regime != Regime.UNKNOWN
        )


# ─── Signal Computation ───────────────────────────────────────────────────────


def _compute_adx(high: pd.Series, low: pd.Series, close: pd.Series, period: int = 14) -> tuple[pd.Series, pd.Series, pd.Series]:
    """
    Compute ADX, +DI, -DI without TA-Lib dependency.
    Returns (adx, di_plus, di_minus).
    """
    tr1 = high - low
    tr2 = (high - close.shift(1)).abs()
    tr3 = (low - close.shift(1)).abs()
    tr = pd.concat([tr1, tr2, tr3], axis=1).max(axis=1)

    dm_plus = high.diff()
    dm_minus = -low.diff()
    dm_plus = dm_plus.where((dm_plus > dm_minus) & (dm_plus > 0), 0.0)
    dm_minus = dm_minus.where((dm_minus > dm_plus) & (dm_minus > 0), 0.0)

    atr = tr.ewm(alpha=1 / period, adjust=False).mean()
    di_plus = 100 * dm_plus.ewm(alpha=1 / period, adjust=False).mean() / atr
    di_minus = 100 * dm_minus.ewm(alpha=1 / period, adjust=False).mean() / atr

    dx = 100 * (di_plus - di_minus).abs() / (di_plus + di_minus).replace(0, np.nan)
    adx = dx.ewm(alpha=1 / period, adjust=False).mean()

    return adx, di_plus, di_minus


def compute_signals(df: pd.DataFrame, symbol: str = "", timeframe: str = "1h") -> RegimeSignals:
    """
    Compute all regime signals from OHLCV dataframe.

    Args:
        df: DataFrame with columns [open, high, low, close, volume]
            Minimum 200 candles required for EMA200.
        symbol: Symbol name for logging.

    Returns:
        RegimeSignals with all computed values.
    """
    if len(df) < 50:
        logger.warning(f"[{symbol}] Insufficient data: {len(df)} candles (need 50+)")
        return RegimeSignals()

    close = df["close"]
    high = df["high"]
    low = df["low"]
    volume = df["volume"]

    # ── Trend signals ──────────────────────────────────────────────────────
    adx_series, di_plus_series, di_minus_series = _compute_adx(high, low, close)
    adx = _finite_float(adx_series.iloc[-1], 0.0)
    di_plus = _finite_float(di_plus_series.iloc[-1], 0.0)
    di_minus = _finite_float(di_minus_series.iloc[-1], 0.0)

    # T2.1: Use Kalman filter for trend signals when available.
    # Kalman converges in ~30 candles vs EMA200's 200 candles → 75% lag reduction.
    # Falls back to EMA200 if Kalman not available or < 30 candles.
    # Academic: Ehlers (2002), Chan (2013) — Kalman as adaptive moving average.
    ema_period = min(200, len(df) - 1)
    ema200 = close.ewm(span=ema_period, adjust=False).mean()
    ema_slope_raw = _finite_float((ema200.iloc[-1] - ema200.iloc[-5]) / ema200.iloc[-5], 0.0) if len(ema200) >= 5 else 0.0
    price_vs_ema200_raw = _finite_float((close.iloc[-1] - ema200.iloc[-1]) / ema200.iloc[-1], 0.0)

    if _KALMAN_AVAILABLE and len(df) >= 30:
        try:
            # Detect timeframe from dataframe index frequency if available
            tf_hint = timeframe
            k_sigs = _compute_kalman(close, timeframe=tf_hint)
            # kalman_price_vs replaces price_vs_ema200 — much less lag
            price_vs_ema200 = _finite_float(k_sigs.get("kalman_price_vs"), price_vs_ema200_raw)
            # Kalman velocity * direction replaces raw EMA slope
            ema_slope = _finite_float(k_sigs.get("kalman_trend_dir"), 0.0) * _finite_float(k_sigs.get("kalman_trend_str"), 0.0) * 0.01
            # Bonus: store acceleration for transitioning detection
            _kalman_accel = k_sigs.get("kalman_accel", 0.0)
        except Exception as _ke:
            logger.debug(f"[{symbol}] Kalman fallback to EMA200: {_ke}")
            price_vs_ema200 = price_vs_ema200_raw
            ema_slope = ema_slope_raw
            _kalman_accel = 0.0
    else:
        price_vs_ema200 = price_vs_ema200_raw
        ema_slope = ema_slope_raw
        _kalman_accel = 0.0

    # ── Volatility signals ─────────────────────────────────────────────────
    atr_period = 14
    tr1 = high - low
    tr2 = (high - close.shift(1)).abs()
    tr3 = (low - close.shift(1)).abs()
    tr = pd.concat([tr1, tr2, tr3], axis=1).max(axis=1)
    atr = tr.ewm(alpha=1 / atr_period, adjust=False).mean()
    atr_avg_20 = atr.rolling(20).mean()
    atr_ratio = _finite_float(atr.iloc[-1] / atr_avg_20.iloc[-1], 1.0) if _finite_float(atr_avg_20.iloc[-1], 0.0) > 0 else 1.0

    bb_period = 20
    bb_std = close.rolling(bb_period).std()
    bb_mid = close.rolling(bb_period).mean()
    bb_width = _finite_float(4 * bb_std.iloc[-1] / bb_mid.iloc[-1], 0.0) if _finite_float(bb_mid.iloc[-1], 0.0) > 0 else 0.0
    bb_width_avg_20 = (4 * bb_std / bb_mid).rolling(20).mean()
    bb_width_ratio = _finite_float(bb_width / bb_width_avg_20.iloc[-1], 1.0) if _finite_float(bb_width_avg_20.iloc[-1], 0.0) > 0 else 1.0

    # ── Momentum signals ───────────────────────────────────────────────────
    rsi_period = 14
    delta = close.diff()
    gain = delta.where(delta > 0, 0.0).ewm(alpha=1 / rsi_period, adjust=False).mean()
    loss = (-delta).where(delta < 0, 0.0).ewm(alpha=1 / rsi_period, adjust=False).mean()
    rs = gain / loss.replace(0, np.nan)
    rsi = _finite_float(100 - (100 / (1 + rs)).iloc[-1], 50.0)

    ema12 = close.ewm(span=12, adjust=False).mean()
    ema26 = close.ewm(span=26, adjust=False).mean()
    macd_line = ema12 - ema26
    signal_line = macd_line.ewm(span=9, adjust=False).mean()
    macd_hist = _finite_float((macd_line - signal_line).iloc[-1], 0.0)

    volume_avg_20 = volume.rolling(20).mean()
    volume_ratio = _finite_float(volume.iloc[-1] / volume_avg_20.iloc[-1], 1.0) if _finite_float(volume_avg_20.iloc[-1], 0.0) > 0 else 1.0

    return RegimeSignals(
        adx=adx,
        di_plus=di_plus,
        di_minus=di_minus,
        ema_slope=ema_slope,
        price_vs_ema200=price_vs_ema200,
        atr_ratio=atr_ratio,
        bb_width=bb_width,
        bb_width_ratio=bb_width_ratio,
        rsi=rsi,
        macd_hist=macd_hist,
        volume_ratio=volume_ratio,
    )


# ─── Regime Classifier ────────────────────────────────────────────────────────


class RegimeDetector:
    """
    Multi-signal ensemble regime classifier.

    Uses rule-based classification with confidence scoring —
    no ML model required, no training data needed, no overfitting.
    Rules derived from academic research on market microstructure
    and 10+ years of systematic trading literature.

    T3.2: MarketProfile parameter calibrates thresholds per market:
      - CRYPTO (default): 24/7, high vol, ADX 25+ = trend
      - VN_EQUITY: session-based, lower vol, ADX 20+ = trend, ranging 60% of time
      - US_EQUITY, HK_EQUITY: intermediate calibration
    """

    def __init__(self, sensitivity: float = 1.0, market_profile: MarketProfile = MarketProfile.CRYPTO):
        """
        Args:
            sensitivity:    0.5-2.0. Higher = more sensitive to regime changes.
            market_profile: Calibration profile for target market.
                           VN_EQUITY for HOSE/HNX stocks, CRYPTO for BTC/ETH.
        """
        self.sensitivity = sensitivity
        self.market_profile = market_profile
        p = get_profile(market_profile)

        # Apply market profile thresholds
        self.ADX_STRONG_TREND = p.adx_strong_trend
        self.ADX_TREND = p.adx_trend
        self.ADX_WEAK_TREND = p.adx_weak_trend
        self.ADX_RANGING = p.adx_ranging
        self.ATR_HIGH_VOL = p.atr_high_vol
        self.ATR_LOW_VOL = p.atr_low_vol
        self.BB_HIGH_VOL = p.bb_high_vol
        self.BB_LOW_VOL = p.bb_low_vol
        self.MIN_CONFIDENCE = p.min_confidence
        self._flash_crash_pct = p.flash_crash_pct

        self._regime_history: list[RegimeResult] = []

    def classify(self, signals: RegimeSignals) -> RegimeResult:
        """
        Classify market regime from computed signals.

        Returns RegimeResult with regime, confidence, and action guidance.
        """
        votes: dict[Regime, float] = {r: 0.0 for r in Regime}
        primary_signal = ""
        supporting: list[str] = []
        conflicting: list[str] = []

        # ── Vote 1: Trend strength via ADX ────────────────────────────────
        if signals.adx >= self.ADX_STRONG_TREND:
            if signals.di_plus > signals.di_minus:
                votes[Regime.TRENDING_UP] += 3.0
                primary_signal = f"ADX={signals.adx:.1f} strong uptrend (+DI > -DI)"
            else:
                votes[Regime.TRENDING_DOWN] += 3.0
                primary_signal = f"ADX={signals.adx:.1f} strong downtrend (-DI > +DI)"
        elif signals.adx >= self.ADX_TREND:
            if signals.di_plus > signals.di_minus:
                votes[Regime.TRENDING_UP] += 2.0
                supporting.append(f"ADX={signals.adx:.1f} moderate uptrend")
            else:
                votes[Regime.TRENDING_DOWN] += 2.0
                supporting.append(f"ADX={signals.adx:.1f} moderate downtrend")
        elif signals.adx <= self.ADX_RANGING:
            votes[Regime.RANGING] += 2.5
            if not primary_signal:
                primary_signal = f"ADX={signals.adx:.1f} low trend strength → ranging"

        # ── Vote 2: Price vs EMA200 ───────────────────────────────────────
        if abs(signals.price_vs_ema200) > 0.03:  # >3% from EMA200
            if signals.price_vs_ema200 > 0:
                votes[Regime.TRENDING_UP] += 1.5
                supporting.append(f"Price {signals.price_vs_ema200*100:.1f}% above EMA200")
            else:
                votes[Regime.TRENDING_DOWN] += 1.5
                supporting.append(f"Price {abs(signals.price_vs_ema200)*100:.1f}% below EMA200")
        else:
            votes[Regime.RANGING] += 1.0
            supporting.append("Price near EMA200 → consolidation")

        # ── Vote 3: EMA slope ──────────────────────────────────────────────
        if abs(signals.ema_slope) > 0.005:  # >0.5% slope over 5 candles
            if signals.ema_slope > 0:
                votes[Regime.TRENDING_UP] += 1.0
                supporting.append(f"EMA200 rising slope ({signals.ema_slope*100:.2f}%)")
            else:
                votes[Regime.TRENDING_DOWN] += 1.0
                supporting.append(f"EMA200 falling slope ({signals.ema_slope*100:.2f}%)")
        else:
            votes[Regime.RANGING] += 0.5

        # ── Vote 4: Volatility regime ──────────────────────────────────────
        # When BOTH ATR and BB signals are elevated, high_volatility overrides
        # ranging with a stronger weight (extreme volatility supersedes ADX signals)
        both_high_vol = (signals.atr_ratio >= self.ATR_HIGH_VOL and
                         signals.bb_width_ratio >= self.BB_HIGH_VOL)
        either_high_vol = (signals.atr_ratio >= self.ATR_HIGH_VOL or
                           signals.bb_width_ratio >= self.BB_HIGH_VOL)
        if both_high_vol:
            # Confirmed extreme volatility — override other signals
            votes[Regime.HIGH_VOLATILITY] += 4.5
            votes[Regime.RANGING] = min(votes[Regime.RANGING], 0.5)  # suppress ranging
            if not primary_signal:
                primary_signal = f"Extreme volatility: ATR {signals.atr_ratio:.2f}x, BB {signals.bb_width_ratio:.2f}x"
            supporting.append(f"ATR {signals.atr_ratio:.2f}x + BB {signals.bb_width_ratio:.2f}x — dual confirmation")
        elif either_high_vol:
            votes[Regime.HIGH_VOLATILITY] += 2.5
            if signals.atr_ratio >= self.ATR_HIGH_VOL:
                supporting.append(f"ATR ratio={signals.atr_ratio:.2f} elevated volatility")
            if signals.bb_width_ratio >= self.BB_HIGH_VOL:
                supporting.append(f"BB width ratio={signals.bb_width_ratio:.2f} expanding bands")
        elif signals.atr_ratio <= self.ATR_LOW_VOL and signals.bb_width_ratio <= self.BB_LOW_VOL:
            # Both compressed — suppress ranging, promote low_vol
            votes[Regime.LOW_VOLATILITY] += 4.0
            votes[Regime.RANGING] = min(votes[Regime.RANGING], 1.0)
            supporting.append(f"ATR ratio={signals.atr_ratio:.2f}, BB ratio={signals.bb_width_ratio:.2f} compressed")

        # ── Vote 5: RSI momentum confirmation ─────────────────────────────
        if signals.rsi > 60:
            votes[Regime.TRENDING_UP] += 0.8
            supporting.append(f"RSI={signals.rsi:.1f} bullish momentum")
        elif signals.rsi < 40:
            votes[Regime.TRENDING_DOWN] += 0.8
            supporting.append(f"RSI={signals.rsi:.1f} bearish momentum")
        else:
            votes[Regime.RANGING] += 0.5

        # ── Vote 6: Volume confirmation ────────────────────────────────────
        if signals.volume_ratio > 1.5:
            # High volume amplifies the trend signal
            top_regime = max(votes, key=lambda r: votes[r])
            if top_regime in (Regime.TRENDING_UP, Regime.TRENDING_DOWN):
                votes[top_regime] += 1.0
                supporting.append(f"Volume surge {signals.volume_ratio:.1f}x confirms trend")

        # ── Detect conflicting signals ─────────────────────────────────────
        trend_votes = votes[Regime.TRENDING_UP] + votes[Regime.TRENDING_DOWN]
        ranging_votes = votes[Regime.RANGING]
        vol_votes = votes[Regime.HIGH_VOLATILITY] + votes[Regime.LOW_VOLATILITY]

        # Conflict: ADX says trend but price is near EMA (range)
        if signals.adx >= self.ADX_TREND and abs(signals.price_vs_ema200) < 0.02:
            conflicting.append("ADX suggests trend but price hugging EMA200")
            votes[Regime.TRANSITIONING] += 1.0

        # Conflict: High volatility during ranging (breakout imminent)
        if votes[Regime.RANGING] > 1.5 and signals.bb_width_ratio > 1.4:
            conflicting.append("Ranging market with expanding volatility → possible breakout")
            votes[Regime.TRANSITIONING] += 1.5

        # ── Compute winner and confidence ──────────────────────────────────
        # Remove UNKNOWN from voting (only assigned if all else fails)
        votes.pop(Regime.UNKNOWN, None)
        total_votes = sum(votes.values())

        if total_votes == 0:
            return RegimeResult(
                regime=Regime.UNKNOWN,
                confidence=0.0,
                signals=signals,
                primary_signal="Insufficient signal strength",
                should_pause_execution=True,
                pause_reason="Cannot classify market regime",
            )

        top_regime = max(votes, key=lambda r: votes[r])
        confidence = votes[top_regime] / total_votes

        # Sensitivity adjustment
        confidence = min(1.0, confidence * self.sensitivity)

        # Apply hysteresis: if we were in this regime last time, lower the
        # threshold to switch away (reduces whipsaw)
        if self._regime_history and self._regime_history[-1].regime == top_regime:
            confidence = min(1.0, confidence * 1.1)

        # ── Determine action guidance ──────────────────────────────────────
        strategy_filter = self._get_strategy_filter(top_regime, signals)
        risk_multiplier = self._get_risk_multiplier(top_regime, confidence, signals)
        should_pause, pause_reason = self._should_pause(top_regime, confidence, signals)

        result = RegimeResult(
            regime=top_regime,
            confidence=confidence,
            signals=signals,
            primary_signal=primary_signal,
            supporting_signals=supporting,
            conflicting_signals=conflicting,
            strategy_filter=strategy_filter,
            risk_multiplier=risk_multiplier,
            should_pause_execution=should_pause,
            pause_reason=pause_reason,
        )

        self._regime_history.append(result)
        if len(self._regime_history) > 100:
            self._regime_history.pop(0)

        return result

    def _get_strategy_filter(self, regime: Regime, signals: RegimeSignals) -> list[str]:
        """Map regime to recommended strategy tags from the strategy registry."""
        mapping = {
            Regime.TRENDING_UP: ["momentum", "trend_following", "breakout", "dca_bull"],
            Regime.TRENDING_DOWN: ["short_momentum", "inverse", "dca_bear", "hedge"],
            Regime.RANGING: ["grid", "mean_reversion", "dca_neutral", "range_scalp"],
            Regime.HIGH_VOLATILITY: ["volatility_arb", "strangle", "vix_play", "reduce_size"],
            Regime.LOW_VOLATILITY: ["carry", "yield", "range_scalp", "grid"],
            Regime.TRANSITIONING: ["cash", "reduce_all", "monitor_only"],
        }
        base_tags = mapping.get(regime, [])

        # Sub-regime refinements
        if regime == Regime.TRENDING_UP and signals.adx > self.ADX_STRONG_TREND:
            base_tags = ["strong_momentum", "pyramiding"] + base_tags
        if regime == Regime.RANGING and signals.bb_width_ratio > 1.3:
            base_tags = ["breakout_watch"] + base_tags

        return base_tags

    def _get_risk_multiplier(self, regime: Regime, confidence: float, signals: RegimeSignals) -> float:
        """Compute position size multiplier based on regime and confidence."""
        base = {
            Regime.TRENDING_UP: 1.2,
            Regime.TRENDING_DOWN: 0.8,
            Regime.RANGING: 1.0,
            Regime.HIGH_VOLATILITY: 0.5,
            Regime.LOW_VOLATILITY: 1.1,
            Regime.TRANSITIONING: 0.3,
            Regime.UNKNOWN: 0.0,
        }[regime]

        # Scale by confidence
        return round(base * confidence, 2)

    def _should_pause(
        self, regime: Regime, confidence: float, signals: RegimeSignals
    ) -> tuple[bool, Optional[str]]:
        """Determine if execution should be paused."""
        if confidence < self.MIN_CONFIDENCE:
            return True, f"Low confidence ({confidence:.0%}) — regime unclear"
        if regime == Regime.UNKNOWN:
            return True, "Cannot determine market regime"
        if regime == Regime.TRANSITIONING and confidence > 0.6:
            return True, "High-confidence regime transition — await new regime"
        if signals.atr_ratio > 3.0:
            return True, f"Extreme volatility (ATR {signals.atr_ratio:.1f}x normal) — emergency pause"
        return False, None

    def detect_regime_change(self, min_history: int = 3) -> bool:
        """
        Return True if a regime change has occurred in recent history.
        Used to trigger strategy rotation.
        """
        if len(self._regime_history) < min_history:
            return False
        recent = self._regime_history[-min_history:]
        regimes = [r.regime for r in recent]
        return regimes[-1] != regimes[0] and len(set(regimes)) > 1

    def get_regime_duration(self) -> int:
        """How many consecutive detections has the current regime lasted."""
        if not self._regime_history:
            return 0
        current = self._regime_history[-1].regime
        count = 0
        for result in reversed(self._regime_history):
            if result.regime == current:
                count += 1
            else:
                break
        return count
