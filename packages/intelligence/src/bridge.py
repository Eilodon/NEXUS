"""
Intelligence Bridge — packages/intelligence/src/bridge.py
============================================================
T1.1 from NEXUS Implementation Plan (Phase 1, P0)

Glue layer between TradingAgents multi-agent debate framework and NEXUS.

What this solves:
  NEXUS regime engine tells you WHAT market is doing (trending_up, 82% conf).
  TradingAgents tells you WHAT to do about it (BUY 5%, entry $67k, stop $63k).
  Without this bridge they're two disconnected systems.

Architecture:
  RegimeResult (NEXUS) ──→ IntelligenceBridge ──→ IntelligenceResult
                                    ↓
                           TradingAgentsGraph
                           (analysts + debate)
                                    ↓
                           PortfolioDecision (structured)
                                    ↓
                           TradeIntent (NEXUS Trust Bridge)

Key design decisions:
  - INTELLIGENCE_ENABLED=false by default (feature flag — zero cost when off)
  - Regime context injected into ALL 4 analyst system prompts
  - iMAD pattern (T1.3): debate only triggered when genuinely uncertain
  - Returns typed IntelligenceResult regardless of path (fast/single/full)
  - Async by default — non-blocking relative to MCP server event loop
  - Errors never crash NEXUS — always falls back to regime-only path

Research backing:
  FinCon (69 citations): manager-analyst hierarchy outperforms isolated agents
  iMAD (2025): selective debate reduces tokens 92%, improves accuracy 13.5%
  CONSENSAGENT (2025): sycophancy guards mandatory for genuine adversarial analysis
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Optional

logger = logging.getLogger("nexus.intelligence")


# ─── Types ────────────────────────────────────────────────────────────────────


class DebateTier(str, Enum):
    """iMAD pattern — only escalate to full debate when uncertain."""

    FAST = "fast"          # No debate, regime signal clear → ~$0.05
    SINGLE = "single"      # One analyst only → ~$0.40
    FULL_DEBATE = "full"   # Bull/bear + risk panel + PM → ~$1.20


@dataclass
class IntelligenceResult:
    """Typed output from the intelligence layer — fed directly into TrustBridge pipeline."""

    # Core decision
    action: str                   # "Buy" | "Hold" | "Sell"
    rating: str                   # "Buy" | "Overweight" | "Hold" | "Underweight" | "Sell"
    confidence: float             # 0.0–1.0, from debate consensus
    reasoning: str                # Why this decision was made

    # Trade parameters from Trader agent
    entry_price: Optional[float]  # Suggested entry
    stop_loss: Optional[float]    # Suggested stop loss
    position_sizing: Optional[str]  # e.g. "5% of portfolio"

    # Regime context that was injected
    regime: str
    regime_confidence: float

    # Metadata
    debate_tier: DebateTier
    debate_cost_usd: float        # Actual LLM inference cost
    duration_ms: int
    symbol: str
    trade_date: str

    # Full debate transcript (optional — for audit)
    transcript: Optional[str] = None
    error: Optional[str] = None   # Set if fell back to regime-only

    @property
    def is_actionable(self) -> bool:
        """True if the intelligence result should be passed to TrustBridge."""
        return (
            self.error is None
            and self.action in ("Buy", "Sell")
            and self.confidence >= 0.5
        )

    def to_trade_intent(self, exchange: str, quantity: float) -> dict:
        """Convert to NEXUS TradeIntent dict for pipeline.ts consumption."""
        side_map = {"Buy": "buy", "Sell": "sell", "Hold": None}
        side = side_map.get(self.action)
        if side is None:
            return {}
        return {
            "symbol": self.symbol,
            "exchange": exchange,
            "side": side,
            "type": "limit" if self.entry_price else "market",
            "quantity": quantity,
            "price": self.entry_price,
            "stopLoss": self.stop_loss,
            "reasoning": self.reasoning,
            "strategyId": "intelligence_bridge",
        }


# ─── Regime Context Builder ───────────────────────────────────────────────────


def build_regime_context(regime: dict) -> str:
    """
    T1.2: Format NEXUS RegimeResult as a structured block for analyst prompts.

    All 4 analysts receive the same block → coherent analysis baseline.
    Flash crash: analysts immediately get EMERGENCY warning.
    """
    if not regime:
        return ""

    flash = regime.get("flash_crash_detected", False)
    should_pause = regime.get("should_pause_execution", False)
    pause_reason = regime.get("pause_reason", "")

    regime_name = regime.get("regime", "unknown").upper()
    confidence_pct = f"{regime.get('confidence', 0):.0%}"
    risk_mult = regime.get("risk_multiplier", 1.0)
    strategies = regime.get("strategy_filter", [])[:5]
    strategy_str = ", ".join(strategies) if strategies else "none recommended"

    # Kalman signals if available
    kalman_note = ""
    ksigs = regime.get("kalman_signals", {})
    if ksigs:
        kdir = ksigs.get("kalman_trend_dir", 0)
        kstr = ksigs.get("kalman_trend_str", 0)
        kaccel = ksigs.get("kalman_accel", 0)
        kalman_note = (
            f"\nKalman Filter (low-lag): direction={'UP' if kdir>0 else 'DOWN' if kdir<0 else 'FLAT'}"
            f", strength={kstr:.2f}, acceleration={'ACCELERATING' if kaccel > 0 else 'DECELERATING'}"
        )

    if flash or should_pause:
        urgency = "⚠️ EMERGENCY ALERT ⚠️"
        action_note = "IMMEDIATELY reduce or avoid new positions. This is not a normal market condition."
    else:
        urgency = ""
        action_note = (
            "Factor this regime context into your analysis. In HIGH_VOLATILITY or paused regimes,"
            " be more conservative and highlight downside risks prominently."
        )

    block = f"""
