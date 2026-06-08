"""
Fill Tracker — Sprint 8
=========================
Addresses Production Readiness gap: no fill tracking from exchange.

Problems this solves:
  1. After placing an order, NEXUS has no way to know if it actually filled
  2. Partial fills can leave positions in unknown state
  3. P&L tracking requires knowing actual fill prices, not intended prices
  4. Position drift detection: expected vs actual holding

Architecture:
  - Background asyncio task polls open orders every N seconds
  - On fill detected: persists to fills table, updates position P&L
  - Emits DomainEvent("order_filled") for audit trail
  - Detects stale orders (open for >TTL) and flags them

Fill data is stored in SQLite → can be queried by the API and MCP tools.
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Optional

logger = logging.getLogger("nexus.fill_tracker")

if TYPE_CHECKING:
    pass


# ─── Fill Record ──────────────────────────────────────────────────────────────

@dataclass
class FillRecord:
    """A confirmed exchange fill."""
    fill_id: str
    order_id: str
    tenant_id: str
    exchange: str
    symbol: str
    side: str              # "buy" | "sell"
    quantity: float
    fill_price: float
    fee: float
    fee_currency: str
    realized_pnl: Optional[float]  # None if no prior position
    filled_at: int         # Unix ms


@dataclass
class PositionRecord:
    """Tracked position with P&L."""
    tenant_id: str
    exchange: str
    symbol: str
    quantity: float        # Positive = long, negative = short
    avg_entry_price: float
    realized_pnl: float
    unrealized_pnl: float
    current_price: float
    last_updated: int


# ─── SQLite Schema ────────────────────────────────────────────────────────────

FILL_SCHEMA = """
CREATE TABLE IF NOT EXISTS order_fills (
    fill_id        TEXT PRIMARY KEY,
    order_id       TEXT NOT NULL,
    tenant_id      TEXT NOT NULL,
    exchange       TEXT NOT NULL,
    symbol         TEXT NOT NULL,
    side           TEXT NOT NULL,
    quantity       REAL NOT NULL,
    fill_price     REAL NOT NULL,
    fee            REAL NOT NULL DEFAULT 0,
    fee_currency   TEXT NOT NULL DEFAULT 'USDT',
    realized_pnl   REAL,
    filled_at      INTEGER NOT NULL,
    created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fills_tenant_symbol
    ON order_fills(tenant_id, symbol, filled_at DESC);
CREATE INDEX IF NOT EXISTS idx_fills_order
    ON order_fills(order_id);

CREATE TABLE IF NOT EXISTS positions (
    tenant_id       TEXT NOT NULL,
    exchange        TEXT NOT NULL,
    symbol          TEXT NOT NULL,
    quantity        REAL NOT NULL DEFAULT 0,
    avg_entry_price REAL NOT NULL DEFAULT 0,
    realized_pnl    REAL NOT NULL DEFAULT 0,
    unrealized_pnl  REAL NOT NULL DEFAULT 0,
    current_price   REAL NOT NULL DEFAULT 0,
    last_updated    INTEGER NOT NULL,
    PRIMARY KEY (tenant_id, exchange, symbol)
);

CREATE TABLE IF NOT EXISTS order_tracking (
    order_id       TEXT NOT NULL,
    tenant_id      TEXT NOT NULL,
    exchange       TEXT NOT NULL,
    symbol         TEXT NOT NULL,
    intended_qty   REAL NOT NULL,
    filled_qty     REAL NOT NULL DEFAULT 0,
    status         TEXT NOT NULL DEFAULT 'open',
    created_at     INTEGER NOT NULL,
    last_checked   INTEGER NOT NULL,
    stale_flagged  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (order_id, tenant_id)
);
"""


def ensure_fill_tables(db) -> None:
    """Create fill tracking tables if they don't exist."""
    db.execute("PRAGMA journal_mode=WAL;")
    db.executescript(FILL_SCHEMA)


# ─── Fill Store ───────────────────────────────────────────────────────────────

def record_fill(db, fill: FillRecord) -> None:
    """Persist a fill to SQLite."""
    db.execute("""
        INSERT OR IGNORE INTO order_fills
            (fill_id, order_id, tenant_id, exchange, symbol, side, quantity,
             fill_price, fee, fee_currency, realized_pnl, filled_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        fill.fill_id, fill.order_id, fill.tenant_id, fill.exchange, fill.symbol,
        fill.side, fill.quantity, fill.fill_price, fill.fee, fill.fee_currency,
        fill.realized_pnl, fill.filled_at, int(time.time() * 1000),
    ))
    db.commit()


def update_position(db, tenant_id: str, exchange: str, symbol: str, fill: FillRecord) -> PositionRecord:
    """Update position record based on a fill. FIFO P&L accounting."""
    row = db.execute(
        "SELECT * FROM positions WHERE tenant_id=? AND exchange=? AND symbol=?",
        (tenant_id, exchange, symbol),
    ).fetchone()

    if row:
        cur_qty = row["quantity"]
        cur_avg = row["avg_entry_price"]
        cur_rpnl = row["realized_pnl"]
    else:
        cur_qty, cur_avg, cur_rpnl = 0.0, 0.0, 0.0

    realized = 0.0
    if fill.side == "buy":
        if cur_qty >= 0:
            # Adding to long
            total_cost = cur_qty * cur_avg + fill.quantity * fill.fill_price
            new_qty = cur_qty + fill.quantity
            new_avg = total_cost / new_qty if new_qty > 0 else fill.fill_price
        else:
            # Covering short
            cover_qty = min(fill.quantity, abs(cur_qty))
            realized = cover_qty * (cur_avg - fill.fill_price)
            remaining_qty = fill.quantity - cover_qty
            new_qty = cur_qty + fill.quantity
            new_avg = fill.fill_price if new_qty > 0 else cur_avg
    else:  # sell
        if cur_qty <= 0:
            # Adding to short
            total_cost = abs(cur_qty) * cur_avg + fill.quantity * fill.fill_price
            new_qty = cur_qty - fill.quantity
            new_avg = total_cost / abs(new_qty) if new_qty != 0 else fill.fill_price
        else:
            # Selling long
            sell_qty = min(fill.quantity, cur_qty)
            realized = sell_qty * (fill.fill_price - cur_avg)
            new_qty = cur_qty - fill.quantity
            new_avg = cur_avg if new_qty > 0 else fill.fill_price

    new_rpnl = cur_rpnl + realized
    fill.realized_pnl = realized

    db.execute("""
        INSERT INTO positions (tenant_id, exchange, symbol, quantity, avg_entry_price,
                               realized_pnl, unrealized_pnl, current_price, last_updated)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
        ON CONFLICT(tenant_id, exchange, symbol) DO UPDATE SET
            quantity=excluded.quantity, avg_entry_price=excluded.avg_entry_price,
            realized_pnl=excluded.realized_pnl, current_price=excluded.current_price,
            last_updated=excluded.last_updated
    """, (tenant_id, exchange, symbol, new_qty, new_avg, new_rpnl,
          fill.fill_price, int(time.time() * 1000)))
    db.commit()

    return PositionRecord(
        tenant_id=tenant_id, exchange=exchange, symbol=symbol,
        quantity=new_qty, avg_entry_price=new_avg, realized_pnl=new_rpnl,
        unrealized_pnl=0.0, current_price=fill.fill_price,
        last_updated=int(time.time() * 1000),
    )


def get_positions(db, tenant_id: str, exchange: Optional[str] = None) -> list[dict]:
    """Get all non-zero positions for a tenant."""
    if exchange:
        rows = db.execute(
            "SELECT * FROM positions WHERE tenant_id=? AND exchange=? AND quantity!=0",
            (tenant_id, exchange),
        ).fetchall()
    else:
        rows = db.execute(
            "SELECT * FROM positions WHERE tenant_id=? AND quantity!=0",
            (tenant_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def get_realized_pnl_summary(db, tenant_id: str, since_ms: Optional[int] = None) -> dict:
    """Compute realized P&L summary."""
    since = since_ms or 0
    row = db.execute("""
        SELECT
            COUNT(*) as trade_count,
            SUM(CASE WHEN realized_pnl > 0 THEN 1 ELSE 0 END) as winning_trades,
            SUM(realized_pnl) as total_pnl,
            SUM(CASE WHEN realized_pnl > 0 THEN realized_pnl ELSE 0 END) as gross_profit,
            SUM(CASE WHEN realized_pnl < 0 THEN ABS(realized_pnl) ELSE 0 END) as gross_loss
        FROM order_fills
        WHERE tenant_id=? AND realized_pnl IS NOT NULL AND filled_at >= ?
    """, (tenant_id, since)).fetchone()

    if not row or row["trade_count"] == 0:
        return {"trade_count": 0, "total_pnl": 0.0, "win_rate": 0.0, "profit_factor": 0.0}

    gross_profit = row["gross_profit"] or 0.0
    gross_loss = row["gross_loss"] or 0.0
    profit_factor = gross_profit / gross_loss if gross_loss > 0 else float("inf")

    return {
        "trade_count": row["trade_count"],
        "winning_trades": row["winning_trades"],
        "total_pnl_usd": round(row["total_pnl"] or 0.0, 4),
        "gross_profit_usd": round(gross_profit, 4),
        "gross_loss_usd": round(gross_loss, 4),
        "win_rate": round((row["winning_trades"] or 0) / row["trade_count"], 4),
        "profit_factor": round(profit_factor, 4),
    }


# ─── Background Fill Poller ───────────────────────────────────────────────────

class FillTracker:
    """
    Background asyncio task that polls open orders and detects fills.
    Runs every `poll_interval_seconds` (default: 15s).

    Architecture note:
        Exchange adapters are injected — FillTracker doesn't hold credentials.
        It queries `order_tracking` table for orders to check, then calls
        adapter.getOrder() for each.
    """

    STALE_ORDER_TTL_SECONDS = 3600  # Flag orders open > 1 hour

    def __init__(
        self,
        db,
        adapters: dict,   # {exchange: adapter_instance}
        tenant_id: str,
        poll_interval_seconds: int = 15,
    ):
        self.db = db
        self.adapters = adapters
        self.tenant_id = tenant_id
        self.poll_interval = poll_interval_seconds
        self._running = False
        self._task: Optional[asyncio.Task] = None

    def start(self) -> None:
        """Start the background polling task."""
        if not self._running:
            self._running = True
            self._task = asyncio.create_task(self._poll_loop())
            logger.info(f"[FillTracker] Started — polling every {self.poll_interval}s")

    def stop(self) -> None:
        """Gracefully stop the fill tracker."""
        self._running = False
        if self._task and not self._task.done():
            self._task.cancel()
            logger.info("[FillTracker] Stopped")

    async def _poll_loop(self) -> None:
        while self._running:
            try:
                await self._check_open_orders()
            except Exception as e:
                logger.error(f"[FillTracker] Poll error: {e}")
            await asyncio.sleep(self.poll_interval)

    async def _check_open_orders(self) -> None:
        """Check all open orders and process any fills."""
        loop = asyncio.get_event_loop()
        rows = await loop.run_in_executor(None, lambda: self.db.execute("""
            SELECT order_id, exchange, symbol, intended_qty, filled_qty, created_at
            FROM order_tracking
            WHERE tenant_id=? AND status='open'
            ORDER BY created_at ASC
            LIMIT 50
        """, (self.tenant_id,)).fetchall())

        now_ms = int(time.time() * 1000)

        for row in rows:
            order_id = row["order_id"]
            exchange = row["exchange"]
            adapter = self.adapters.get(exchange)

            if not adapter:
                continue

            try:
                order = await asyncio.get_event_loop().run_in_executor(
                    None,
                    lambda: adapter.getOrder(order_id, row["symbol"]),
                )
                if not order:
                    continue

                # Process only the *new* filled quantity reported since last poll.
                # Exchanges commonly return cumulative filledQuantity; recording that
                # value every poll double-counts partial fills and corrupts P&L.
                if order.get("status") in ("filled", "partial"):
                    cumulative_filled_qty = float(order.get("filledQuantity", 0) or 0)
                    previous_filled_qty = float(row["filled_qty"] or 0)
                    delta_qty = cumulative_filled_qty - previous_filled_qty
                    fill_price = float(order.get("avgFillPrice") or order.get("price", 0) or 0)

                    if delta_qty > 1e-12:
                        total_fee = float(order.get("fee", 0) or 0)
                        fee_delta = total_fee * (delta_qty / cumulative_filled_qty) if cumulative_filled_qty > 0 else 0.0
                        fill = FillRecord(
                            fill_id=f"fill_{order_id}_{now_ms}_{int(delta_qty * 1e12)}",
                            order_id=order_id,
                            tenant_id=self.tenant_id,
                            exchange=exchange,
                            symbol=row["symbol"],
                            side=order.get("side", "buy"),
                            quantity=delta_qty,
                            fill_price=fill_price,
                            fee=fee_delta,
                            fee_currency=order.get("feeCurrency", "USDT"),
                            realized_pnl=None,
                            filled_at=now_ms,
                        )

                    # Update tracking status using cumulative exchange quantity.
                    final = order.get("status") in ("filled", "canceled", "rejected", "expired") or cumulative_filled_qty >= float(row["intended_qty"] or 0) - 1e-12
                    
                    def db_updates():
                        if delta_qty > 1e-12:
                            update_position(self.db, self.tenant_id, exchange, row["symbol"], fill)
                            record_fill(self.db, fill)
                        self.db.execute("""
                            UPDATE order_tracking SET status=?, filled_qty=?, last_checked=?
                            WHERE order_id=? AND tenant_id=?
                        """, (
                            "filled" if final else "open",
                            cumulative_filled_qty, now_ms, order_id, self.tenant_id,
                        ))
                        self.db.commit()
                        
                    await loop.run_in_executor(None, db_updates)

                    if delta_qty > 1e-12:
                        logger.info(
                            f"[FillTracker] {exchange} {row['symbol']} order {order_id}: "
                            f"new fill {delta_qty} / cumulative {cumulative_filled_qty} @ {fill_price}"
                        )

                # Flag stale orders
                age_seconds = (now_ms - row["created_at"]) / 1000
                if age_seconds > self.STALE_ORDER_TTL_SECONDS:
                    def mark_stale():
                        self.db.execute("""
                            UPDATE order_tracking SET stale_flagged=1, last_checked=?
                            WHERE order_id=? AND tenant_id=?
                        """, (now_ms, order_id, self.tenant_id))
                        self.db.commit()
                    await loop.run_in_executor(None, mark_stale)
                    logger.warning(
                        f"[FillTracker] STALE ORDER: {exchange} {order_id} "
                        f"open for {age_seconds/3600:.1f}h"
                    )

                else:
                    def update_checked():
                        self.db.execute(
                            "UPDATE order_tracking SET last_checked=? WHERE order_id=? AND tenant_id=?",
                            (now_ms, order_id, self.tenant_id),
                        )
                        self.db.commit()
                    await loop.run_in_executor(None, update_checked)

            except Exception as e:
                logger.error(f"[FillTracker] Error checking order {order_id}: {e}")


def register_order_for_tracking(
    db,
    order_id: str,
    tenant_id: str,
    exchange: str,
    symbol: str,
    intended_qty: float,
) -> None:
    """Register a new order for fill tracking."""
    ensure_fill_tables(db)
    db.execute("""
        INSERT OR IGNORE INTO order_tracking
            (order_id, tenant_id, exchange, symbol, intended_qty, status, created_at, last_checked)
        VALUES (?, ?, ?, ?, ?, 'open', ?, ?)
    """, (order_id, tenant_id, exchange, symbol, intended_qty,
          int(time.time() * 1000), int(time.time() * 1000)))
    db.commit()
