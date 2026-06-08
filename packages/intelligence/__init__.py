"""
NEXUS Intelligence Package
===========================
Phase 1: TradingAgents debate + memory integration.

Quick start:
    from packages.intelligence.src.bridge import get_intelligence_bridge, is_intelligence_enabled

    if is_intelligence_enabled():
        bridge = get_intelligence_bridge()
        result = await bridge.analyze("BTC/USDT", "2026-05-04", regime_dict)
        if result.is_actionable:
            intent = result.to_trade_intent("binance", quantity=0.01)

Environment variables:
    INTELLIGENCE_ENABLED=false          # Master switch (default: off)
    INTELLIGENCE_LLM_PROVIDER=anthropic # LLM provider
    INTELLIGENCE_QUICK_LLM=claude-haiku-4-5-20251001
    INTELLIGENCE_DEEP_LLM=claude-sonnet-4-6
    INTELLIGENCE_DEBATE_ROUNDS=1        # Max bull/bear rounds
    INTELLIGENCE_RISK_ROUNDS=1          # Max risk discussion rounds
    INTELLIGENCE_MEMORY_LOG_PATH=/tmp/nexus/memory.md
    INTELLIGENCE_MEMORY_MAX=200         # Max resolved entries
    INTELLIGENCE_ANALYSTS=market,social,news,fundamentals
    DEBATE_THRESHOLD_FAST=0.80          # iMAD: fast path threshold
    DEBATE_THRESHOLD_SINGLE=0.65        # iMAD: single analyst threshold
    DEBATE_MIN_ORDER_USD=500            # iMAD: order size routing
"""

from packages.intelligence.src.bridge import (
    IntelligenceBridge,
    IntelligenceResult,
    DebateTier,
    build_regime_context,
    get_intelligence_bridge,
    is_intelligence_enabled,
    reset_intelligence_bridge,
    route_debate_tier,
)

from packages.intelligence.src.memory_bridge import (
    MemoryBridge,
    PendingDecision,
    OutcomeUpdate,
    get_memory_bridge,
)

from packages.intelligence.src.debate_guard import (
    inject_debate_guards,
    build_guarded_bull_prompt,
    build_guarded_bear_prompt,
    build_guarded_pm_prompt,
    check_convergence,
    BULL_RESEARCHER_GUARD,
    BEAR_RESEARCHER_GUARD,
    RESEARCH_MANAGER_GUARD,
)

__all__ = [
    # Bridge
    "IntelligenceBridge",
    "IntelligenceResult",
    "DebateTier",
    "build_regime_context",
    "get_intelligence_bridge",
    "is_intelligence_enabled",
    "reset_intelligence_bridge",
    "route_debate_tier",
    # Memory
    "MemoryBridge",
    "PendingDecision",
    "OutcomeUpdate",
    "get_memory_bridge",
    # Debate guard
    "inject_debate_guards",
    "build_guarded_bull_prompt",
    "build_guarded_bear_prompt",
    "build_guarded_pm_prompt",
    "check_convergence",
    "BULL_RESEARCHER_GUARD",
    "BEAR_RESEARCHER_GUARD",
    "RESEARCH_MANAGER_GUARD",
]
