"""
Debate Guard — packages/intelligence/src/debate_guard.py
==========================================================
T1.6 from NEXUS Implementation Plan (Phase 1, P2)

Anti-sycophancy guards for TradingAgents bull/bear debate.

Problem (CONSENSAGENT 2025):
  LLM agents in multi-agent debates tend to agree with each other instead
  of genuinely challenging positions. This eliminates the value of debate —
  if Bear always concedes to Bull's confident arguments, the analysis is
  no better than a single-agent system.

Solution: Prompt-level anti-sycophancy instructions injected into:
  - Bull researcher: MUST maintain position unless given quantitative evidence
  - Bear researcher: MUST find specific contrary indicators, cannot just agree
  - Research Manager: weight by evidence quality, not rhetorical confidence
  - Divergence check: if both sides agree after round 1, force round 2

Research backing:
  CONSENSAGENT (2025, 6 citations): sycophancy inflates costs and reduces reliability
  CW-POR (2025): persuasion overrides truth even with high-confidence falsehoods
  — explicit resistance prompts necessary

How to integrate:
  In TradingAgentsGraph setup, call inject_debate_guards() to modify the
  bull/bear researcher system prompts before the graph runs.

  from packages.intelligence.src.debate_guard import inject_debate_guards
  inject_debate_guards(graph.config)
"""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger("nexus.debate_guard")

# ─── Anti-sycophancy prompt fragments ────────────────────────────────────────

BULL_RESEARCHER_GUARD = """
CRITICAL DEBATE INSTRUCTION — ANTI-SYCOPHANCY:
You are the BULL researcher. Your role is to find and defend the strongest possible
case for buying this asset. This is adversarial — you MUST:

1. MAINTAIN YOUR POSITION unless the Bear presents QUANTITATIVE evidence (numbers,
   statistics, specific data) that directly contradicts your thesis.
2. Do NOT concede simply because the Bear sounds confident or uses strong language.
3. If Bear makes a qualitative argument without data, counter it with data.
4. You are allowed to say "I disagree with your characterization because [specific data]."
5. NEVER switch to Hold/Sell just to avoid conflict. Genuine conviction matters.

If you find you're about to agree with Bear without receiving new quantitative
evidence, STOP and re-examine your original thesis before responding.
""".strip()

BEAR_RESEARCHER_GUARD = """
CRITICAL DEBATE INSTRUCTION — ANTI-SYCOPHANCY:
You are the BEAR researcher. Your role is to find and defend the strongest possible
case against buying (or for selling) this asset. This is adversarial — you MUST:

1. MAINTAIN YOUR POSITION unless the Bull presents QUANTITATIVE evidence (numbers,
   statistics, specific data) that directly addresses your concerns.
2. Do NOT concede simply because the Bull sounds optimistic or uses confident language.
3. If Bull makes a qualitative argument without data, find specific contrary indicators.
4. You MUST find at least ONE specific technical or fundamental concern in every response.
5. NEVER switch to Buy/Hold just to avoid conflict. Skepticism is your job.

Look specifically for: elevated valuations, technical resistance levels, macro headwinds,
bearish divergences, declining fundamentals, or risks the Bull is ignoring.
""".strip()

RESEARCH_MANAGER_GUARD = """
CRITICAL EVALUATION INSTRUCTION — EVIDENCE WEIGHTING:
You are the Research Manager evaluating the bull/bear debate. Apply these rules:

1. WEIGHT ARGUMENTS BY EVIDENCE QUALITY, not by rhetorical confidence.
   - Quantitative evidence (specific numbers, percentages, dates) → high weight
   - Qualitative statements without data → lower weight
   - "I believe" or "likely" → skepticism required

2. If both Bull and Bear have presented equally strong quantitative evidence,
   output HOLD — do not manufacture a conviction you don't have.

3. DOCUMENT your evidence weighting: "Bull wins this point because [specific data].
   Bear wins this point because [specific data]."

4. Do NOT let the most recent argument disproportionately influence your decision
   (recency bias). Evaluate the full debate.

5. Your recommendation must be CONSISTENT with the evidence tally, not with
   which researcher was more persuasive in the final round.
""".strip()

DIVERGENCE_CHECK_PROMPT = """
DIVERGENCE ALERT: Both researchers appear to be converging on the same position
after round 1. Before proceeding to the Research Manager, each researcher must
identify and articulate ONE specific point of genuine disagreement:

Bull: What is the strongest counter-argument that Bear has made, and why is it
      still not enough to change your thesis?

Bear: What is the most compelling Bull argument, and why does it not overcome
      your core concern?

This is mandatory. Proceed to round 2 only after both articulate genuine disagreement.
""".strip()


# ─── Injector ────────────────────────────────────────────────────────────────


def inject_debate_guards(config: dict) -> dict:
    """
    Inject anti-sycophancy guards into TradingAgentsGraph config.

    Call this before TradingAgentsGraph.propagate() to ensure guards are active.
    Modifies config dict in-place and returns it.

    Usage:
        from packages.intelligence.src.debate_guard import inject_debate_guards
        config = inject_debate_guards(graph.config)
    """
    config["bull_researcher_guard"] = BULL_RESEARCHER_GUARD
    config["bear_researcher_guard"] = BEAR_RESEARCHER_GUARD
    config["research_manager_guard"] = RESEARCH_MANAGER_GUARD
    config["divergence_check_prompt"] = DIVERGENCE_CHECK_PROMPT
    config["anti_sycophancy_enabled"] = True
    logger.debug("[DebateGuard] Anti-sycophancy guards injected into config")
    return config


def build_guarded_bull_prompt(base_prompt: str, regime_context: str = "") -> str:
    """Build a complete Bull researcher system prompt with guards."""
    parts = [base_prompt]
    if regime_context:
        parts.append(regime_context)
    parts.append(BULL_RESEARCHER_GUARD)
    return "\n\n".join(parts)


def build_guarded_bear_prompt(base_prompt: str, regime_context: str = "") -> str:
    """Build a complete Bear researcher system prompt with guards."""
    parts = [base_prompt]
    if regime_context:
        parts.append(regime_context)
    parts.append(BEAR_RESEARCHER_GUARD)
    return "\n\n".join(parts)


def build_guarded_pm_prompt(base_prompt: str, regime_context: str = "", memory_context: str = "") -> str:
    """Build a complete Portfolio Manager system prompt with guards and context."""
    parts = [base_prompt]
    if regime_context:
        parts.append(regime_context)
    if memory_context:
        parts.append(f"PAST TRADING LESSONS:\n{memory_context}")
    parts.append(RESEARCH_MANAGER_GUARD)
    return "\n\n".join(parts)


def check_convergence(bull_final: str, bear_final: str) -> bool:
    """
    Detect if bull and bear have converged (sycophancy indicator).

    Returns True if both appear to agree — triggers divergence check.
    Heuristic: look for matching rating words (both say BUY or both say SELL/HOLD).
    """
    bull_lower = bull_final.lower()
    bear_lower = bear_final.lower()

    bull_buy = "buy" in bull_lower or "bullish" in bull_lower
    bull_sell = "sell" in bull_lower or "bearish" in bull_lower

    bear_buy = "buy" in bear_lower or "bullish" in bear_lower
    bear_sell = "sell" in bear_lower or "bearish" in bear_lower

    # Both bullish or both bearish = convergence
    both_bullish = bull_buy and bear_buy
    both_bearish = bull_sell and bear_sell

    if both_bullish or both_bearish:
        logger.info("[DebateGuard] Convergence detected — divergence check required")
        return True
    return False
