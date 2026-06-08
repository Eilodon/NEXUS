"""
CCXT Data Loader — Fetches real OHLCV data from 100+ exchanges.
Used by the regime detection API to get live market data.

Supports caching to avoid hammering exchange APIs on every request.
Falls back to yfinance for traditional assets (SPY, AAPL, etc).
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from typing import Optional

import pandas as pd

logger = logging.getLogger("nexus.loaders.ccxt")

# In-memory cache: symbol → (dataframe, timestamp)
_cache: dict[str, tuple[pd.DataFrame, float]] = {}
CACHE_TTL_SECONDS = 60  # Don't re-fetch within 60s


@dataclass
class LoaderConfig:
    exchange_id: str = "binance"
    sandbox: bool = False
    api_key: Optional[str] = None
    secret: Optional[str] = None
    timeout: int = 10_000  # ms
    rate_limit: bool = True


def _get_ccxt_exchange(config: LoaderConfig):
    """Lazy import ccxt and create exchange instance."""
    try:
        import ccxt
    except ImportError:
        raise ImportError("Install ccxt: pip install ccxt")

    exchange_class = getattr(ccxt, config.exchange_id, None)
    if not exchange_class:
        raise ValueError(f"Unknown exchange: {config.exchange_id}. Available: {ccxt.exchanges}")

    params: dict = {
        "timeout": config.timeout,
        "enableRateLimit": config.rate_limit,
    }
    if config.api_key:
        params["apiKey"] = config.api_key
    if config.secret:
        params["secret"] = config.secret

    ex = exchange_class(params)
    if config.sandbox and ex.has.get("sandbox"):
        ex.set_sandbox_mode(True)

    return ex


def fetch_ohlcv_ccxt(
    symbol: str,
    timeframe: str = "1h",
    limit: int = 250,
    config: Optional[LoaderConfig] = None,
    use_cache: bool = True,
) -> pd.DataFrame:
    """
    Fetch OHLCV data from a CCXT-supported exchange.

    Args:
        symbol: Trading pair e.g. "BTC/USDT"
        timeframe: Candle size e.g. "1h", "4h", "1d"
        limit: Number of candles to fetch
        config: Exchange configuration
        use_cache: Whether to use in-memory cache

    Returns:
        DataFrame with columns [open, high, low, close, volume]
    """
    if config is None:
        config = LoaderConfig()

    cache_key = f"{config.exchange_id}:{symbol}:{timeframe}:{limit}"

    # Cache hit
    if use_cache and cache_key in _cache:
        df, ts = _cache[cache_key]
        if time.time() - ts < CACHE_TTL_SECONDS:
            logger.debug(f"Cache hit for {cache_key}")
            return df

    exchange = _get_ccxt_exchange(config)

    if not exchange.has.get("fetchOHLCV"):
        raise ValueError(f"{config.exchange_id} does not support OHLCV")

    try:
        raw = exchange.fetch_ohlcv(symbol, timeframe, limit=limit)
    except Exception as e:
        logger.error(f"CCXT fetch failed for {symbol} on {config.exchange_id}: {e}")
        raise

    if not raw:
        raise ValueError(f"No data returned for {symbol} on {config.exchange_id}")

    df = pd.DataFrame(raw, columns=["timestamp", "open", "high", "low", "close", "volume"])
    df["timestamp"] = pd.to_datetime(df["timestamp"], unit="ms")
    df = df.set_index("timestamp")

    # Cache
    if use_cache:
        _cache[cache_key] = (df, time.time())

    logger.info(f"Fetched {len(df)} candles for {symbol} from {config.exchange_id}")
    return df


def fetch_ohlcv_yfinance(
    symbol: str,
    timeframe: str = "1h",
    limit: int = 250,
) -> pd.DataFrame:
    """
    Fallback data loader using yfinance.
    Useful for traditional assets (SPY, AAPL, BTC-USD, etc).
    """
    try:
        import yfinance as yf
    except ImportError:
        raise ImportError("Install yfinance: pip install yfinance")

    tf_map = {
        "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m",
        "1h": "1h", "4h": "1h",  # yfinance doesn't have 4h
        "1d": "1d", "1w": "1wk",
    }
    period_map = {
        "1m": "7d", "5m": "60d", "15m": "60d", "30m": "60d",
        "1h": "730d", "4h": "730d", "1d": "5y", "1w": "10y",
    }

    yf_interval = tf_map.get(timeframe, "1h")
    yf_period = period_map.get(timeframe, "730d")

    # Convert crypto pairs to yfinance format
    yf_symbol = symbol.replace("/", "-")

    ticker = yf.Ticker(yf_symbol)
    df = ticker.history(period=yf_period, interval=yf_interval)

    if df.empty:
        raise ValueError(f"yfinance returned no data for {yf_symbol}")

    df = df.rename(columns={"Open": "open", "High": "high", "Low": "low",
                             "Close": "close", "Volume": "volume"})
    df = df[["open", "high", "low", "close", "volume"]].dropna()

    return df.tail(limit)


def fetch_ohlcv(
    symbol: str,
    exchange: str = "binance",
    timeframe: str = "1h",
    limit: int = 250,
    api_key: Optional[str] = None,
    secret: Optional[str] = None,
) -> pd.DataFrame:
    """
    Unified OHLCV fetch with automatic fallback.

    Priority:
      1. CCXT (exchange-specific)
      2. yfinance (if symbol looks like a traditional asset or CCXT fails)
    """
    config = LoaderConfig(
        exchange_id=exchange,
        api_key=api_key,
        secret=secret,
    )

    try:
        return fetch_ohlcv_ccxt(symbol, timeframe, limit, config)
    except Exception as ccxt_err:
        logger.warning(f"CCXT failed ({ccxt_err}), trying yfinance for {symbol}")
        try:
            return fetch_ohlcv_yfinance(symbol, timeframe, limit)
        except Exception as yf_err:
            logger.error(f"Both loaders failed for {symbol}: ccxt={ccxt_err}, yfinance={yf_err}")
            raise RuntimeError(
                f"Cannot fetch data for {symbol}: "
                f"CCXT: {ccxt_err} | yfinance: {yf_err}"
            ) from ccxt_err


def clear_cache() -> None:
    """Clear the OHLCV cache (useful for testing)."""
    _cache.clear()
