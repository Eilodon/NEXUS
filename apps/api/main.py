"""
NEXUS API — Sprint 8 (Maximum Production Hardening)
=====================================================
S8-Sec1: Rate limiting (60/300 req/min per IP/key)
S8-Sec2: Request size limit (64KB)
S8-Sec3: Security headers (HSTS, X-Frame, CSP, etc.)
S8-Sec4: Request audit logging with redaction
S8-Arch1: Kalman filter smoother (75% lag reduction vs EMA200)
S8-Arch2: Bayesian regime posterior via /regime/{symbol}/posterior
S8-Prod1: Prometheus /metrics endpoint
S8-Prod2: /health/detailed + /health/ready + /health/live
S8-Prod3: Fill tracker background service
S8-Prod4: Graceful shutdown
S8-Data1: /backtest/{strategy_id} walk-forward endpoint
S8-Data2: /positions + /pnl endpoints
S8-Webhook: /webhook/{exchange} with HMAC verification
"""

import asyncio
import hashlib
import hmac
import logging
import os
import sys
import time
from contextlib import asynccontextmanager
from typing import AsyncGenerator, Optional

import numpy as np
import pandas as pd
import uvicorn
from fastapi import FastAPI, HTTPException, Query, Request, Security
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse, StreamingResponse
from fastapi.security.api_key import APIKeyHeader
from pydantic import BaseModel

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from packages.regime_engine.src.detector import RegimeDetector, RegimeResult, Regime, compute_signals
from packages.regime_engine.src.strategy_registry import select_strategies, count_strategies, StrategySelection, STRATEGIES
from packages.regime_engine.src.kalman_smoother import compute_kalman_signals
from packages.regime_engine.src.regime_transitions import get_transition_matrix
from packages.regime_engine.src.backtest_engine import get_backtest_engine
from apps.api.middleware import (
    RateLimitMiddleware, RequestSizeLimitMiddleware,
    SecurityHeadersMiddleware, RequestAuditMiddleware,
    verify_webhook_or_raise, WebhookSignatureError,
)
from apps.api.metrics import get_metrics, full_health_check
from apps.api.fill_tracker import (
    FillTracker, ensure_fill_tables, get_positions,
    get_realized_pnl_summary, register_order_for_tracking,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("nexus.api")

# ─── Auth ─────────────────────────────────────────────────────────────────────

API_KEY_HEADER = APIKeyHeader(name="X-API-Key", auto_error=False)
_VALID_API_KEYS: set[str] = set()
_API_KEY_TENANTS: dict[str, str] = {}


def _is_production() -> bool:
    env = (os.getenv("APP_ENV") or os.getenv("ENV") or os.getenv("NODE_ENV") or "").lower()
    return env in {"prod", "production"}


def _ensure_app_state(state) -> None:
    """Initialize state used by handlers. Some test clients do not run lifespan."""
    if not hasattr(state, "detectors"):
        state.detectors = {}
    if not hasattr(state, "detector_locks"):
        state.detector_locks = {}
    if not hasattr(state, "fill_tracker"):
        state.fill_tracker = None
    if not hasattr(state, "db"):
        state.db = None


def _load_api_keys() -> set[str]:
    raw = os.getenv("NEXUS_API_KEY", "")
    if not raw:
        if _is_production():
            raise RuntimeError("NEXUS_API_KEY must be set in production")
        logger.warning("[NEXUS] NEXUS_API_KEY not set — auth disabled (dev only)")
        return set()
    return {k.strip() for k in raw.split(",") if k.strip()}


def _load_api_key_tenants() -> dict[str, str]:
    """Optional key-to-tenant binding: NEXUS_API_KEY_TENANTS='key1:tenantA,key2:tenantB'."""
    mapping: dict[str, str] = {}
    raw = os.getenv("NEXUS_API_KEY_TENANTS", "")
    for item in raw.split(","):
        if not item.strip() or ":" not in item:
            continue
        key, tenant = item.split(":", 1)
        key, tenant = key.strip(), tenant.strip()
        if key and tenant:
            mapping[key] = tenant
    return mapping


def _resolve_tenant(api_key: str, requested_tenant: str | None = None) -> str:
    default_tenant = os.getenv("NEXUS_TENANT_ID", "default")
    tenant = _API_KEY_TENANTS.get(api_key, default_tenant)
    if _is_production() and requested_tenant and requested_tenant != tenant:
        raise HTTPException(status_code=403, detail="Tenant is bound to the authenticated API key")
    return requested_tenant or tenant


def _hash_api_key(raw_key: str) -> str:
    pepper = os.getenv("NEXUS_SERVER_PEPPER")
    if not pepper and _is_production():
        raise RuntimeError("FATAL: NEXUS_SERVER_PEPPER is required in production")
    return hmac.new((pepper or "dev_pepper").encode("utf-8"), raw_key.encode("utf-8"), hashlib.sha256).hexdigest()

async def verify_api_key(request: Request, api_key: Optional[str] = Security(API_KEY_HEADER)) -> str:
    if not api_key:
        if not _is_production(): return "dev"
        raise HTTPException(status_code=401, detail="Invalid or missing X-API-Key header")
    
    db = getattr(request.app.state, "db", None)
    if db:
        key_hash = _hash_api_key(api_key)
        try:
            row = db.execute("SELECT key_id, tenant_id FROM api_keys WHERE key_hash = ? AND status = 'active'", (key_hash,)).fetchone()
            if row:
                db.execute("UPDATE api_keys SET last_used_at = ? WHERE key_id = ?", (int(time.time() * 1000), row["key_id"]))
                db.commit()
                return api_key
        except Exception as e:
            logger.error(f"[NEXUS] API key DB verification error: {e}")
            if _is_production():
                raise HTTPException(status_code=500, detail="Internal Auth Error")

    # Fallback for dev / bootstrap ONLY
    if not _is_production() and api_key in _VALID_API_KEYS:
        return api_key

    raise HTTPException(status_code=401, detail="Invalid or missing X-API-Key header")


# ─── Lifespan ─────────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator:
    global _VALID_API_KEYS, _API_KEY_TENANTS
    _VALID_API_KEYS = _load_api_keys()
    _API_KEY_TENANTS = _load_api_key_tenants()
    _ensure_app_state(app.state)

    try:
        import sqlite3
        db_path = os.getenv("NEXUS_DB_PATH", "/tmp/nexus/nexus.db")
        os.makedirs(os.path.dirname(db_path), exist_ok=True)
        db = sqlite3.connect(db_path, check_same_thread=False)
        db.row_factory = sqlite3.Row
        ensure_fill_tables(db)
        app.state.db = db
        ft = FillTracker(db, {}, "default")
        ft.start()
        app.state.fill_tracker = ft
    except Exception as e:
        logger.warning(f"[NEXUS] DB/FillTracker init failed: {e}")

    logger.info(f"[NEXUS] API Sprint 8 ready. Strategies: {count_strategies()}")
    yield

    logger.info("[NEXUS] Graceful shutdown...")
    if app.state.fill_tracker:
        app.state.fill_tracker.stop()
    if app.state.db:
        app.state.db.close()
    logger.info("[NEXUS] Shutdown complete.")


# ─── App ──────────────────────────────────────────────────────────────────────

app = FastAPI(title="NEXUS Trading API", version="0.3.0", lifespan=lifespan)
_ensure_app_state(app.state)

app.add_middleware(RateLimitMiddleware, default_limit=60, window_seconds=60)
app.add_middleware(RequestSizeLimitMiddleware, max_body_bytes=65536)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(RequestAuditMiddleware)

_ALLOWED_ORIGINS = [o.strip() for o in os.getenv("NEXUS_CORS_ORIGINS", "*").split(",") if o.strip()]
if _is_production() and (not _ALLOWED_ORIGINS or "*" in _ALLOWED_ORIGINS):
    raise RuntimeError("NEXUS_CORS_ORIGINS must be an explicit allowlist in production")
app.add_middleware(CORSMiddleware, allow_origins=_ALLOWED_ORIGINS, allow_credentials=True,
                   allow_methods=["GET", "POST"], allow_headers=["Content-Type", "X-API-Key"])


# ─── Response Models ───────────────────────────────────────────────────────────

class RegimeResponse(BaseModel):
    symbol: str; exchange: str; timeframe: str; regime: str; confidence: float
    signals: dict; primary_signal: str; supporting_signals: list[str]
    conflicting_signals: list[str]; strategy_filter: list[str]; risk_multiplier: float
    should_pause_execution: bool; pause_reason: Optional[str] = None
    is_tradeable: bool; regime_duration: int; data_source: str
    flash_crash_detected: bool = False
    kalman_signals: Optional[dict] = None

class StrategySelectionResp(BaseModel):
    strategy_id: str; strategy_name: str; description: str; score: float
    regime_score: float; confidence_score: float; reason: str; warnings: list[str]
    backtest: dict; tags: list[str]; risk: dict

class StrategyRecommendResponse(BaseModel):
    symbol: str; exchange: str; regime: str; confidence: float
    strategy_count: int; selections: list[StrategySelectionResp]


# ─── Helpers ──────────────────────────────────────────────────────────────────

def _mock_ohlcv(symbol: str, limit: int = 250) -> pd.DataFrame:
    seed = int(hashlib.md5(symbol.encode()).hexdigest()[:8], 16) % 2**31
    rng = np.random.default_rng(seed)
    trend = rng.choice([0.004, 0.002, 0.0, -0.002, -0.004])
    vol = rng.choice([0.008, 0.012, 0.018, 0.035])
    prices = 50_000 * np.cumprod(1 + rng.normal(trend, vol, limit))
    atr = prices * vol
    return pd.DataFrame({
        "open": prices * (1 - abs(rng.normal(0, vol * 0.3, limit))),
        "high": prices + abs(rng.normal(0, atr * 0.5, limit)),
        "low": prices - abs(rng.normal(0, atr * 0.5, limit)),
        "close": prices, "volume": rng.exponential(1_000_000, limit),
    })


async def _fetch_ohlcv(symbol: str, exchange: str, timeframe: str, limit: int = 250) -> tuple[pd.DataFrame, str]:
    try:
        from packages.regime_engine.src.loaders.ccxt_loader import fetch_ohlcv
        loop = asyncio.get_event_loop()
        df = await loop.run_in_executor(None, lambda: fetch_ohlcv(symbol, exchange=exchange, timeframe=timeframe, limit=limit))
        return df, "live"
    except ImportError as e:
        if _is_production():
            raise RuntimeError(f"Live market data loader unavailable: {e}") from e
    except Exception as e:
        if _is_production():
            raise RuntimeError(f"Live market data fetch failed for {exchange}:{symbol}: {e}") from e
        logger.warning(f"[{exchange}] CCXT failed ({e}) — using deterministic mock data in dev/test")
    return _mock_ohlcv(symbol, limit), "mock"


def _detect_flash_crash(df: pd.DataFrame, threshold: float = 0.05) -> bool:
    for i in range(-3, 0):
        try:
            row = df.iloc[i]
            if abs(row["high"] - row["low"]) / max(row["low"], 0.01) > threshold:
                return True
        except Exception:
            pass
    return False


def _get_detector_and_lock(state, symbol: str, exchange: str, market_profile: str = "crypto") -> tuple[RegimeDetector, asyncio.Lock]:
    _ensure_app_state(state)
    key = f"{exchange}:{symbol}:{market_profile}"
    if key not in state.detectors:
        sens = max(0.1, min(5.0, float(os.getenv("REGIME_SENSITIVITY", "1.0"))))
        # T3.2: Wire MarketProfile into detector
        try:
            from packages.regime_engine.src.detector import MarketProfile as MP
            profile = MP(market_profile)
        except (ValueError, ImportError):
            try:
                from detector import MarketProfile as MP  # type: ignore
                profile = MP(market_profile)
            except Exception:
                profile = None
        if profile is not None:
            state.detectors[key] = RegimeDetector(sensitivity=sens, market_profile=profile)
        else:
            state.detectors[key] = RegimeDetector(sensitivity=sens)
        state.detector_locks[key] = asyncio.Lock()
    return state.detectors[key], state.detector_locks[key]


def _to_response(result: RegimeResult, symbol: str, exchange: str, timeframe: str,
                 source: str, detector: RegimeDetector, flash_crash: bool = False,
                 kalman_sigs: Optional[dict] = None) -> RegimeResponse:
    return RegimeResponse(
        symbol=symbol, exchange=exchange, timeframe=timeframe,
        regime=result.regime.value, confidence=round(result.confidence, 4),
        signals={k: round(v, 4) for k, v in {
            "adx": result.signals.adx, "di_plus": result.signals.di_plus,
            "di_minus": result.signals.di_minus, "ema_slope": result.signals.ema_slope,
            "price_vs_ema200": result.signals.price_vs_ema200, "atr_ratio": result.signals.atr_ratio,
            "bb_width": result.signals.bb_width, "bb_width_ratio": result.signals.bb_width_ratio,
            "rsi": result.signals.rsi, "macd_hist": result.signals.macd_hist,
            "volume_ratio": result.signals.volume_ratio,
        }.items()},
        primary_signal=result.primary_signal,
        supporting_signals=result.supporting_signals,
        conflicting_signals=result.conflicting_signals,
        strategy_filter=result.strategy_filter,
        risk_multiplier=round(result.risk_multiplier, 2),
        should_pause_execution=result.should_pause_execution or flash_crash,
        pause_reason=result.pause_reason or ("Flash crash: >5% move" if flash_crash else None),
        is_tradeable=result.is_tradeable and not flash_crash,
        regime_duration=detector.get_regime_duration(),
        data_source=source, flash_crash_detected=flash_crash,
        kalman_signals={k: round(v, 6) for k, v in (kalman_sigs or {}).items()},
    )


def _to_sel_resp(sel: StrategySelection) -> StrategySelectionResp:
    s = sel.strategy
    return StrategySelectionResp(
        strategy_id=s.id, strategy_name=s.name, description=s.description,
        score=round(sel.score, 4), regime_score=round(sel.regime_score, 4),
        confidence_score=round(sel.confidence_score, 4),
        reason=sel.reason, warnings=sel.warnings,
        backtest={"sharpe_ratio": s.backtest.sharpe_ratio, "max_drawdown": s.backtest.max_drawdown,
                  "win_rate": s.backtest.win_rate, "profit_factor": s.backtest.profit_factor,
                  "avg_holding_hours": s.backtest.avg_holding_hours},
        tags=s.tags,
        risk={"volatility_class": s.risk.volatility_class, "time_in_market": s.risk.time_in_market,
              "stop_loss_type": s.risk.stop_loss_type,
              "default_stop_loss_pct": s.risk.default_stop_loss_pct,
              "max_position_pct": s.risk.max_position_pct},
    )


# ─── Health Routes (no auth — probes need to work even when auth is degraded) ──

@app.get("/health/live")
async def health_live(): return {"status": "alive"}

@app.get("/health/ready")
async def health_ready(request: Request):
    if count_strategies() == 0:
        return JSONResponse({"status": "not_ready", "reason": "strategies not loaded"}, 503)
    return {"status": "ready", "strategies": count_strategies()}

@app.get("/health/detailed")
async def health_detailed(request: Request, _: str = Security(verify_api_key)):
    _ensure_app_state(request.app.state)
    return await full_health_check(request.app.state.detectors)

@app.get("/health")
async def health(request: Request, _: str = Security(verify_api_key)):
    _ensure_app_state(request.app.state)
    try:
        import ccxt; ccxt_ok = True
    except ImportError:
        ccxt_ok = False
    return {"status": "ok", "version": "0.3.0",
            "detectors_active": len(request.app.state.detectors),
            "strategies_loaded": count_strategies(), "ccxt_available": ccxt_ok}

@app.get("/metrics")
async def metrics():
    """Prometheus text exposition format."""
    return PlainTextResponse(get_metrics().render_prometheus(),
                             media_type="text/plain; version=0.0.4")


# ─── Regime Routes ─────────────────────────────────────────────────────────────

@app.get("/regime/by-symbol/{symbol:path}", response_model=RegimeResponse)
async def get_regime(
    request: Request, symbol: str,
    exchange: str = Query(default="binance"),
    timeframe: str = Query(default="1h"),
    limit: int = Query(default=250, ge=50, le=500),
    include_kalman: bool = Query(default=True),
    market_profile: str = Query(default="crypto", description="Market calibration: crypto|vn_equity|us_equity|hk_equity"),
    _: str = Security(verify_api_key),
) -> RegimeResponse:
    start = time.monotonic()
    m = get_metrics()
    try:
        df, source = await _fetch_ohlcv(symbol, exchange, timeframe, limit)
        flash_crash = _detect_flash_crash(df)
        kalman_sigs = compute_kalman_signals(df["close"], timeframe=timeframe) if include_kalman else None
        signals = compute_signals(df, symbol=symbol, timeframe=timeframe)
        detector, lock = _get_detector_and_lock(request.app.state, symbol, exchange, market_profile)
        async with lock:
            result = detector.classify(signals)
        m.regime_requests.inc(exchange=exchange, timeframe=timeframe, status="ok")
        m.regime_distribution.inc(regime=result.regime.value, exchange=exchange)
        m.regime_data_source.inc(source=source)
        m.regime_latency.observe(time.monotonic() - start, exchange=exchange)
        m.active_detectors.set(len(request.app.state.detectors))
        return _to_response(result, symbol, exchange, timeframe, source, detector, flash_crash, kalman_sigs)
    except Exception as e:
        m.regime_requests.inc(exchange=exchange, timeframe=timeframe, status="error")
        logger.exception(f"Regime error for {symbol}")
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/regime/{symbol:path}/stream")
async def stream_regime(
    request: Request, symbol: str,
    exchange: str = Query(default="binance"),
    timeframe: str = Query(default="1h"),
    interval_seconds: int = Query(default=60, ge=10, le=300),
    _: str = Security(verify_api_key),
) -> StreamingResponse:
    async def generate():
        import json
        while True:
            try:
                df, source = await _fetch_ohlcv(symbol, exchange, timeframe, 250)
                flash_crash = _detect_flash_crash(df)
                kalman_sigs = compute_kalman_signals(df["close"], timeframe=timeframe)
                signals = compute_signals(df, symbol=symbol)
                detector, lock = _get_detector_and_lock(request.app.state, symbol, exchange)
                async with lock:
                    result = detector.classify(signals)
                resp = _to_response(result, symbol, exchange, timeframe, source, detector, flash_crash, kalman_sigs)
                yield f"data: {json.dumps(resp.model_dump())}\n\n"
            except Exception as e:
                yield f"data: {{\"error\": \"{str(e)}\"}}\n\n"
            await asyncio.sleep(interval_seconds)
    return StreamingResponse(generate(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/regime/{symbol:path}/posterior")
async def regime_posterior(
    request: Request, symbol: str,
    exchange: str = Query(default="binance"),
    _: str = Security(verify_api_key),
) -> dict:
    """Bayesian multi-timeframe posterior using Markov transition priors."""
    tf_map = {"1h": "1h", "4h": "4h", "1d": "1d"}
    signals_by_tf: dict[str, str] = {}
    confidence_by_tf: dict[str, float] = {}
    kalman_by_tf: dict[str, dict] = {}
    for label, tf in tf_map.items():
        try:
            df, _ = await _fetch_ohlcv(symbol, exchange, tf, 250)
            sigs = compute_signals(df, symbol=symbol)
            detector, lock = _get_detector_and_lock(request.app.state, f"{symbol}:{tf}", exchange)
            async with lock:
                result = detector.classify(sigs)
            signals_by_tf[label] = result.regime.value
            confidence_by_tf[label] = result.confidence
            kalman_by_tf[label] = compute_kalman_signals(df["close"], timeframe=tf)
        except Exception as e:
            logger.warning(f"TF {tf} failed: {e}")
    matrix = get_transition_matrix(symbol)
    det_1h, _lock = _get_detector_and_lock(request.app.state, symbol, exchange)
    prev_regime = det_1h._regime_history[-1].regime.value if det_1h._regime_history else None
    posterior = matrix.compute_posterior(signals_by_tf, confidence_by_tf,
                                         previous_regime=prev_regime,
                                         regime_duration=det_1h.get_regime_duration())
    next_regimes = matrix.get_most_likely_next_regime(posterior.most_probable_regime)
    return {
        "symbol": symbol, "exchange": exchange, "method": "bayesian_markov_transition",
        "posterior": {
            "most_probable_regime": posterior.most_probable_regime,
            "max_probability": round(posterior.max_probability, 4),
            "confidence": round(posterior.confidence, 4),
            "all_probabilities": {k: round(v, 4) for k, v in posterior.probabilities.items()},
            "transition_probability": round(posterior.transition_probability, 4),
            "evidence_chain": posterior.evidence_summary,
        },
        "timeframe_signals": {
            tf: {"regime": signals_by_tf.get(tf), "confidence": confidence_by_tf.get(tf)}
            for tf in ["1h", "4h", "1d"] if tf in signals_by_tf
        },
        "kalman_signals": {tf: {k: round(v, 6) for k, v in sigs.items()}
                          for tf, sigs in kalman_by_tf.items()},
        "likely_next_regimes": [{"regime": r, "probability": round(p, 4)} for r, p in next_regimes],
    }


@app.get("/regime/{symbol:path}/multi-timeframe")
async def multi_timeframe(
    request: Request, symbol: str,
    exchange: str = Query(default="binance"),
    use_bayesian: bool = Query(default=True, description="Use Bayesian posterior (recommended) vs simple vote"),
    _: str = Security(verify_api_key),
) -> dict:
    """
    T2.2: Multi-timeframe regime analysis with Bayesian posterior.

    Default: use_bayesian=True → compute_posterior() from RegimeTransitionMatrix
    Legacy: use_bayesian=False → simple weighted vote (preserved for compat)

    Bayesian method (Hamilton 1989, Ang & Timmermann 2012):
      - Uses Markov transition priors from empirical crypto data
      - Incorporates regime duration model (geometric distribution)
      - Returns full probability distribution over all regimes
      - Learns from observed transitions over time
    """
    tf_labels = {"primary": "1h", "confirmation": "4h", "context": "1d"}
    results: dict = {}
    signals_by_tf: dict[str, str] = {}
    confidence_by_tf: dict[str, float] = {}
    regimes: list[str] = []

    for label, tf in tf_labels.items():
        try:
            df, source = await _fetch_ohlcv(symbol, exchange, tf, 250)
            signals = compute_signals(df, symbol=symbol)
            detector, lock = _get_detector_and_lock(request.app.state, f"{symbol}:{tf}", exchange)
            async with lock:
                result = detector.classify(signals)
            signals_by_tf[label] = result.regime.value
            confidence_by_tf[label] = result.confidence
            results[label] = {
                "timeframe": tf,
                "regime": result.regime.value,
                "confidence": round(result.confidence, 3),
                "data_source": source,
            }
            regimes.append(result.regime.value)
        except Exception as e:
            results[label] = {"timeframe": tf, "error": str(e)}

    if use_bayesian and len(signals_by_tf) >= 2:
        # T2.2: Bayesian posterior via RegimeTransitionMatrix
        matrix = get_transition_matrix(symbol)
        det_1h, _lock = _get_detector_and_lock(request.app.state, symbol, exchange)
        prev_regime = det_1h._regime_history[-1].regime.value if det_1h._regime_history else None
        duration = det_1h.get_regime_duration()

        posterior = matrix.compute_posterior(
            current_signals=signals_by_tf,
            current_confidences=confidence_by_tf,
            previous_regime=prev_regime,
            regime_duration=duration,
        )

        # Record transition for matrix learning
        if prev_regime and posterior.most_probable_regime != prev_regime:
            matrix.record_transition(prev_regime, posterior.most_probable_regime)

        dominant = posterior.most_probable_regime
        alignment = posterior.confidence
        next_regimes = matrix.get_most_likely_next_regime(dominant)

        rec = "aligned" if alignment >= 0.67 else "partial" if alignment >= 0.45 else "conflicted"
        note = (
            f"Bayesian posterior: {dominant} (P={posterior.max_probability:.1%}). "
            f"Evidence: {'; '.join(posterior.evidence_summary[:2])}"
        )

        return {
            "symbol": symbol, "exchange": exchange,
            "method": "bayesian_markov_transition",
            "timeframes": results,
            "dominant_regime": dominant,
            "alignment_score": round(alignment, 3),
            "recommendation": rec, "note": note,
            "bayesian": {
                "most_probable": dominant,
                "max_probability": round(posterior.max_probability, 4),
                "confidence": round(posterior.confidence, 4),
                "all_probabilities": {k: round(v, 4) for k, v in posterior.probabilities.items()},
                "transition_probability": round(posterior.transition_probability, 4),
                "top_3_regimes": [{"regime": r, "probability": round(p, 4)} for r, p in posterior.top_n(3)],
                "likely_next_regimes": [{"regime": r, "probability": round(p, 4)} for r, p in next_regimes],
                "evidence_chain": posterior.evidence_summary,
            },
            "previous_regime": prev_regime,
            "regime_duration_hours": duration,
        }

    # Legacy: simple weighted vote (fallback when use_bayesian=False or insufficient data)
    dominant = max(set(regimes), key=regimes.count) if regimes else "unknown"
    alignment = regimes.count(dominant) / len(regimes) if regimes else 0.0
    rec = "aligned" if alignment >= 0.67 else "partial" if alignment >= 0.5 else "conflicted"
    note_map = {
        "aligned": f"All TFs agree: {dominant} — high conviction",
        "partial": f"Partial: {dominant} — reduce size",
        "conflicted": "TFs conflict — wait",
    }
    return {
        "symbol": symbol, "exchange": exchange,
        "method": "simple_weighted_vote",
        "timeframes": results,
        "dominant_regime": dominant,
        "alignment_score": round(alignment, 2),
        "recommendation": rec, "note": note_map[rec],
        "upgrade": "Set use_bayesian=true for Bayesian Markov analysis (recommended)",
    }


@app.get("/regime/history/{symbol:path}")
async def regime_history(
    request: Request, symbol: str,
    exchange: str = Query(default="binance"),
    last_n: int = Query(default=20, ge=1, le=100),
    _: str = Security(verify_api_key),
) -> dict:
    detector, _lock = _get_detector_and_lock(request.app.state, symbol, exchange)
    history = detector._regime_history[-last_n:]
    return {"symbol": symbol, "exchange": exchange, "count": len(history),
            "history": [{"regime": r.regime.value, "confidence": round(r.confidence, 3),
                         "risk_multiplier": round(r.risk_multiplier, 2), "is_tradeable": r.is_tradeable}
                        for r in history],
            "current_duration": detector.get_regime_duration(),
            "recent_change": detector.detect_regime_change()}


# ─── Strategy Routes ────────────────────────────────────────────────────────────

@app.get("/strategy/recommend", response_model=StrategyRecommendResponse)
async def recommend_strategy(
    request: Request,
    symbol: str = Query(...), exchange: str = Query(default="binance"),
    top_n: int = Query(default=3, ge=1, le=10), tags: str = Query(default=""),
    timeframe: str = Query(default="1h"),
    market_profile: str = Query(default="crypto"),
    _: str = Security(verify_api_key),
) -> StrategyRecommendResponse:
    try:
        df, _ = await _fetch_ohlcv(symbol, exchange, timeframe, 250)
        signals = compute_signals(df, symbol=symbol, timeframe=timeframe)
        detector, lock = _get_detector_and_lock(request.app.state, symbol, exchange, market_profile)
        async with lock:
            result = detector.classify(signals)
        tag_filter = [t.strip() for t in tags.split(",") if t.strip()] or None
        selections = select_strategies(result.regime.value, result.confidence,
                                       result.strategy_filter, max_results=top_n, tag_filter=tag_filter)
        m = get_metrics()
        m.strategy_recommendations.inc(exchange=exchange)
        if selections:
            m.strategy_selected.inc(strategy_id=selections[0].strategy.id, regime=result.regime.value)
        return StrategyRecommendResponse(
            symbol=symbol, exchange=exchange, regime=result.regime.value,
            confidence=round(result.confidence, 3), strategy_count=count_strategies(),
            selections=[_to_sel_resp(s) for s in selections],
        )
    except Exception as e:
        logger.exception(f"Strategy error")
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/strategy/list")
async def list_strategies(_: str = Security(verify_api_key)):
    return {"count": len(STRATEGIES), "strategies": [
        {"id": s.id, "name": s.name, "category": s.category, "tags": s.tags,
         "sharpe": s.backtest.sharpe_ratio, "max_drawdown": s.backtest.max_drawdown,
         "best_regimes": [r for r, sc in s.regime_suitability.items() if sc >= 0.7],
         "data_source": "simulated — see /backtest/{id} for walk-forward stats"}
        for s in STRATEGIES
    ]}


# ─── Backtest Route ─────────────────────────────────────────────────────────────

@app.get("/backtest/{strategy_id}")
async def run_backtest(
    strategy_id: str,
    n_paths: int = Query(default=300, ge=50, le=1000),
    _: str = Security(verify_api_key),
) -> dict:
    """Walk-forward Monte Carlo backtest. Honest in-sample vs out-of-sample stats."""
    engine = get_backtest_engine()
    result = engine.run(strategy_id=strategy_id, n_paths=n_paths)
    return {
        "strategy_id": result.strategy_id, "n_paths": result.n_paths,
        "in_sample": {"sharpe": result.in_sample_sharpe, "sharpe_95ci": result.in_sample_sharpe_ci,
                      "max_drawdown_pct": result.in_sample_max_drawdown},
        "out_of_sample": {"sharpe": result.out_of_sample_sharpe, "sharpe_95ci": result.out_of_sample_sharpe_ci,
                          "max_drawdown_pct": result.out_of_sample_max_drawdown},
        "win_rate": result.win_rate, "profit_factor": result.profit_factor,
        "overfitting_ratio": result.overfitting_ratio, "is_overfit": result.is_overfit,
        "recommended_live_sharpe": result.recommended_sharpe,
        "n_trades_per_path": result.n_trades_per_path,
        "data_source": result.data_source, "note": result.simulation_note,
        "warning": ("⚠ OVERFITTING DETECTED. Paper trade first." if result.is_overfit else None),
    }


# ─── Portfolio/P&L Routes ──────────────────────────────────────────────────────

@app.get("/positions")
async def get_positions_route(
    request: Request,
    exchange: Optional[str] = Query(default=None),
    tenant_id: Optional[str] = Query(default=None),
    api_key: str = Security(verify_api_key),
) -> dict:
    if not request.app.state.db:
        raise HTTPException(status_code=503, detail="Database not available")
    resolved_tenant = _resolve_tenant(api_key, tenant_id)
    positions = get_positions(request.app.state.db, resolved_tenant, exchange)
    return {"tenant_id": resolved_tenant, "count": len(positions), "positions": positions}


@app.get("/pnl")
async def get_pnl(
    request: Request,
    tenant_id: Optional[str] = Query(default=None),
    since_hours: int = Query(default=24),
    api_key: str = Security(verify_api_key),
) -> dict:
    if not request.app.state.db:
        raise HTTPException(status_code=503, detail="Database not available")
    resolved_tenant = _resolve_tenant(api_key, tenant_id)
    since_ms = int((time.time() - since_hours * 3600) * 1000)
    summary = get_realized_pnl_summary(request.app.state.db, resolved_tenant, since_ms)
    return {"tenant_id": resolved_tenant, "period_hours": since_hours, **summary}


# ─── Webhook Route ─────────────────────────────────────────────────────────────

@app.post("/webhook/{exchange}")
async def exchange_webhook(
    request: Request, exchange: str,
) -> dict:
    """HMAC-verified exchange fill webhooks."""
    payload = await request.body()
    signature = (request.headers.get("X-MBX-Signature") or
                 request.headers.get("X-API-Sign") or
                 request.headers.get("x-signature", ""))
    secret = os.getenv(f"NEXUS_{exchange.upper()}_WEBHOOK_SECRET", "")
    if _is_production() and not secret:
        raise HTTPException(status_code=500, detail="Webhook secret is required in production")
    if secret:
        try:
            verify_webhook_or_raise(exchange, payload, signature, secret)
        except WebhookSignatureError as e:
            raise HTTPException(status_code=401, detail=str(e))
    try:
        import json
        event = json.loads(payload)
        if event.get("event") in ("ORDER_TRADE_UPDATE", "trade", "fill"):
            order_id = str(event.get("orderId") or event.get("order_id", ""))
            if order_id and request.app.state.db:
                register_order_for_tracking(
                    request.app.state.db, order_id, "default", exchange,
                    str(event.get("symbol", "")), float(event.get("qty") or 0),
                )
                return {"received": True, "order_id": order_id}
    except Exception:
        pass
    return {"received": True}


# ─── Intelligence Routes (Phase 1 — TradingAgents integration) ───────────────

@app.post("/intelligence/analyze")
async def intelligence_analyze(
    request: Request,
    symbol: str = Query(..., description="Symbol e.g. BTC/USDT, AAPL"),
    exchange: str = Query(default="binance"),
    trade_date: Optional[str] = Query(default=None, description="ISO date YYYY-MM-DD"),
    order_usd: float = Query(default=1000.0, description="Intended order size for iMAD debate routing"),
    autonomy: str = Query(default="confirm", description="NEXUS autonomy level"),
    timeframe: str = Query(default="1h"),
    _: str = Security(verify_api_key),
) -> dict:
    """
    T1.1/T1.2: Intelligence layer — regime + TradingAgents debate → typed decision.
    Falls back to regime-only if INTELLIGENCE_ENABLED=false (default).
    """
    from datetime import date as dt_date
    if trade_date is None:
        trade_date = dt_date.today().isoformat()

    try:
        df, source = await _fetch_ohlcv(symbol, exchange, timeframe, 250)
        sigs = compute_signals(df, symbol=symbol)
        detector, lock = _get_detector_and_lock(request.app.state, symbol, exchange)
        async with lock:
            regime_result = detector.classify(sigs)
        kalman_sigs = compute_kalman_signals(df["close"], timeframe=timeframe)
        flash_crash = _detect_flash_crash(df)
        regime_dict = _to_response(
            regime_result, symbol, exchange, timeframe, source, detector, flash_crash, kalman_sigs
        ).model_dump()
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Regime fetch failed: {e}")

    try:
        from packages.intelligence.src.bridge import get_intelligence_bridge, is_intelligence_enabled
        if is_intelligence_enabled():
            bridge = get_intelligence_bridge()
            if bridge:
                intel = await bridge.analyze(
                    symbol=symbol, trade_date=trade_date, regime=regime_dict,
                    order_usd=order_usd, autonomy=autonomy,
                )
                return {
                    "symbol": symbol, "exchange": exchange, "trade_date": trade_date,
                    "regime": regime_dict,
                    "intelligence": {
                        "enabled": True,
                        "action": intel.action, "rating": intel.rating,
                        "confidence": intel.confidence, "reasoning": intel.reasoning,
                        "entry_price": intel.entry_price, "stop_loss": intel.stop_loss,
                        "position_sizing": intel.position_sizing,
                        "debate_tier": intel.debate_tier.value,
                        "debate_cost_usd": intel.debate_cost_usd,
                        "duration_ms": intel.duration_ms,
                        "is_actionable": intel.is_actionable, "error": intel.error,
                    },
                    "trade_intent": intel.to_trade_intent(exchange, quantity=1.0) if intel.is_actionable else None,
                }
    except ImportError:
        pass
    except Exception as e:
        logger.warning(f"[Intelligence] analyze failed (non-fatal): {e}")

    regime_action_map = {
        "trending_up": "Buy", "trending_down": "Sell",
        "ranging": "Hold", "high_volatility": "Hold",
        "low_volatility": "Hold", "transitioning": "Hold", "unknown": "Hold",
    }
    return {
        "symbol": symbol, "exchange": exchange, "trade_date": trade_date,
        "regime": regime_dict,
        "intelligence": {
            "enabled": False,
            "action": regime_action_map.get(regime_result.regime.value, "Hold"),
            "rating": "Hold",
            "confidence": regime_result.confidence,
            "reasoning": f"Regime-only mode (intelligence disabled): {regime_result.primary_signal}",
            "entry_price": None, "stop_loss": None, "position_sizing": None,
            "debate_tier": "fast", "debate_cost_usd": 0.0, "duration_ms": 0,
            "is_actionable": regime_result.is_tradeable,
            "note": "Set INTELLIGENCE_ENABLED=true + tradingagents installed to activate debate layer",
        },
        "trade_intent": None,
    }


# Register legacy encoded-slash regime route after all specific /regime routes.
# This preserves /regime/BTC%2FUSDT while preventing it from shadowing
# /regime/{symbol}/stream, /posterior, /multi-timeframe, and /history.
app.add_api_route("/regime/{symbol:path}", get_regime, methods=["GET"], response_model=RegimeResponse)


if __name__ == "__main__":
    uvicorn.run("apps.api.main:app", host="0.0.0.0",
                port=int(os.getenv("API_PORT", "8000")),
                reload=os.getenv("NODE_ENV") == "development")
