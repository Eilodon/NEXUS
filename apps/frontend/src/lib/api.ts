/**
 * NEXUS Frontend API Client
 * Talks to the FastAPI backend. Production builds should use a same-origin
 * reverse proxy (`VITE_API_URL=/api`) and a read-only/operator API key stored
 * in localStorage by the operator, not hardcoded in source.
 */

const BASE = import.meta.env.VITE_API_URL ?? "http://localhost:8000";

function getApiKey(): string {
  if (typeof window !== "undefined") {
    const saved = window.localStorage.getItem("nexus_api_key");
    if (saved) return saved;
  }
  return import.meta.env.VITE_NEXUS_READ_API_KEY ?? "";
}

function authHeaders(): HeadersInit {
  const key = getApiKey();
  return key ? { "X-API-Key": key } : {};
}

export function saveApiKey(apiKey: string): void {
  if (typeof window !== "undefined") {
    if (apiKey.trim()) window.localStorage.setItem("nexus_api_key", apiKey.trim());
    else window.localStorage.removeItem("nexus_api_key");
  }
}

export function hasApiKey(): boolean {
  return Boolean(getApiKey());
}

export interface RegimeResponse {
  symbol: string; exchange: string; timeframe: string;
  regime: string; confidence: number;
  signals: {
    adx: number; di_plus: number; di_minus: number;
    ema_slope: number; price_vs_ema200: number;
    atr_ratio: number; bb_width: number; bb_width_ratio: number;
    rsi: number; macd_hist: number; volume_ratio: number;
  };
  primary_signal: string; supporting_signals: string[];
  conflicting_signals: string[]; strategy_filter: string[];
  risk_multiplier: number; should_pause_execution: boolean;
  pause_reason?: string; is_tradeable: boolean;
}

export interface StrategySelection {
  strategy_id: string; strategy_name: string; description: string;
  score: number; regime_score: number; confidence_score: number;
  reason: string; warnings: string[];
  backtest: { sharpe_ratio: number; max_drawdown: number; win_rate: number; profit_factor: number; avg_holding_hours: number };
  tags: string[];
  risk: { volatility_class: string; stop_loss_type: string; default_stop_loss_pct: number; max_position_pct: number };
}

export interface StrategyRecommendResponse {
  symbol: string; exchange: string; regime: string; confidence: number;
  selections: StrategySelection[];
}

export interface BacktestResponse {
  strategy_id: string;
  in_sample: { sharpe: number; max_drawdown_pct: number };
  out_of_sample: { sharpe: number; max_drawdown_pct: number };
  win_rate: number;
  profit_factor: number;
  overfitting_ratio: number;
  is_overfit: boolean;
  recommended_live_sharpe: number;
  warning?: string | null;
}

export interface StrategyListResponse {
  count: number;
  strategies: {
    id: string;
    name: string;
    category: string;
    tags: string[];
    sharpe: number;
    max_drawdown: number;
    best_regimes: string[];
    data_source: string;
  }[];
}

// ─── API functions ────────────────────────────────────────────────────────────

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { headers: authHeaders() });
  if (!res.ok) {
    const err = await res.text().catch(() => "Unknown error");
    throw new Error(`API ${res.status}: ${err.slice(0, 200)}`);
  }
  return res.json();
}

export async function getRegime(
  symbol: string,
  exchange = "binance",
  timeframe = "1h"
): Promise<RegimeResponse> {
  return get<RegimeResponse>(
    `/regime/by-symbol/${encodeURIComponent(symbol)}?exchange=${exchange}&timeframe=${timeframe}`
  );
}

export async function getStrategies(
  symbol: string,
  exchange = "binance",
  topN = 3,
  tags: string[] = []
): Promise<StrategyRecommendResponse> {
  const tagParam = tags.length > 0 ? `&tags=${tags.join(",")}` : "";
  return get<StrategyRecommendResponse>(
    `/strategy/recommend?symbol=${encodeURIComponent(symbol)}&exchange=${exchange}&top_n=${topN}${tagParam}`
  );
}

export async function getHealth(): Promise<{ status: string; version: string }> {
  return get("/health");
}

export async function runBacktest(strategyId: string, nPaths = 300): Promise<BacktestResponse> {
  return get<BacktestResponse>(`/backtest/${encodeURIComponent(strategyId)}?n_paths=${nPaths}`);
}

export async function getStrategyList(): Promise<StrategyListResponse> {
  return get<StrategyListResponse>("/strategy/list");
}

// ─── Authenticated SSE Stream via fetch() ────────────────────────────────────

export function streamRegime(
  symbol: string,
  exchange: string,
  onData: (regime: RegimeResponse) => void,
  onError?: (err: Error) => void
): () => void {
  const controller = new AbortController();
  const url = `${BASE}/regime/${encodeURIComponent(symbol)}/stream?exchange=${exchange}&interval_seconds=60`;

  void (async () => {
    try {
      const res = await fetch(url, { headers: authHeaders(), signal: controller.signal });
      if (!res.ok || !res.body) throw new Error(`SSE HTTP ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!controller.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";
        for (const event of events) {
          const dataLine = event.split("\n").find((line) => line.startsWith("data: "));
          if (!dataLine) continue;
          const payload = dataLine.slice(6);
          const data = JSON.parse(payload) as RegimeResponse | { error: string };
          if (!("error" in data)) onData(data);
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  })();

  return () => controller.abort();
}
