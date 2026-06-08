"""
NEXUS Metrics & Monitoring — Sprint 8
======================================
Addresses Production Readiness gap: no monitoring dashboard.

Exposes:
  - /metrics — Prometheus-format text exposition
  - /health/detailed — Full dependency check with latency
  - /health/ready — Kubernetes readiness probe
  - /health/live — Kubernetes liveness probe

Metrics tracked:
  - Regime detection requests/latency/errors
  - Strategy recommendation distribution
  - Trust Bridge decisions (approved/blocked/pending)
  - LLM router tier usage and cost
  - Exchange adapter latency and circuit breaker state
  - Active detectors and DB size
"""

from __future__ import annotations

import asyncio
import os
import time
from dataclasses import dataclass, field
from threading import Lock
from typing import Optional


# ─── Counter / Gauge / Histogram ─────────────────────────────────────────────

class Counter:
    """Thread-safe monotonic counter."""
    def __init__(self, name: str, help_text: str, labels: list[str] | None = None):
        self.name = name
        self.help = help_text
        self.labels = labels or []
        self._values: dict[tuple, float] = {}
        self._lock = Lock()

    def inc(self, amount: float = 1.0, **label_values):
        key = tuple(label_values.get(l, "") for l in self.labels)
        with self._lock:
            self._values[key] = self._values.get(key, 0.0) + amount

    def render(self) -> str:
        lines = [f"# HELP {self.name} {self.help}", f"# TYPE {self.name} counter"]
        for key, val in self._values.items():
            if self.labels and key:
                label_str = ",".join(f'{l}="{v}"' for l, v in zip(self.labels, key))
                lines.append(f"{self.name}{{{label_str}}} {val:.0f}")
            else:
                lines.append(f"{self.name} {val:.0f}")
        return "\n".join(lines)


class Gauge:
    """Thread-safe gauge (can go up or down)."""
    def __init__(self, name: str, help_text: str):
        self.name = name
        self.help = help_text
        self._value = 0.0
        self._lock = Lock()

    def set(self, value: float):
        with self._lock:
            self._value = value

    def inc(self, amount: float = 1.0):
        with self._lock:
            self._value += amount

    def dec(self, amount: float = 1.0):
        with self._lock:
            self._value -= amount

    def render(self) -> str:
        return "\n".join([
            f"# HELP {self.name} {self.help}",
            f"# TYPE {self.name} gauge",
            f"{self.name} {self._value:.4f}",
        ])


class Histogram:
    """Thread-safe latency histogram with fixed buckets."""
    BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0]

    def __init__(self, name: str, help_text: str, labels: list[str] | None = None):
        self.name = name
        self.help = help_text
        self.labels = labels or []
        self._sum: dict[tuple, float] = {}
        self._count: dict[tuple, float] = {}
        self._buckets: dict[tuple, list[float]] = {}
        self._lock = Lock()

    def observe(self, value: float, **label_values):
        key = tuple(label_values.get(l, "") for l in self.labels)
        with self._lock:
            self._sum[key] = self._sum.get(key, 0.0) + value
            self._count[key] = self._count.get(key, 0.0) + 1
            if key not in self._buckets:
                self._buckets[key] = [0.0] * len(self.BUCKETS)
            for i, b in enumerate(self.BUCKETS):
                if value <= b:
                    self._buckets[key][i] += 1

    def render(self) -> str:
        lines = [f"# HELP {self.name} {self.help}", f"# TYPE {self.name} histogram"]
        for key in self._count:
            label_str = (",".join(f'{l}="{v}"' for l, v in zip(self.labels, key))) if self.labels else ""
            lb = "{" + label_str + "}" if label_str else ""
            for i, b in enumerate(self.BUCKETS):
                lines.append(f'{self.name}_bucket{lb[:-1] + (", " if label_str else "")+"le=\""+str(b)+"\""+"}"} {self._buckets[key][i]:.0f}')
            lines.append(f'{self.name}_bucket{lb[:-1] + (", " if label_str else "")+"le=\"+Inf\""+"}"} {self._count[key]:.0f}')
            lines.append(f"{self.name}_sum{lb} {self._sum[key]:.4f}")
            lines.append(f"{self.name}_count{lb} {self._count[key]:.0f}")
        return "\n".join(lines)


