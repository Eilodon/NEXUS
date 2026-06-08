"""
Integration tests for the NEXUS FastAPI server.
Uses httpx AsyncClient to test without starting a real server.
"""

import pytest
import pytest_asyncio
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))))

from httpx import AsyncClient, ASGITransport
from apps.api.main import app


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest_asyncio.fixture
async def client():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac


@pytest.mark.anyio
async def test_health(client):
    res = await client.get("/health")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ok"
    assert data["strategies_loaded"] >= 20
    assert "detectors_active" in data


@pytest.mark.anyio
async def test_get_regime_btc(client):
    res = await client.get("/regime/BTC%2FUSDT?exchange=binance&timeframe=1h")
    assert res.status_code == 200
    data = res.json()
    assert data["symbol"] == "BTC/USDT"
    assert data["regime"] in (
        "trending_up", "trending_down", "ranging",
        "high_volatility", "low_volatility", "transitioning", "unknown"
    )
    assert 0.0 <= data["confidence"] <= 1.0
    assert "signals" in data
    assert "adx" in data["signals"]
    assert "rsi" in data["signals"]
    assert isinstance(data["strategy_filter"], list)
    assert data["data_source"] in ("live", "mock")


@pytest.mark.anyio
async def test_regime_returns_is_tradeable(client):
    res = await client.get("/regime/ETH%2FUSDT")
    assert res.status_code == 200
    data = res.json()
    # is_tradeable should be consistent with confidence and pause flag
    if data["should_pause_execution"]:
        assert not data["is_tradeable"]
    if data["confidence"] < 0.45:
        assert not data["is_tradeable"]


@pytest.mark.anyio
async def test_strategy_recommend(client):
    res = await client.get("/strategy/recommend?symbol=BTC%2FUSDT&exchange=binance&top_n=3")
    assert res.status_code == 200
    data = res.json()
    assert data["symbol"] == "BTC/USDT"
    assert data["strategy_count"] >= 20
    assert len(data["selections"]) <= 3
    assert len(data["selections"]) >= 1

    sel = data["selections"][0]
    assert "strategy_id" in sel
    assert "strategy_name" in sel
    assert 0.0 <= sel["score"]
    assert 0.0 <= sel["regime_score"] <= 1.0
    assert "sharpe_ratio" in sel["backtest"]
    assert "max_drawdown" in sel["backtest"]


@pytest.mark.anyio
async def test_strategy_list(client):
    res = await client.get("/strategy/list")
    assert res.status_code == 200
    data = res.json()
    assert data["count"] >= 20
    assert len(data["strategies"]) == data["count"]
    strat = data["strategies"][0]
    assert "id" in strat
    assert "name" in strat
    assert "category" in strat
    assert "sharpe" in strat
    assert "best_regimes" in strat


@pytest.mark.anyio
async def test_multi_timeframe(client):
    res = await client.get("/regime/BTC%2FUSDT/multi-timeframe?exchange=binance")
    assert res.status_code == 200
    data = res.json()
    assert "timeframes" in data
    assert "primary" in data["timeframes"]
    assert "dominant_regime" in data
    assert 0.0 <= data["alignment_score"] <= 1.0
    assert data["recommendation"] in ("aligned", "partial", "conflicted")


@pytest.mark.anyio
async def test_regime_history(client):
    # First fetch to populate history
    await client.get("/regime/SOL%2FUSDT")
    res = await client.get("/regime/history/SOL%2FUSDT?last_n=5")
    assert res.status_code == 200
    data = res.json()
    assert "history" in data
    assert "current_duration" in data
    assert "recent_change" in data


@pytest.mark.anyio
async def test_tag_filter(client):
    res = await client.get("/strategy/recommend?symbol=BTC%2FUSDT&tags=carry,yield")
    assert res.status_code == 200
    data = res.json()
    # All results should have carry or yield tags
    for sel in data["selections"]:
        assert any(t in sel["tags"] for t in ["carry", "yield"]), \
            f"Strategy {sel['strategy_id']} missing carry/yield tags"


@pytest.mark.anyio
async def test_invalid_limit_rejected(client):
    res = await client.get("/regime/BTC%2FUSDT?limit=10")  # Below minimum of 50
    assert res.status_code == 422  # Validation error