--- NEXUS REGIME CONTEXT {'— ' + urgency if urgency else ''} ---
Current Regime: {regime_name} ({confidence_pct} confidence)
Risk Multiplier: {risk_mult:.2f}x  ← Recommended position size scalar
Should Pause Trading: {'YES — ' + pause_reason if should_pause else 'No'}
Flash Crash Detected: {'YES — ' + (regime.get('pause_reason') or 'Rapid price movement') if flash else 'None'}{kalman_note}
Preferred Strategies for this Regime: {strategy_str}
---
{action_note}
"""
    return block.strip()


# ─── Intelligence Router (iMAD pattern) ──────────────────────────────────────


def route_debate_tier(
    regime: dict,
    order_usd: float,
    autonomy: str,
    override_tier: Optional[DebateTier] = None,
) -> DebateTier:
    """
    T1.3: iMAD-inspired selective debate triggering.

    Research: iMAD (2025) reduces tokens 92% while improving accuracy 13.5%
    by only triggering full debate when the system is genuinely uncertain.

    Fast path  → regime clear (≥80%) + small order (<$500)
    Single     → moderate confidence or medium order
    Full debate → low confidence (<65%) OR large order (>$2000) OR autopilot mode

    Config via env:
      DEBATE_THRESHOLD_FAST=0.80
      DEBATE_THRESHOLD_SINGLE=0.65
      DEBATE_MIN_ORDER_USD=500
      DEBATE_FULL_ORDER_USD=2000
    """
    if override_tier:
        return override_tier

    threshold_fast = float(os.getenv("DEBATE_THRESHOLD_FAST", "0.80"))
    threshold_single = float(os.getenv("DEBATE_THRESHOLD_SINGLE", "0.65"))
    min_order_single = float(os.getenv("DEBATE_MIN_ORDER_USD", "500"))
    min_order_full = float(os.getenv("DEBATE_FULL_ORDER_USD", "2000"))

    conf = regime.get("confidence", 0.5)
    should_pause = regime.get("should_pause_execution", False)

    # Always full debate in autopilot — highest stakes
    if autonomy == "autopilot":
        return DebateTier.FULL_DEBATE

    # Emergency: skip debate entirely, return fast with HOLD
    if should_pause:
        return DebateTier.FAST

    # Route by confidence × order size matrix
    if conf >= threshold_fast and order_usd < min_order_single:
        return DebateTier.FAST

    if conf >= threshold_single and order_usd < min_order_full:
        return DebateTier.SINGLE

    return DebateTier.FULL_DEBATE


# ─── Intelligence Bridge ──────────────────────────────────────────────────────


class IntelligenceBridge:
    """
    T1.1: Main bridge class. Wraps TradingAgentsGraph with regime context injection.

    Usage:
        bridge = IntelligenceBridge.from_env()
        result = await bridge.analyze("BTC/USDT", "2026-05-04", regime_dict)
        if result.is_actionable:
            intent = result.to_trade_intent("binance", quantity=0.01)
            pipeline.execute(intent, portfolio)
    """

    def __init__(
        self,
        config: dict,
        regime_api_url: str,
        memory_log_path: Optional[str] = None,
        selected_analysts: list[str] | None = None,
    ):
        self._config = config
        self._regime_api_url = regime_api_url
        self._memory_log_path = memory_log_path
        self._selected_analysts = selected_analysts or ["market", "social", "news", "fundamentals"]
        self._graph: Any = None  # Lazy-initialized
        self._memory_log: Any = None
        self._initialized = False

    @classmethod
    def from_env(cls) -> "IntelligenceBridge":
        """Create from environment variables."""
        import json

        regime_api_url = os.getenv("NEXUS_API_URL", "http://localhost:8000")
        memory_log_path = os.getenv("INTELLIGENCE_MEMORY_LOG_PATH", "/tmp/nexus/memory.md")
        analysts_str = os.getenv("INTELLIGENCE_ANALYSTS", "market,social,news,fundamentals")
        selected_analysts = [a.strip() for a in analysts_str.split(",") if a.strip()]

        # Build TradingAgents config from NEXUS env
        config = {
            "llm_provider": os.getenv("INTELLIGENCE_LLM_PROVIDER", "anthropic"),
            "backend_url": os.getenv("INTELLIGENCE_BACKEND_URL", ""),
            "deep_think_llm": os.getenv("INTELLIGENCE_DEEP_LLM", "claude-sonnet-4-6"),
            "quick_think_llm": os.getenv("INTELLIGENCE_QUICK_LLM", "claude-haiku-4-5-20251001"),
            "max_debate_rounds": int(os.getenv("INTELLIGENCE_DEBATE_ROUNDS", "1")),
            "max_risk_discuss_rounds": int(os.getenv("INTELLIGENCE_RISK_ROUNDS", "1")),
            "online_tools": False,  # NEXUS provides regime data — don't duplicate
            "memory_log_path": memory_log_path,
            "memory_log_max_entries": int(os.getenv("INTELLIGENCE_MEMORY_MAX", "200")),
            "results_dir": os.getenv("INTELLIGENCE_RESULTS_DIR", "/tmp/nexus/reports"),
            "data_cache_dir": os.getenv("INTELLIGENCE_CACHE_DIR", "/tmp/nexus/cache"),
        }

        return cls(
            config=config,
            regime_api_url=regime_api_url,
            memory_log_path=memory_log_path,
            selected_analysts=selected_analysts,
        )

    def _ensure_initialized(self) -> None:
        """Lazy init — avoid import cost when INTELLIGENCE_ENABLED=false."""
        if self._initialized:
            return
        try:
            # Import here so NEXUS works even without tradingagents installed
            from tradingagents.graph.trading_graph import TradingAgentsGraph
            from tradingagents.agents.utils.memory import TradingMemoryLog

            self._graph = TradingAgentsGraph(
                selected_analysts=self._selected_analysts,
                config=self._config,
            )
            self._memory_log = TradingMemoryLog(config=self._config)
            self._initialized = True
            logger.info("[IntelligenceBridge] TradingAgentsGraph initialized")
        except ImportError as e:
            raise RuntimeError(
                f"[IntelligenceBridge] tradingagents not installed: {e}. "
                "Run: pip install -e /path/to/TradingAgents"
            ) from e

    async def analyze(
        self,
        symbol: str,
        trade_date: str,
        regime: dict,
        order_usd: float = 1000.0,
        autonomy: str = "confirm",
        debate_tier: Optional[DebateTier] = None,
    ) -> IntelligenceResult:
        """
        Run the full intelligence pipeline for a symbol.

        Args:
            symbol:      Trading symbol (e.g. "BTC/USDT", "AAPL")
            trade_date:  ISO date string "YYYY-MM-DD"
            regime:      NEXUS RegimeResult dict (from /regime/{symbol})
            order_usd:   Intended order size in USD (routes debate tier)
            autonomy:    NEXUS autonomy level — "autopilot" forces full debate
            debate_tier: Override iMAD routing (optional, for testing)

        Returns:
            IntelligenceResult — always returns, never raises
        """
        t0 = time.time()

        # Determine debate tier (iMAD pattern)
        tier = route_debate_tier(regime, order_usd, autonomy, debate_tier)

        # Emergency pause: skip inference, return HOLD immediately
        if regime.get("should_pause_execution") and tier == DebateTier.FAST:
            pause_reason = regime.get("pause_reason", "regime paused")
            return IntelligenceResult(
                action="Hold",
                rating="Hold",
                confidence=0.9,
                reasoning=f"Intelligence layer returning HOLD: regime paused — {pause_reason}",
                entry_price=None,
                stop_loss=None,
                position_sizing="0%",
                regime=regime.get("regime", "unknown"),
                regime_confidence=regime.get("confidence", 0),
                debate_tier=tier,
                debate_cost_usd=0.0,
                duration_ms=int((time.time() - t0) * 1000),
                symbol=symbol,
                trade_date=trade_date,
            )

        try:
            self._ensure_initialized()
        except RuntimeError as e:
            logger.error(f"[IntelligenceBridge] Init failed: {e}")
            return self._error_result(str(e), symbol, trade_date, regime, tier, t0)

        # Inject regime context into config (picked up by analyst prompts)
        regime_context = build_regime_context(regime)
        self._config["regime_context"] = regime_context
        self._config["debate_tier"] = tier.value

        # Load past memory context for PM prompt
        memory_context = ""
        if self._memory_log:
            # Normalize symbol for memory lookup (BTC/USDT → BTC)
            ticker = symbol.split("/")[0].split(":")[0]
            memory_context = self._memory_log.get_past_context(ticker, n_same=5, n_cross=3)
            if memory_context:
                self._config["memory_context"] = memory_context

        try:
            result = await asyncio.get_event_loop().run_in_executor(
                None,
                lambda: self._run_graph(symbol, trade_date, tier, regime_context)
            )
        except Exception as e:
            logger.exception(f"[IntelligenceBridge] Graph execution failed: {e}")
            return self._error_result(str(e), symbol, trade_date, regime, tier, t0)

        duration_ms = int((time.time() - t0) * 1000)

        # Store decision in memory log (Phase A)
        if self._memory_log and result.get("final_trade_decision"):
            ticker = symbol.split("/")[0].split(":")[0]
            try:
                self._memory_log.store_decision(
                    ticker=ticker,
                    trade_date=trade_date,
                    final_trade_decision=result["final_trade_decision"],
                )
            except Exception as e:
                logger.warning(f"[IntelligenceBridge] Memory store failed (non-fatal): {e}")

        return self._parse_graph_result(result, symbol, trade_date, regime, tier, duration_ms)

    def _run_graph(
        self,
        symbol: str,
        trade_date: str,
        tier: DebateTier,
        regime_context: str,
    ) -> dict:
        """Run TradingAgentsGraph.propagate() synchronously."""
        # Adjust analysts based on debate tier
        if tier == DebateTier.FAST:
            # Fast path: just market analyst, no debate
            self._graph.selected_analysts = ["market"]
            self._config["max_debate_rounds"] = 0
            self._config["max_risk_discuss_rounds"] = 0
        elif tier == DebateTier.SINGLE:
            # Single analyst: market + news, 1 debate round
            self._graph.selected_analysts = ["market", "news"]
            self._config["max_debate_rounds"] = 1
            self._config["max_risk_discuss_rounds"] = 0
        else:
            # Full debate: all analysts configured
            self._graph.selected_analysts = self._selected_analysts
            self._config["max_debate_rounds"] = int(
                os.getenv("INTELLIGENCE_DEBATE_ROUNDS", "1")
            )
            self._config["max_risk_discuss_rounds"] = int(
                os.getenv("INTELLIGENCE_RISK_ROUNDS", "1")
            )

        # Normalize ticker for TradingAgents (BTC/USDT → BTC-USD for yfinance)
        ta_ticker = _normalize_ticker_for_ta(symbol)

        return self._graph.propagate(ta_ticker, trade_date)

    def _parse_graph_result(
        self,
        result: dict,
        symbol: str,
        trade_date: str,
        regime: dict,
        tier: DebateTier,
        duration_ms: int,
    ) -> IntelligenceResult:
        """Extract typed IntelligenceResult from TradingAgentsGraph output."""
        # Try structured output first (PortfolioDecision)
        pm_decision = result.get("portfolio_decision")
        trader_proposal = result.get("trader_proposal")
        final_decision_text = result.get("final_trade_decision", "")

        # Extract action from structured output or text fallback
        if pm_decision and hasattr(pm_decision, "rating"):
            rating = pm_decision.rating.value
            reasoning = pm_decision.executive_summary or pm_decision.investment_thesis
            price_target = getattr(pm_decision, "price_target", None)
        else:
            rating, reasoning, price_target = _parse_decision_text(final_decision_text)

        # Map rating to action
        action = _rating_to_action(rating)

        # Extract trader parameters
        entry_price = price_target
        stop_loss = None
        position_sizing = None
        if trader_proposal and hasattr(trader_proposal, "entry_price"):
            entry_price = trader_proposal.entry_price or entry_price
            stop_loss = trader_proposal.stop_loss
            position_sizing = trader_proposal.position_sizing

        # Estimate debate confidence from consensus
        confidence = _estimate_confidence(result, regime)

        cost_usd = result.get("cost_usd", 0.0) or 0.0

        return IntelligenceResult(
            action=action,
            rating=rating,
            confidence=confidence,
            reasoning=reasoning[:2000] if reasoning else "",  # cap length
            entry_price=entry_price,
            stop_loss=stop_loss,
            position_sizing=position_sizing,
            regime=regime.get("regime", "unknown"),
            regime_confidence=regime.get("confidence", 0),
            debate_tier=tier,
            debate_cost_usd=cost_usd,
            duration_ms=duration_ms,
            symbol=symbol,
            trade_date=trade_date,
            transcript=final_decision_text[:5000] if final_decision_text else None,
        )

    def _error_result(
        self,
        error: str,
        symbol: str,
        trade_date: str,
        regime: dict,
        tier: DebateTier,
        t0: float,
    ) -> IntelligenceResult:
        return IntelligenceResult(
            action="Hold",
            rating="Hold",
            confidence=0.0,
            reasoning=f"Intelligence layer error — defaulting to Hold: {error[:500]}",
            entry_price=None,
            stop_loss=None,
            position_sizing=None,
            regime=regime.get("regime", "unknown"),
            regime_confidence=regime.get("confidence", 0),
            debate_tier=tier,
            debate_cost_usd=0.0,
            duration_ms=int((time.time() - t0) * 1000),
            symbol=symbol,
            trade_date=trade_date,
            error=error[:500],
        )


# ─── Module-level singleton + feature flag ────────────────────────────────────

_bridge_instance: Optional[IntelligenceBridge] = None


def is_intelligence_enabled() -> bool:
    """Check INTELLIGENCE_ENABLED env flag. Default: false (zero cost)."""
    v = os.getenv("INTELLIGENCE_ENABLED", "false").strip().lower()
    return v in ("1", "true", "yes")


def get_intelligence_bridge() -> Optional[IntelligenceBridge]:
    """Get or create the singleton bridge. Returns None if disabled."""
    global _bridge_instance
    if not is_intelligence_enabled():
        return None
    if _bridge_instance is None:
        _bridge_instance = IntelligenceBridge.from_env()
    return _bridge_instance


def reset_intelligence_bridge() -> None:
    """Reset singleton (for testing)."""
    global _bridge_instance
    _bridge_instance = None


# ─── Helpers ─────────────────────────────────────────────────────────────────


def _normalize_ticker_for_ta(symbol: str) -> str:
    """
    Convert NEXUS symbol format to TradingAgents/yfinance format.

    BTC/USDT → BTC-USD
    AAPL     → AAPL
    VIC.VN   → VIC.VN (kept as-is for VN market)
    """
    if "/" in symbol:
        base, quote = symbol.split("/", 1)
        if quote in ("USDT", "USDC", "BUSD"):
            return f"{base}-USD"
        return f"{base}-{quote}"
    return symbol


def _rating_to_action(rating: str) -> str:
    """Map PortfolioRating to TraderAction."""
    buy_ratings = {"Buy", "Overweight"}
    sell_ratings = {"Sell", "Underweight"}
    if rating in buy_ratings:
        return "Buy"
    if rating in sell_ratings:
        return "Sell"
    return "Hold"


def _parse_decision_text(text: str) -> tuple[str, str, Optional[float]]:
    """Fallback text parser when structured output isn't available."""
    import re

    text = text or ""

    # Extract rating
    rating = "Hold"
    for pattern in [
        r"FINAL TRANSACTION PROPOSAL:\s*\*\*(\w+)\*\*",
        r"\*\*Rating\*\*:\s*(\w+)",
        r"Recommendation:\s*(\w+)",
    ]:
        m = re.search(pattern, text, re.IGNORECASE)
        if m:
            candidate = m.group(1).title()
            if candidate in ("Buy", "Sell", "Hold", "Overweight", "Underweight"):
                rating = candidate
                break

    # Extract reasoning (first 500 chars of text)
    reasoning = text.strip()[:500] if text.strip() else "No reasoning provided"

    # Extract price target
    price_target = None
    pm = re.search(r"(?:entry|price target|entry price)[:\s]+\$?([\d,]+(?:\.\d+)?)", text, re.I)
    if pm:
        try:
            price_target = float(pm.group(1).replace(",", ""))
        except ValueError:
            pass

    return rating, reasoning, price_target


def _estimate_confidence(result: dict, regime: dict) -> float:
    """
    Estimate intelligence confidence from debate consensus + regime alignment.

    High confidence = analysts agreed on same direction as regime signal.
    """
    pm_decision = result.get("portfolio_decision")
    regime_str = regime.get("regime", "unknown")
    regime_conf = float(regime.get("confidence", 0.5))

    # If structured output available, use it
    if pm_decision and hasattr(pm_decision, "rating"):
        rating = pm_decision.rating.value
        # Alignment: BUY in TRENDING_UP, SELL in TRENDING_DOWN = high confidence
        trending_up_aligned = (rating in ("Buy", "Overweight") and "trending_up" in regime_str)
        trending_down_aligned = (rating in ("Sell", "Underweight") and "trending_down" in regime_str)
        base = 0.75 if (trending_up_aligned or trending_down_aligned) else 0.55
        return round(min(1.0, base * regime_conf * 1.3), 3)

    # Fallback: use regime confidence as proxy
    return round(regime_conf * 0.8, 3)
