/**
 * BinanceAdapter — Binance REST API adapter.
 * Uses HMAC-SHA256 signing for authenticated endpoints.
 * Supports spot trading. Sandbox via testnet.binance.vision.
 */

import { createHmac } from "crypto";
import { BaseExchangeAdapter, type AdapterConfig } from "./BaseExchangeAdapter.js";
import type { OrderRequest, OrderResult, Position, AccountBalance, Ticker, OHLCV } from "../../types.js";

const BINANCE_BASE    = "https://api.binance.com";
const BINANCE_TESTNET = "https://testnet.binance.vision";

// Binance timeframe map
const TF_MAP: Record<string, string> = {
  "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m",
  "1h": "1h", "4h": "4h", "1d": "1d", "1w": "1w",
};

export class BinanceAdapter extends BaseExchangeAdapter {
  private readonly base: string;

  constructor(config: AdapterConfig) {
    super("binance", config);
    this.base = config.sandbox ? BINANCE_TESTNET : BINANCE_BASE;
  }

  // ─── Signing ──────────────────────────────────────────────────────────────

  private sign(queryString: string): string {
    return createHmac("sha256", this.config.secret).update(queryString).digest("hex");
  }

  private signedParams(params: Record<string, string | number>): string {
    const ts = `timestamp=${Date.now()}`;
    const qs = Object.entries(params)
      .map(([k, v]) => `${k}=${v}`)
      .join("&");
    const full = qs ? `${qs}&${ts}` : ts;
    return `${full}&signature=${this.sign(full)}`;
  }

  private authHeaders(): Record<string, string> {
    return { "X-MBX-APIKEY": this.config.apiKey };
  }

  // ─── Public endpoints ─────────────────────────────────────────────────────

  async getTicker(symbol: string): Promise<Ticker> {
    return this.withRetry(async () => {
      const s = symbol.replace("/", "");
      const data = await this.httpGet(`${this.base}/api/v3/ticker/24hr?symbol=${s}`) as Record<string, string>;
      return {
        exchange: "binance",
        symbol,
        bid: parseFloat(data.bidPrice),
        ask: parseFloat(data.askPrice),
        last: parseFloat(data.lastPrice),
        volume24h: parseFloat(data.volume),
        priceChange24h: parseFloat(data.priceChange),
        priceChangePct24h: parseFloat(data.priceChangePercent),
        high24h: parseFloat(data.highPrice),
        low24h: parseFloat(data.lowPrice),
        updatedAt: Date.now(),
      };
    }, "getTicker");
  }

  async getOHLCV(symbol: string, timeframe = "1h", limit = 250): Promise<OHLCV[]> {
    return this.withRetry(async () => {
      const s = symbol.replace("/", "");
      const tf = TF_MAP[timeframe] ?? "1h";
      const data = await this.httpGet(
        `${this.base}/api/v3/klines?symbol=${s}&interval=${tf}&limit=${limit}`
      ) as [number, string, string, string, string, string][];

      return data.map(([ts, o, h, l, c, v]) => ({
        timestamp: ts,
        open: parseFloat(o), high: parseFloat(h),
        low: parseFloat(l), close: parseFloat(c),
        volume: parseFloat(v),
      }));
    }, "getOHLCV");
  }

  async getOrderBook(symbol: string, depth = 20): Promise<{ bids: [number, number][]; asks: [number, number][] }> {
    return this.withRetry(async () => {
      const s = symbol.replace("/", "");
      const data = await this.httpGet(`${this.base}/api/v3/depth?symbol=${s}&limit=${depth}`) as {
        bids: [string, string][];
        asks: [string, string][];
      };
      return {
        bids: data.bids.map(([p, q]) => [parseFloat(p), parseFloat(q)]),
        asks: data.asks.map(([p, q]) => [parseFloat(p), parseFloat(q)]),
      };
    }, "getOrderBook");
  }

  // ─── Authenticated endpoints ──────────────────────────────────────────────

