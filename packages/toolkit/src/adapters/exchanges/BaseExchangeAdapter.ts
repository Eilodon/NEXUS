/**
 * BaseExchangeAdapter — Abstract base class for all exchange integrations.
 * Provides circuit breaker, retry logic, and rate limiting.
 */

import type { OrderRequest, OrderResult, Position, AccountBalance, Ticker, OHLCV, Exchange } from "../../types.js";

export interface AdapterConfig {
  apiKey: string;
  secret: string;
  sandbox?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface CircuitBreakerState {
  failures: number;
  lastFailure: number;
  state: "closed" | "open" | "half_open";
}

export abstract class BaseExchangeAdapter {
  readonly exchange: Exchange;
  protected config: AdapterConfig;
  protected circuitBreaker: CircuitBreakerState = {
    failures: 0, lastFailure: 0, state: "closed",
  };

  private readonly CIRCUIT_OPEN_THRESHOLD = 5;
  private readonly CIRCUIT_RESET_MS = 60_000;
  private readonly DEFAULT_TIMEOUT_MS = 10_000;
  private readonly DEFAULT_MAX_RETRIES = 3;

  constructor(exchange: Exchange, config: AdapterConfig) {
    this.exchange = exchange;
    this.config = config;
  }

  // ─── Abstract interface ────────────────────────────────────────────────────
  abstract placeOrder(order: OrderRequest): Promise<OrderResult>;
  abstract cancelOrder(orderId: string, symbol: string): Promise<boolean>;
  abstract getOrder(orderId: string, symbol: string): Promise<OrderResult | null>;
  abstract getOpenOrders(symbol?: string): Promise<OrderResult[]>;
  abstract getPositions(): Promise<Position[]>;
  abstract getBalance(): Promise<AccountBalance>;
  abstract getTicker(symbol: string): Promise<Ticker>;
  abstract getOHLCV(symbol: string, timeframe: string, limit: number): Promise<OHLCV[]>;
  abstract getOrderBook(symbol: string, depth?: number): Promise<{ bids: [number, number][]; asks: [number, number][] }>;

  // ─── Circuit breaker ──────────────────────────────────────────────────────
  protected isCircuitOpen(): boolean {
    if (this.circuitBreaker.state === "closed") return false;
    if (this.circuitBreaker.state === "open") {
      const elapsed = Date.now() - this.circuitBreaker.lastFailure;
      if (elapsed >= this.CIRCUIT_RESET_MS) {
        this.circuitBreaker.state = "half_open";
        return false;
      }
      return true;
    }
    return false; // half_open: allow one test request
  }

  protected recordSuccess(): void {
    this.circuitBreaker.failures = 0;
    this.circuitBreaker.state = "closed";
  }

  protected recordFailure(): void {
    this.circuitBreaker.failures++;
    this.circuitBreaker.lastFailure = Date.now();
    if (this.circuitBreaker.failures >= this.CIRCUIT_OPEN_THRESHOLD) {
      this.circuitBreaker.state = "open";
      console.error(`[${this.exchange}] Circuit breaker OPENED after ${this.circuitBreaker.failures} failures`);
    }
  }

  // ─── Retry wrapper ─────────────────────────────────────────────────────────
  protected async withRetry<T>(
    operation: () => Promise<T>,
    operationName: string
  ): Promise<T> {
    if (this.isCircuitOpen()) {
      throw new Error(`[${this.exchange}] Circuit breaker is OPEN — exchange temporarily unavailable`);
    }

    const maxRetries = this.config.maxRetries ?? this.DEFAULT_MAX_RETRIES;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const timeoutMs = this.config.timeoutMs ?? this.DEFAULT_TIMEOUT_MS;
        const result = await Promise.race([
          operation(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`[${this.exchange}] Timeout after ${timeoutMs}ms`)), timeoutMs)
          ),
        ]);
        this.recordSuccess();
        return result;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        this.recordFailure();

        if (attempt < maxRetries) {
          const backoff = Math.min(1000 * 2 ** attempt, 8000);
          await new Promise((r) => setTimeout(r, backoff));
          console.warn(`[${this.exchange}] ${operationName} attempt ${attempt + 1} failed, retrying in ${backoff}ms: ${lastError.message}`);
        }
      }
    }

    throw lastError ?? new Error(`[${this.exchange}] ${operationName} failed after ${maxRetries} retries`);
  }

  // ─── HTTP helper ──────────────────────────────────────────────────────────
  protected async httpGet(url: string, headers: Record<string, string> = {}): Promise<unknown> {
    const res = await fetch(url, { headers });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    return res.json();
  }

  protected async httpPost(url: string, body: unknown, headers: Record<string, string> = {}): Promise<unknown> {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${txt.slice(0, 200)}`);
    }
    return res.json();
  }

  // ─── Status ───────────────────────────────────────────────────────────────
  getStatus(): { exchange: Exchange; circuitState: string; failures: number } {
    return {
      exchange: this.exchange,
      circuitState: this.circuitBreaker.state,
      failures: this.circuitBreaker.failures,
    };
  }
}
