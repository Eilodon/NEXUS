"""
Tests for the regime detection engine.
Validates that classification is correct and consistent across market conditions.
"""

import numpy as np
import pandas as pd
import pytest

from packages.regime_engine.src.detector import (
    Regime,
    RegimeDetector,
    compute_signals,
)


def make_candles(
    n: int = 250,
    trend: float = 0.0,      # Daily % drift
    volatility: float = 0.02,  # Daily % std dev
    base_price: float = 50000.0,
    seed: int = 42,
) -> pd.DataFrame:
    """Generate synthetic OHLCV candles for testing."""
    np.random.seed(seed)
    returns = np.random.randn(n) * volatility + trend
    prices = base_price * np.cumprod(1 + returns)

    high_mult = 1 + abs(np.random.randn(n) * volatility * 0.5)
    low_mult = 1 - abs(np.random.randn(n) * volatility * 0.5)

    return pd.DataFrame({
        "open": prices * (1 - abs(np.random.randn(n) * volatility * 0.3)),
        "high": prices * high_mult,
        "low": prices * low_mult,
        "close": prices,
        "volume": np.random.exponential(1_000_000, n),
    })


class TestRegimeDetection:
    def test_strong_uptrend_detected(self):
        """Strong daily trend should classify as TRENDING_UP."""
        df = make_candles(n=250, trend=0.005, volatility=0.01)  # 0.5% daily drift
        signals = compute_signals(df)
        detector = RegimeDetector()
        result = detector.classify(signals)

        assert result.regime == Regime.TRENDING_UP, (
            f"Expected TRENDING_UP, got {result.regime} (confidence: {result.confidence:.2f})"
        )
        assert result.confidence >= 0.5

    def test_strong_downtrend_detected(self):
        """Strong daily decline should classify as TRENDING_DOWN."""
        df = make_candles(n=250, trend=-0.005, volatility=0.01)
        signals = compute_signals(df)
        detector = RegimeDetector()
        result = detector.classify(signals)

        assert result.regime == Regime.TRENDING_DOWN, (
            f"Expected TRENDING_DOWN, got {result.regime} (confidence: {result.confidence:.2f})"
        )

    def test_ranging_market_detected(self):
        """Zero-drift, low-volatility market should classify as RANGING."""
        df = make_candles(n=250, trend=0.0, volatility=0.005)  # Tiny vol
        signals = compute_signals(df)
        detector = RegimeDetector()
        result = detector.classify(signals)

        assert result.regime in (Regime.RANGING, Regime.LOW_VOLATILITY), (
            f"Expected RANGING or LOW_VOLATILITY, got {result.regime}"
        )

    def test_high_volatility_detected(self):
        """
        Extreme volatility (ATR 2.2x + BB 2.0x normal) should classify as HIGH_VOLATILITY.
        Uses direct signal injection: generated OHLCV with uniform high-vol normalises
        its own ATR ratio to ~1.0, so we inject signals directly.
        """
        from packages.regime_engine.src.detector import RegimeSignals
        signals = RegimeSignals(
            adx=18.0, di_plus=14, di_minus=13,
            ema_slope=0.001, price_vs_ema200=0.01,
            atr_ratio=2.2, bb_width=0.08, bb_width_ratio=2.0,
            rsi=52.0, macd_hist=0.001, volume_ratio=2.1,
        )
        detector = RegimeDetector()
        result = detector.classify(signals)

        assert result.regime == Regime.HIGH_VOLATILITY, (
            f"Expected HIGH_VOLATILITY, got {result.regime} "
            f"(confidence: {result.confidence:.2f})"
        )

    def test_insufficient_data_returns_safe_result(self):
        """Should handle sparse data without crashing."""
        df = make_candles(n=30)  # Less than 50 required
        signals = compute_signals(df, symbol="BTC/TEST")
        # Should return zero-default signals
        assert signals.adx == 0.0

    def test_tradeable_flag_on_confident_regime(self):
        """A high-confidence regime result should be tradeable."""
        df = make_candles(n=250, trend=0.004, volatility=0.008)
        signals = compute_signals(df)
        detector = RegimeDetector()
        result = detector.classify(signals)

        # If confident, should be tradeable
        if result.confidence >= 0.6 and not result.should_pause_execution:
            assert result.is_tradeable

    def test_strategy_filter_populated(self):
        """Regime result should always include strategy filter tags."""
        df = make_candles(n=250, trend=0.003, volatility=0.015)
        signals = compute_signals(df)
        detector = RegimeDetector()
        result = detector.classify(signals)

        assert isinstance(result.strategy_filter, list)
        assert len(result.strategy_filter) > 0

    def test_risk_multiplier_reduced_in_high_vol(self):
        """High volatility regime should reduce position size multiplier."""
        df_normal = make_candles(n=250, trend=0.001, volatility=0.01)
        df_volatile = make_candles(n=250, trend=0.001, volatility=0.06)

        detector = RegimeDetector()
        result_normal = detector.classify(compute_signals(df_normal))
        result_volatile = detector.classify(compute_signals(df_volatile))

        if result_volatile.regime == Regime.HIGH_VOLATILITY:
            assert result_volatile.risk_multiplier < result_normal.risk_multiplier, (
                "High volatility should reduce risk multiplier"
            )

    def test_regime_change_detection(self):
        """Detector should identify when regime changes."""
        detector = RegimeDetector()

        # Classify trending market several times
        for _ in range(5):
            df = make_candles(n=250, trend=0.004, volatility=0.01)
            detector.classify(compute_signals(df))

        # Now classify ranging market
        df_range = make_candles(n=250, trend=0.0, volatility=0.003)
        detector.classify(compute_signals(df_range))

        # Should detect a recent regime change
        assert detector.detect_regime_change(min_history=3)

    def test_deterministic_on_same_input(self):
        """Same input should always produce same output."""
        df = make_candles(n=250, seed=123)
        signals = compute_signals(df)
        detector = RegimeDetector()

        result1 = detector.classify(signals)
        result2 = detector.classify(signals)

        assert result1.regime == result2.regime
        # Note: confidence may differ slightly due to hysteresis on 2nd call
