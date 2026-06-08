"""
Memory Bridge — packages/intelligence/src/memory_bridge.py
============================================================
T1.4 from NEXUS Implementation Plan (Phase 1, P1)

Connects TradingAgents TradingMemoryLog to NEXUS bridge_audit_log in SQLite.

Two-phase architecture (from FinMem research):
  Phase A (immediate): Every TrustBridge.evaluate() decision stored via store_decision()
  Phase B (async):     Nightly job resolves pending entries with actual P&L from FillTracker

Why this matters:
  Without Phase A: the system has no memory — makes same mistakes repeatedly.
  Without Phase B: decisions are logged but never reflected upon (no learning).

The reflection loop:
  1. Decision stored as "pending" at trade time
  2. N days later, FillTracker has actual P&L
  3. Reflector LLM writes 2-4 sentence lesson from outcome
  4. Next analysis injected with past lessons via get_past_context()

Research backing:
  FinMem (120 citations): layered memory with timeliness weighting → superior returns
  ATLAS (2025): Adaptive-OPRO real-time stochastic feedback consistently outperforms

Integration with NEXUS:
  - Reads from bridge_audit table (SQLite, always available)
  - Writes back to TradingMemoryLog markdown file
  - Nightly job triggered by: INTELLIGENCE_MEMORY_RESOLVE_DAYS=3 env var
  - Never blocks trading operations (fire-and-forget async task)
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Optional

logger = logging.getLogger("nexus.memory_bridge")


# ─── Types ────────────────────────────────────────────────────────────────────


@dataclass
class PendingDecision:
    """A decision awaiting outcome resolution."""
    decision_id: str
    tenant_id: str
    symbol: str
    exchange: str
    side: str
    quantity: float
    adjusted_quantity: float
    regime: str
    regime_confidence: float
    intelligence_action: Optional[str]       # From IntelligenceResult
    intelligence_reasoning: Optional[str]
    entry_price: Optional[float]
    created_at: int                          # Unix ms
    trade_date: str                          # ISO date "YYYY-MM-DD"


@dataclass
class OutcomeUpdate:
    """Resolved outcome for a pending decision."""
    decision_id: str
    symbol: str
    trade_date: str
    exit_price: float
    raw_return: float                        # Realized P&L %
    alpha_return: float                      # vs buy-and-hold
    holding_days: int
    reflection: str                          # LLM-generated lesson


# ─── Memory Bridge ────────────────────────────────────────────────────────────


class MemoryBridge:
    """
    Bridges NEXUS SQLite audit trail with TradingAgents TradingMemoryLog.

    Phase A (immediate):
        store_intelligence_decision() → called after every bridge.evaluate()
        Writes to bridge_audit table + stores in memory log as "pending"

    Phase B (async nightly):
        resolve_pending_decisions() → called by nightly scheduler
        Reads fills from FillTracker, computes P&L, generates reflections
        Updates memory log with outcomes
    """

    def __init__(
        self,
        db,                              # sqlite3.Connection or better-sqlite3
        memory_log_path: Optional[str] = None,
        llm_client: Any = None,          # Optional LLM for reflection generation
        resolve_after_days: int = 3,     # How many days before resolving
        max_entries: int = 200,
    ):
        self._db = db
        self._memory_log_path = memory_log_path or os.getenv(
            "INTELLIGENCE_MEMORY_LOG_PATH", "/tmp/nexus/memory.md"
        )
        self._llm_client = llm_client
        self._resolve_after_days = resolve_after_days
        self._max_entries = max_entries
        self._memory_log: Any = None  # Lazy-loaded

    def _get_memory_log(self):
        """Lazy-load TradingMemoryLog to avoid import cost when intelligence disabled."""
        if self._memory_log is None:
            try:
                from tradingagents.agents.utils.memory import TradingMemoryLog
                self._memory_log = TradingMemoryLog(config={
                    "memory_log_path": self._memory_log_path,
                    "memory_log_max_entries": self._max_entries,
                })
            except ImportError:
                logger.warning("[MemoryBridge] tradingagents not installed — memory disabled")
        return self._memory_log

    # ─── Phase A: Store decision ─────────────────────────────────────────────

    def store_intelligence_decision(
        self,
        pending: PendingDecision,
        intelligence_decision_text: str,
    ) -> None:
        """
        Phase A: Store a decision in the memory log as "pending" outcome.

        Called immediately after TrustBridge.evaluate() + intelligence analysis.
        Non-blocking — if memory log fails, never disrupts trading.
        """
        ml = self._get_memory_log()
        if not ml:
            return

        ticker = pending.symbol.split("/")[0].split(":")[0]
        try:
            ml.store_decision(
                ticker=ticker,
                trade_date=pending.trade_date,
                final_trade_decision=intelligence_decision_text,
            )
            logger.debug(f"[MemoryBridge] Stored decision for {ticker} on {pending.trade_date}")
        except Exception as e:
            logger.warning(f"[MemoryBridge] store_decision failed (non-fatal): {e}")

    def get_memory_context(self, symbol: str) -> str:
        """
        Get past decision context to inject into analyst prompts.

        Returns formatted string of past decisions + reflections for this symbol.
        Returns "" if no history or memory log unavailable.
        """
        ml = self._get_memory_log()
        if not ml:
            return ""

        ticker = symbol.split("/")[0].split(":")[0]
        try:
            context = ml.get_past_context(ticker, n_same=5, n_cross=3)
            return context or ""
        except Exception as e:
            logger.warning(f"[MemoryBridge] get_past_context failed (non-fatal): {e}")
            return ""

    # ─── Phase B: Resolve outcomes ───────────────────────────────────────────

    async def resolve_pending_decisions(self) -> int:
        """
        Phase B: Nightly job that resolves pending decisions with actual P&L.

        Workflow:
          1. Find pending decisions older than resolve_after_days
          2. Look up fills from FillTracker for these orders
          3. Compute actual P&L vs expected
          4. Generate LLM reflection for each resolved decision
          5. Update memory log with outcome

        Returns: number of decisions resolved
        """
        pending = self._load_pending_decisions()
        if not pending:
            return 0

        cutoff_ms = int((time.time() - self._resolve_after_days * 86400) * 1000)
        to_resolve = [p for p in pending if p.created_at < cutoff_ms]

        if not to_resolve:
            logger.debug(f"[MemoryBridge] {len(pending)} pending decisions, none mature yet")
            return 0

        logger.info(f"[MemoryBridge] Resolving {len(to_resolve)} matured decisions")
        resolved = 0

        for decision in to_resolve:
            try:
                outcome = await self._compute_outcome(decision)
                if outcome:
                    self._apply_outcome(outcome)
                    resolved += 1
            except Exception as e:
                logger.error(f"[MemoryBridge] Resolution failed for {decision.decision_id}: {e}")

        return resolved

    def _load_pending_decisions(self) -> list[PendingDecision]:
        """Load pending decisions from bridge_audit table."""
        try:
            rows = self._db.execute("""
                SELECT
                    ba.id, ba.tenant_id, ba.symbol, ba.exchange, ba.side,
                    ba.quantity, ba.adjusted_qty, ba.decision_reason,
                    ba.created_at,
                    rh.regime, rh.confidence
                FROM bridge_audit ba
                LEFT JOIN regime_history rh
                    ON rh.tenant_id = ba.tenant_id
                    AND rh.symbol = ba.symbol
                    AND rh.created_at <= ba.created_at
                WHERE ba.approved = 1
                  AND ba.id NOT IN (
                      SELECT DISTINCT decision_id FROM memory_resolutions
                      WHERE decision_id IS NOT NULL
                  )
                ORDER BY ba.created_at ASC
                LIMIT 100
            """).fetchall()
        except Exception:
            # Table may not exist yet
            return []

        decisions = []
        for row in (rows or []):
            row_dict = dict(row) if hasattr(row, "keys") else {
                "id": row[0], "tenant_id": row[1], "symbol": row[2],
                "exchange": row[3], "side": row[4], "quantity": row[5],
                "adjusted_qty": row[6], "decision_reason": row[7],
                "created_at": row[8], "regime": row[9], "confidence": row[10],
            }
            trade_date = datetime.fromtimestamp(
                row_dict["created_at"] / 1000
            ).strftime("%Y-%m-%d")
            decisions.append(PendingDecision(
                decision_id=str(row_dict["id"]),
                tenant_id=row_dict.get("tenant_id", "default"),
                symbol=row_dict.get("symbol", ""),
                exchange=row_dict.get("exchange", ""),
                side=row_dict.get("side", "buy"),
                quantity=float(row_dict.get("quantity", 0)),
                adjusted_quantity=float(row_dict.get("adjusted_qty", 0)),
                regime=row_dict.get("regime", "unknown"),
                regime_confidence=float(row_dict.get("confidence") or 0),
                intelligence_action=None,
                intelligence_reasoning=row_dict.get("decision_reason"),
                entry_price=None,
                created_at=int(row_dict["created_at"]),
                trade_date=trade_date,
            ))
        return decisions

    async def _compute_outcome(self, decision: PendingDecision) -> Optional[OutcomeUpdate]:
        """
        Compute actual outcome from FillTracker data.
        Returns None if not enough data yet.
        """
        # Load fills for this symbol around the decision date
        try:
            since_ms = decision.created_at
            until_ms = int(time.time() * 1000)

            rows = self._db.execute("""
                SELECT fill_price, quantity, side, realized_pnl, filled_at
                FROM order_fills
                WHERE symbol = ? AND filled_at >= ? AND filled_at <= ?
                ORDER BY filled_at ASC
                LIMIT 20
            """, (decision.symbol, since_ms, until_ms)).fetchall()
        except Exception:
            return None

        if not rows:
            return None

        # Simple P&L computation: entry fill vs exit fill
        fills = [dict(r) if hasattr(r, "keys") else {
            "fill_price": r[0], "quantity": r[1], "side": r[2],
            "realized_pnl": r[3], "filled_at": r[4]
        } for r in rows]

        total_pnl = sum(f.get("realized_pnl") or 0 for f in fills)
        if total_pnl == 0:
            return None

        entry_fill = fills[0]
        exit_fill = fills[-1]
        holding_days = max(1, int(
            (exit_fill["filled_at"] - entry_fill["filled_at"]) / (1000 * 86400)
        ))

        entry_price = entry_fill.get("fill_price", 1.0)
        raw_return = total_pnl / (entry_price * entry_fill.get("quantity", 1.0)) if entry_price > 0 else 0.0
        alpha_return = raw_return * 0.7  # Simplified alpha — TODO: benchmark comparison

        # Generate reflection via LLM if available
        reflection = await self._generate_reflection(decision, total_pnl, raw_return, holding_days)

        # Mark as resolved
        self._mark_resolved(decision.decision_id)

        return OutcomeUpdate(
            decision_id=decision.decision_id,
            symbol=decision.symbol,
            trade_date=decision.trade_date,
            exit_price=exit_fill.get("fill_price", 0),
            raw_return=raw_return,
            alpha_return=alpha_return,
            holding_days=holding_days,
            reflection=reflection,
        )

    async def _generate_reflection(
        self,
        decision: PendingDecision,
        realized_pnl: float,
        raw_return: float,
        holding_days: int,
    ) -> str:
        """Generate 2-4 sentence LLM reflection on the trade outcome."""
        if self._llm_client is None:
            # Fallback: rule-based reflection
            direction = "profit" if realized_pnl > 0 else "loss"
            regime_note = f"Regime was {decision.regime} ({decision.regime_confidence:.0%} confidence)."
            return (
                f"{direction.title()} of {raw_return:+.1%} over {holding_days}d. "
                f"{regime_note} "
                f"Side: {decision.side}. "
                f"{'Regime-aligned trade — continue using this regime signal.' if realized_pnl > 0 else 'Review regime signal quality for this pattern.'}"
            )

        prompt = f"""