  async getBalance(): Promise<AccountBalance> {
    return this.withRetry(async () => {
      const qs = this.signedParams({});
      const data = await this.httpGet(
        `${this.base}/api/v3/account?${qs}`,
        this.authHeaders()
      ) as { balances: Array<{ asset: string; free: string; locked: string }> };

      const currencies: AccountBalance["currencies"] = {};
      let totalUsd = 0;
      let availableUsd = 0;

      for (const b of data.balances) {
        const free = parseFloat(b.free);
        const used = parseFloat(b.locked);
        if (free + used > 0) {
          currencies[b.asset] = { free, used, total: free + used };
          // Rough USD estimate for USDT/BUSD/USDC
          if (["USDT", "BUSD", "USDC"].includes(b.asset)) {
            totalUsd += free + used;
            availableUsd += free;
          }
        }
      }

      return {
        exchange: "binance",
        totalUsd,
        availableUsd,
        usedUsd: totalUsd - availableUsd,
        currencies,
        updatedAt: Date.now(),
      };
    }, "getBalance");
  }

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    return this.withRetry(async () => {
      const symbol = order.symbol.replace("/", "");
      const params: Record<string, string | number> = {
        symbol,
        side: order.side.toUpperCase(),
        type: order.type === "market" ? "MARKET" : "LIMIT",
        quantity: order.quantity,
        timeInForce: order.timeInForce ?? "GTC",
      };

      if (order.type === "limit" && order.price) {
        params.price = order.price;
      }
      if (order.clientOrderId) {
        params.newClientOrderId = order.clientOrderId;
      }

      const qs = this.signedParams(params);
      const data = await this.httpPost(
        `${this.base}/api/v3/order?${qs}`,
        {},
        this.authHeaders()
      ) as Record<string, unknown>;

      const firstFill = Array.isArray(data.fills) ? data.fills[0] as Record<string, unknown> | undefined : undefined;

      return {
        orderId: String(data.orderId),
        clientOrderId: data.clientOrderId as string,
        exchange: "binance",
        symbol: order.symbol,
        side: order.side,
        type: order.type,
        quantity: order.quantity,
        filledQuantity: parseFloat(String(data.executedQty ?? 0)),
        price: parseFloat(String(data.price ?? order.price ?? 0)),
        avgFillPrice: parseFloat(String(firstFill?.price ?? data.price ?? 0)),
        status: this._mapStatus(String(data.status)),
        fee: undefined,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        raw: data,
      };
    }, "placeOrder");
  }

  async cancelOrder(orderId: string, symbol: string): Promise<boolean> {
    return this.withRetry(async () => {
      const s = symbol.replace("/", "");
      const qs = this.signedParams({ symbol: s, orderId });
      await this.httpPost(
        `${this.base}/api/v3/order?${qs}`,
        {},
        { ...this.authHeaders(), "Content-Type": "application/x-www-form-urlencoded" }
      );
      return true;
    }, "cancelOrder");
  }

  async getOrder(orderId: string, symbol: string): Promise<OrderResult | null> {
    return this.withRetry(async () => {
      const s = symbol.replace("/", "");
      const qs = this.signedParams({ symbol: s, orderId });
      const data = await this.httpGet(
        `${this.base}/api/v3/order?${qs}`,
        this.authHeaders()
      ) as Record<string, unknown>;

      const firstFill = Array.isArray(data.fills) ? data.fills[0] as Record<string, unknown> | undefined : undefined;

      return {
        orderId: String(data.orderId),
        exchange: "binance",
        symbol,
        side: (data.side as string).toLowerCase() as OrderRequest["side"],
        type: (data.type as string).toLowerCase() as OrderRequest["type"],
        quantity: parseFloat(String(data.origQty)),
        filledQuantity: parseFloat(String(data.executedQty)),
        price: parseFloat(String(data.price)),
        status: this._mapStatus(String(data.status)),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        raw: data,
      };
    }, "getOrder");
  }

  async getOpenOrders(symbol?: string): Promise<OrderResult[]> {
    return this.withRetry(async () => {
      const params: Record<string, string> = {};
      if (symbol) params.symbol = symbol.replace("/", "");
      const qs = this.signedParams(params);
      const data = await this.httpGet(
        `${this.base}/api/v3/openOrders?${qs}`,
        this.authHeaders()
      ) as Record<string, unknown>[];

      return data.map((d) => ({
        orderId: String(d.orderId),
        exchange: "binance" as const,
        symbol: symbol ?? String(d.symbol),
        side: (d.side as string).toLowerCase() as OrderRequest["side"],
        type: (d.type as string).toLowerCase() as OrderRequest["type"],
        quantity: parseFloat(String(d.origQty)),
        filledQuantity: parseFloat(String(d.executedQty)),
        price: parseFloat(String(d.price)),
        status: this._mapStatus(String(d.status)),
        createdAt: Number(d.time),
        updatedAt: Number(d.updateTime),
        raw: d,
      }));
    }, "getOpenOrders");
  }

  // Binance spot doesn't have "positions" — return empty for now
  async getPositions(): Promise<Position[]> {
    return [];
  }

  private _mapStatus(s: string): OrderResult["status"] {
    const map: Record<string, OrderResult["status"]> = {
      NEW: "open", PARTIALLY_FILLED: "partial",
      FILLED: "filled", CANCELED: "cancelled",
      REJECTED: "rejected", EXPIRED: "cancelled",
    };
    return map[s] ?? "open";
  }
}
