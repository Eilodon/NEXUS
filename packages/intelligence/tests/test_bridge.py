"""
Intelligence Layer Tests — packages/intelligence/tests/test_bridge.py
======================================================================
Tests for:
  T1.1 IntelligenceBridge (bridge.py)
  T1.2 build_regime_context (prompt injection)
  T1.3 route_debate_tier (iMAD routing)
  T1.6 debate_guard (anti-sycophancy)
  T1.4 MemoryBridge (memory_bridge.py)
"""

from __future__ import annotations

import pytest
from unittest.mock import AsyncMock, MagicMock, patch

import sys
import os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", ".."))

from packages.intelligence.src.bridge import (
    build_regime_context,
    route_debate_tier,
    DebateTier,
    IntelligenceResult,
    _normalize_ticker_for_ta,
    _rating_to_action,
    is_intelligence_enabled,
)
from packages.intelligence.src.debate_guard import (
    check_convergence,
    build_guarded_bull_prompt,
    build_guarded_bear_prompt,
    inject_debate_guards,
    BULL_RESEARCHER_GUARD,
    BEAR_RESEARCHER_GUARD,
)


# ─── Fixtures ─────────────────────────────────────────────────────────────────

@pytest.fixture
def trending_up_regime():
    return {
        "regime": "trending_up",
        "confidence": 0.85,
        "risk_multiplier": 1.2,
        "should_pause_execution": False,
        "pause_reason": None,
        "flash_crash_detected": False,
        "strategy_filter": ["momentum", "trend_following", "breakout"],
        "kalman_signals": {
            "kalman_trend_dir": 1.0,
            "kalman_trend_str": 0.75,
            "kalman_accel": 0.001,
        },
    }


@pytest.fixture
def high_vol_regime():
    return {
        "regime": "high_volatility",
        "confidence": 0.72,
        "risk_multiplier": 0.5,
        "should_pause_execution": True,
        "pause_reason": "Flash crash: >5% move in 3 candles",
        "flash_crash_detected": True,
        "strategy_filter": ["reduce_size", "volatility_arb"],
        "kalman_signals": {},
    }


@pytest.fixture
def low_conf_regime():
    return {
        "regime": "ranging",
        "confidence": 0.52,
        "risk_multiplier": 0.8,
        "should_pause_execution": False,
        "pause_reason": None,
        "flash_crash_detected": False,
        "strategy_filter": ["grid", "mean_reversion"],
        "kalman_signals": {},
    }


# ─── T1.2: build_regime_context ───────────────────────────────────────────────

class TestBuildRegimeContext:
    def test_normal_regime_context(self, trending_up_regime):
        ctx = build_regime_context(trending_up_regime)
        assert "TRENDING_UP" in ctx
        assert "85%" in ctx
        assert "1.20x" in ctx
        assert "momentum" in ctx.lower()
        assert "NEXUS REGIME CONTEXT" in ctx

    def test_flash_crash_shows_emergency(self, high_vol_regime):
        ctx = build_regime_context(high_vol_regime)
        assert "EMERGENCY" in ctx or "⚠" in ctx
        assert "YES" in ctx  # should_pause_execution

    def test_kalman_signals_included(self, trending_up_regime):
        ctx = build_regime_context(trending_up_regime)
        assert "Kalman" in ctx
        assert "UP" in ctx  # kalman_trend_dir=1.0 → UP

    def test_empty_regime_returns_empty(self):
        assert build_regime_context({}) == ""
        assert build_regime_context(None) == ""

    def test_paused_regime_has_conservative_note(self, high_vol_regime):
        ctx = build_regime_context(high_vol_regime)
        assert "REDUCE" in ctx.upper() or "AVOID" in ctx.upper()


# ─── T1.3: route_debate_tier (iMAD) ──────────────────────────────────────────

class TestRoutDebateTier:
    def test_fast_path_high_conf_small_order(self, trending_up_regime):
        # conf=0.85 (≥0.80), order=100 (<500) → FAST
        tier = route_debate_tier(trending_up_regime, order_usd=100, autonomy="confirm")
        assert tier == DebateTier.FAST

    def test_full_debate_autopilot(self, trending_up_regime):
        # autopilot always forces FULL regardless of confidence
        tier = route_debate_tier(trending_up_regime, order_usd=100, autonomy="autopilot")
        assert tier == DebateTier.FULL_DEBATE

    def test_full_debate_low_confidence(self, low_conf_regime):
        # conf=0.52 < 0.65 threshold → FULL
        tier = route_debate_tier(low_conf_regime, order_usd=100, autonomy="confirm")
        assert tier == DebateTier.FULL_DEBATE

    def test_full_debate_large_order(self, trending_up_regime):
        # conf=0.85 but order=5000 > 2000 → FULL
        tier = route_debate_tier(trending_up_regime, order_usd=5000, autonomy="confirm")
        assert tier == DebateTier.FULL_DEBATE

    def test_single_analyst_medium_order(self, trending_up_regime):
        # conf=0.85 (≥0.65), order=1000 (≥500, <2000) → SINGLE
        tier = route_debate_tier(trending_up_regime, order_usd=1000, autonomy="confirm")
        assert tier == DebateTier.SINGLE

    def test_paused_regime_fast_path(self, high_vol_regime):
        # should_pause=True → FAST (skip inference, return Hold)
        tier = route_debate_tier(high_vol_regime, order_usd=50000, autonomy="confirm")
        assert tier == DebateTier.FAST

    def test_override_tier(self, trending_up_regime):
        # Explicit override always wins
        tier = route_debate_tier(trending_up_regime, order_usd=100, autonomy="confirm",
                                 override_tier=DebateTier.FULL_DEBATE)
        assert tier == DebateTier.FULL_DEBATE