You are a systematic trading analyst writing a brief reflection on a completed trade.

Trade details:
- Symbol: {decision.symbol}
- Side: {decision.side}
- Regime at entry: {decision.regime} ({decision.regime_confidence:.0%} confidence)
- Holding period: {holding_days} days
- Return: {raw_return:+.1%}
- P&L: ${realized_pnl:+.2f}

Write exactly 2-4 sentences analyzing what worked or didn't work. Be specific about:
1. Whether the regime signal was predictive
2. What timing/sizing lesson can be learned
3. What to do differently next time (if it was a loss)

Be concise and actionable. No fluff.
"""
        try:
            response = await asyncio.get_event_loop().run_in_executor(
                None,
                lambda: self._llm_client.generate(prompt, max_tokens=200)
            )
            return response.strip()[:500]
        except Exception as e:
            logger.warning(f"[MemoryBridge] Reflection LLM failed: {e}")
            return (
                f"Trade resulted in {raw_return:+.1%} over {holding_days}d in {decision.regime} regime. "
                f"{'Positive outcome — regime signal was reliable.' if realized_pnl > 0 else 'Negative outcome — review regime alignment for similar setups.'}"
            )

    def _apply_outcome(self, outcome: OutcomeUpdate) -> None:
        """Write resolved outcome back to TradingMemoryLog."""
        ml = self._get_memory_log()
        if not ml:
            return
        ticker = outcome.symbol.split("/")[0].split(":")[0]
        try:
            ml.update_with_outcome(
                ticker=ticker,
                trade_date=outcome.trade_date,
                raw_return=outcome.raw_return,
                alpha_return=outcome.alpha_return,
                holding_days=outcome.holding_days,
                reflection=outcome.reflection,
            )
        except Exception as e:
            logger.warning(f"[MemoryBridge] update_with_outcome failed: {e}")

    def _mark_resolved(self, decision_id: str) -> None:
        """Record that this decision has been resolved (prevents re-processing)."""
        try:
            self._db.execute("""
                CREATE TABLE IF NOT EXISTS memory_resolutions (
                    decision_id TEXT PRIMARY KEY,
                    resolved_at INTEGER NOT NULL
                )
            """)
            self._db.execute(
                "INSERT OR IGNORE INTO memory_resolutions (decision_id, resolved_at) VALUES (?, ?)",
                (decision_id, int(time.time() * 1000))
            )
            if hasattr(self._db, "commit"):
                self._db.commit()
        except Exception as e:
            logger.warning(f"[MemoryBridge] mark_resolved failed: {e}")


# ─── Singleton ─────────────────────────────────────────────────────────────────

_bridge: Optional[MemoryBridge] = None


def get_memory_bridge(db, **kwargs) -> MemoryBridge:
    """Get or create singleton MemoryBridge."""
    global _bridge
    if _bridge is None:
        _bridge = MemoryBridge(db=db, **kwargs)
    return _bridge