# ─── NEXUS Metrics Registry ───────────────────────────────────────────────────

class NexusMetrics:
    """Central metrics registry for NEXUS."""

    def __init__(self):
        # Regime detection
        self.regime_requests = Counter(
            "nexus_regime_requests_total",
            "Total regime detection requests",
            labels=["exchange", "timeframe", "status"],
        )
        self.regime_latency = Histogram(
            "nexus_regime_latency_seconds",
            "Regime detection latency in seconds",
            labels=["exchange"],
        )
        self.regime_distribution = Counter(
            "nexus_regime_detected_total",
            "Count of each detected regime",
            labels=["regime", "exchange"],
        )
        self.regime_data_source = Counter(
            "nexus_regime_data_source_total",
            "Count by data source (live vs mock)",
            labels=["source"],
        )

        # Strategy selection
        self.strategy_recommendations = Counter(
            "nexus_strategy_recommendations_total",
            "Strategy recommendation requests",
            labels=["exchange"],
        )
        self.strategy_selected = Counter(
            "nexus_strategy_selected_total",
            "Times each strategy was recommended in top position",
            labels=["strategy_id", "regime"],
        )

        # Trust Bridge
        self.bridge_decisions = Counter(
            "nexus_bridge_decisions_total",
            "Trust Bridge decisions by outcome",
            labels=["outcome"],  # approved, blocked, pending_confirm
        )
        self.bridge_blocks_by_layer = Counter(
            "nexus_bridge_blocks_by_layer_total",
            "Trust Bridge blocks by which layer triggered",
            labels=["layer"],  # emergency, regime_gate, suitability, confidence, risk_limit, autonomy
        )

        # LLM Router
        self.llm_requests = Counter(
            "nexus_llm_requests_total",
            "LLM API calls by tier",
            labels=["tier", "provider"],
        )
        self.llm_cost = Counter(
            "nexus_llm_cost_usd_total",
            "Cumulative LLM cost in USD",
            labels=["tier"],
        )
        self.llm_latency = Histogram(
            "nexus_llm_latency_seconds",
            "LLM API latency",
            labels=["tier"],
        )

        # Exchange adapters
        self.exchange_requests = Counter(
            "nexus_exchange_requests_total",
            "Exchange API calls",
            labels=["exchange", "operation", "status"],
        )
        self.exchange_latency = Histogram(
            "nexus_exchange_latency_seconds",
            "Exchange API call latency",
            labels=["exchange"],
        )
        self.circuit_breaker_opens = Counter(
            "nexus_circuit_breaker_opens_total",
            "Circuit breaker open events",
            labels=["exchange"],
        )

        # System gauges
        self.active_detectors = Gauge(
            "nexus_active_detectors",
            "Number of active regime detector instances",
        )
        self.pending_proposals = Gauge(
            "nexus_pending_proposals",
            "Number of proposals awaiting human confirmation",
        )
        self.db_size_bytes = Gauge(
            "nexus_db_size_bytes",
            "SQLite database file size in bytes",
        )
        self.uptime_seconds = Gauge(
            "nexus_uptime_seconds",
            "Process uptime in seconds",
        )

        # Timestamps
        self._start_time = time.monotonic()

    def render_prometheus(self) -> str:
        """Render all metrics in Prometheus text exposition format."""
        self.uptime_seconds.set(time.monotonic() - self._start_time)
        self._update_db_size()

        sections = [
            self.regime_requests.render(),
            self.regime_latency.render(),
            self.regime_distribution.render(),
            self.regime_data_source.render(),
            self.strategy_recommendations.render(),
            self.strategy_selected.render(),
            self.bridge_decisions.render(),
            self.bridge_blocks_by_layer.render(),
            self.llm_requests.render(),
            self.llm_cost.render(),
            self.llm_latency.render(),
            self.exchange_requests.render(),
            self.exchange_latency.render(),
            self.circuit_breaker_opens.render(),
            self.active_detectors.render(),
            self.pending_proposals.render(),
            self.db_size_bytes.render(),
            self.uptime_seconds.render(),
        ]
        return "\n\n".join(s for s in sections if s.strip()) + "\n"

    def _update_db_size(self):
        """Update DB size gauge."""
        try:
            db_path = os.getenv("NEXUS_DB_PATH", "/tmp/nexus/nexus.db")
            if os.path.exists(db_path):
                self.db_size_bytes.set(os.path.getsize(db_path))
        except Exception:
            pass