# ─── T1.6: Debate Guard ───────────────────────────────────────────────────────

class TestDebateGuard:
    def test_bull_prompt_contains_guard(self):
        prompt = build_guarded_bull_prompt("You are the Bull researcher.")
        assert "ANTI-SYCOPHANCY" in prompt
        assert "QUANTITATIVE evidence" in prompt
        assert "MAINTAIN YOUR POSITION" in prompt

    def test_bear_prompt_contains_guard(self):
        prompt = build_guarded_bear_prompt("You are the Bear researcher.")
        assert "ANTI-SYCOPHANCY" in prompt
        assert "contrary indicators" in prompt

    def test_pm_prompt_has_evidence_weighting(self):
        from packages.intelligence.src.debate_guard import build_guarded_pm_prompt
        prompt = build_guarded_pm_prompt("You are the PM.", regime_context="regime ctx")
        assert "EVIDENCE QUALITY" in prompt or "evidence quality" in prompt.lower()
        assert "regime ctx" in prompt

    def test_inject_guards_sets_all_keys(self):
        config = {}
        inject_debate_guards(config)
        assert "bull_researcher_guard" in config
        assert "bear_researcher_guard" in config
        assert "research_manager_guard" in config
        assert config["anti_sycophancy_enabled"] is True

    def test_convergence_detection_both_bullish(self):
        # Both say buy → convergence detected
        assert check_convergence(
            "I think we should buy, very bullish setup",
            "Actually I agree, this looks bullish too"
        ) is True

    def test_convergence_not_triggered_on_disagreement(self):
        # Bull bullish, Bear bearish → no convergence
        assert check_convergence(
            "Strong uptrend, buy the breakout",
            "I see downside risk, this is bearish divergence"
        ) is False


# ─── Ticker normalization ─────────────────────────────────────────────────────

class TestTickerNormalization:
    def test_crypto_usdt_to_usd(self):
        assert _normalize_ticker_for_ta("BTC/USDT") == "BTC-USD"

    def test_crypto_usdc(self):
        assert _normalize_ticker_for_ta("ETH/USDC") == "ETH-USD"

    def test_equity_unchanged(self):
        assert _normalize_ticker_for_ta("AAPL") == "AAPL"

    def test_vn_stock_unchanged(self):
        assert _normalize_ticker_for_ta("VIC.VN") == "VIC.VN"


# ─── Rating → Action ──────────────────────────────────────────────────────────

class TestRatingToAction:
    def test_buy_overweight_to_buy(self):
        assert _rating_to_action("Buy") == "Buy"
        assert _rating_to_action("Overweight") == "Buy"

    def test_sell_underweight_to_sell(self):
        assert _rating_to_action("Sell") == "Sell"
        assert _rating_to_action("Underweight") == "Sell"

    def test_hold_stays_hold(self):
        assert _rating_to_action("Hold") == "Hold"
        assert _rating_to_action("Unknown") == "Hold"


# ─── Feature flag ─────────────────────────────────────────────────────────────

class TestFeatureFlag:
    def test_disabled_by_default(self, monkeypatch):
        monkeypatch.delenv("INTELLIGENCE_ENABLED", raising=False)
        assert is_intelligence_enabled() is False

    def test_enabled_via_env(self, monkeypatch):
        monkeypatch.setenv("INTELLIGENCE_ENABLED", "true")
        assert is_intelligence_enabled() is True

    def test_enabled_via_1(self, monkeypatch):
        monkeypatch.setenv("INTELLIGENCE_ENABLED", "1")
        assert is_intelligence_enabled() is True


# ─── IntelligenceResult helpers ───────────────────────────────────────────────

class TestIntelligenceResult:
    def _make_result(self, action="Buy", confidence=0.75, error=None):
        return IntelligenceResult(
            action=action, rating=action, confidence=confidence,
            reasoning="Test reasoning", entry_price=65000.0, stop_loss=63000.0,
            position_sizing="5%", regime="trending_up", regime_confidence=0.85,
            debate_tier=DebateTier.SINGLE, debate_cost_usd=0.42,
            duration_ms=1200, symbol="BTC/USDT", trade_date="2026-05-05",
            error=error,
        )

    def test_actionable_buy(self):
        r = self._make_result(action="Buy", confidence=0.75)
        assert r.is_actionable is True

    def test_not_actionable_hold(self):
        r = self._make_result(action="Hold")
        assert r.is_actionable is False

    def test_not_actionable_with_error(self):
        r = self._make_result(action="Buy", error="LLM timeout")
        assert r.is_actionable is False

    def test_not_actionable_low_confidence(self):
        r = self._make_result(action="Buy", confidence=0.3)
        assert r.is_actionable is False

    def test_to_trade_intent_buy(self):
        r = self._make_result(action="Buy", confidence=0.75)
        intent = r.to_trade_intent("binance", quantity=0.01)
        assert intent["side"] == "buy"
        assert intent["symbol"] == "BTC/USDT"
        assert intent["price"] == 65000.0
        assert intent["type"] == "limit"

    def test_to_trade_intent_hold_returns_empty(self):
        r = self._make_result(action="Hold")
        assert r.to_trade_intent("binance", quantity=0.01) == {}
