import { useState, useEffect, useCallback } from "react";
import { getRegime, getStrategies, streamRegime, getStrategyList } from "../lib/api";
import type { RegimeResponse, StrategyRecommendResponse, StrategyListResponse } from "../lib/api";

export function useRegime(symbol: string, exchange = "binance", timeframe = "1h") {
  const [regime, setRegime] = useState<RegimeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getRegime(symbol, exchange, timeframe);
      setRegime(data);
      setLastUpdate(new Date());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch regime");
    } finally {
      setLoading(false);
    }
  }, [symbol, exchange, timeframe]);

  // Initial fetch
  useEffect(() => { refresh(); }, [refresh]);

  // SSE stream for live updates
  useEffect(() => {
    const stopStream = streamRegime(
      symbol, exchange,
      (data) => {
        setRegime(data);
        setLastUpdate(new Date());
      },
      (err) => console.warn("SSE error:", err.message)
    );
    return stopStream;
  }, [symbol, exchange]);

  return { regime, loading, error, refresh, lastUpdate };
}

export function useStrategies(symbol: string, exchange = "binance", topN = 3) {
  const [data, setData] = useState<StrategyRecommendResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getStrategies(symbol, exchange, topN)
      .then((d) => { if (!cancelled) { setData(d); setLoading(false); } })
      .catch((e) => { if (!cancelled) { setError(e.message); setLoading(false); } });
    return () => { cancelled = true; };
  }, [symbol, exchange, topN]);

  return { data, loading, error };
}

export function useStrategyList() {
  const [data, setData] = useState<StrategyListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getStrategyList()
      .then((d) => { if (!cancelled) { setData(d); setLoading(false); } })
      .catch((e) => { if (!cancelled) { setError(e.message); setLoading(false); } });
    return () => { cancelled = true; };
  }, []);

  return { data, loading, error };
}