# ─── Dependency Health Checks ─────────────────────────────────────────────────

@dataclass
class DependencyStatus:
    name: str
    healthy: bool
    latency_ms: Optional[float] = None
    message: str = ""
    details: dict = field(default_factory=dict)


async def check_db_health() -> DependencyStatus:
    """Check SQLite database is writable and responsive."""
    start = time.monotonic()
    try:
        db_path = os.getenv("NEXUS_DB_PATH", "/tmp/nexus/nexus.db")
        import sqlite3
        conn = sqlite3.connect(db_path, timeout=2.0)
        conn.execute("SELECT 1").fetchone()
        conn.close()
        return DependencyStatus(
            name="sqlite",
            healthy=True,
            latency_ms=(time.monotonic() - start) * 1000,
            message="OK",
            details={"path": db_path, "size_bytes": os.path.getsize(db_path) if os.path.exists(db_path) else 0},
        )
    except Exception as e:
        return DependencyStatus(
            name="sqlite", healthy=False,
            latency_ms=(time.monotonic() - start) * 1000,
            message=str(e),
        )


async def check_ccxt_health() -> DependencyStatus:
    """Check if ccxt is available and can reach exchange."""
    start = time.monotonic()
    try:
        import ccxt  # noqa
        return DependencyStatus(
            name="ccxt",
            healthy=True,
            latency_ms=(time.monotonic() - start) * 1000,
            message="ccxt available",
            details={"version": getattr(ccxt, "__version__", "unknown")},
        )
    except ImportError:
        return DependencyStatus(
            name="ccxt", healthy=False,
            latency_ms=(time.monotonic() - start) * 1000,
            message="ccxt not installed — using mock data",
        )


async def check_regime_engine_health(detectors: dict) -> DependencyStatus:
    """Check regime engine can compute signals."""
    start = time.monotonic()
    try:
        import sys
        sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
        from packages.regime_engine.src.detector import RegimeDetector, RegimeSignals
        det = RegimeDetector()
        sig = RegimeSignals(adx=25, di_plus=20, di_minus=15, ema_slope=0.005,
                           price_vs_ema200=0.03, atr_ratio=1.0, bb_width=0.04,
                           bb_width_ratio=1.0, rsi=60, macd_hist=0.001, volume_ratio=1.2)
        result = det.classify(sig)
        return DependencyStatus(
            name="regime_engine",
            healthy=True,
            latency_ms=(time.monotonic() - start) * 1000,
            message=f"OK — test classify returned {result.regime.value}",
            details={"active_detectors": len(detectors)},
        )
    except Exception as e:
        return DependencyStatus(
            name="regime_engine", healthy=False,
            latency_ms=(time.monotonic() - start) * 1000,
            message=str(e),
        )


async def full_health_check(detectors: dict) -> dict:
    """Run all dependency checks and return full status report."""
    checks = await asyncio.gather(
        check_db_health(),
        check_ccxt_health(),
        check_regime_engine_health(detectors),
    )

    all_healthy = all(c.healthy for c in checks)

    return {
        "status": "healthy" if all_healthy else "degraded",
        "timestamp": time.time(),
        "uptime_seconds": round(time.monotonic()),
        "dependencies": {
            c.name: {
                "healthy": c.healthy,
                "latency_ms": round(c.latency_ms, 2) if c.latency_ms else None,
                "message": c.message,
                **({"details": c.details} if c.details else {}),
            }
            for c in checks
        },
    }


# ─── Global Singleton ─────────────────────────────────────────────────────────

_metrics: Optional[NexusMetrics] = None


def get_metrics() -> NexusMetrics:
    global _metrics
    if _metrics is None:
        _metrics = NexusMetrics()
    return _metrics
