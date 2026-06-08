/**
 * AlpacaAdapter — Alpaca Markets broker adapter.
 * Supports stocks, ETFs, and crypto via unified Alpaca API.
 * Sandbox = paper trading at paper-api.alpaca.markets.
 */

import { BaseExchangeAdapter, type AdapterConfig } from "./BaseExchangeAdapter.js";
import type { OrderRequest, OrderResult, Position, AccountBalance, Ticker, OHLCV } from "../../types.js";

const ALPACA_LIVE  = "https://api.alpaca.markets";
const ALPACA_PAPER = "https://paper-api.alpaca.markets";
const ALPACA_DATA  = "https://data.alpaca.markets";

export class AlpacaAdapter extends BaseExchangeAdapter {
  private readonly base: string;

  constructor(config: AdapterConfig) {
    super("alpaca", config);
    this.base = config.sandbox ? ALPACA_PAPER : ALPACA_LIVE;
  }

  private authHeaders(): Record<string, string> {
    return {
      "APCA-API-KEY-ID": this.config.apiKey,
      "APCA-API-SECRET-KEY": this.config.secret,
    };
  }

  private async alpacaGet(path: string, params: Record<string, string | number> = {}): Promise<unknown> {
    const qs = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
    const url = `${this.base}${path}${qs ? "?" + qs : ""}`;
    return this.httpGet(url, this.authHeaders());
  }

  private async alpacaPost(path: string, body: unknown): Promise<unknown> {
    return this.httpPost(`${this.base}${path}`, body, this.authHeaders());
  }

  private async alpacaDelete(path: string): Promise<boolean> {
    const res = await fetch(`${this.base}${path}`, {
      method: "DELETE",
      headers: this.authHeaders(),
    });
    return res.ok;
  }

  async getBalance(): Promise<AccountBalance> {
    return this.withRetry(async () => {
      const data = await this.alpacaGet("/v2/account") as {
        equity: string; cash: string; buying_power: string;
        portfolio_value: string;
      };
      const total = parseFloat(data.portfolio_value);
      const available = parseFloat(data.buying_power);
      return {
        exchange: "alpaca",
        totalUsd: total,
        availableUsd: available,
        usedUsd: total - parseFloat(data.cash),
        currencies: { USD: { free: available, used: total - available, total } },
        updatedAt: Date.now(),
      };
    }, "getBalance");
  }

  async getPositions(): Promise<Position[]> {
    return this.withRetry(async () => {
      const data = await this.alpacaGet("/v2/positions") as Array<{
        symbol: string; qty: string; side: string;
        avg_entry_price: string; current_price: string;
        unrealized_pl: string; unrealized_plpc: string;
      }>;
      return data.map((p) => ({
        exchange: "alpaca" as const,
        symbol: p.symbol,
        side: parseFloat(p.qty) > 0 ? "long" : "short" as Position["side"],
        quantity: Math.abs(parseFloat(p.qty)),
        avgEntryPrice: parseFloat(p.avg_entry_price),
        currentPrice: parseFloat(p.current_price),
        unrealizedPnl: parseFloat(p.unrealized_pl),
        unrealizedPnlPct: parseFloat(p.unrealized_plpc) * 100,
        updatedAt: Date.now(),
      }));
    }, "getPositions");
  }

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    return this.withRetry(async () => {
      const body: Record<string, unknown> = {
        symbol: order.symbol.replace("/", ""),
        qty: order.quantity,
        side: order.side,
        type: order.type,
        time_in_force: order.timeInForce ?? "gtc",
      };
      if (order.type === "limit" && order.price) body.limit_price = String(order.price);
      if (order.clientOrderId) body.client_order_id = order.clientOrderId;

      const data = await this.alpacaPost("/v2/orders", body) as {
        id: string; client_order_id: string; symbol: string;
        side: string; type: string; qty: string; filled_qty: string;
        limit_price: string; status: string; created_at: string;
      };

      return {
        orderId: data.id,
        clientOrderId: data.client_order_id,
        exchange: "alpaca",
        symbol: order.symbol,
        side: order.side,
        type: order.type,
        quantity: order.quantity,
        filledQuantity: parseFloat(data.filled_qty ?? "0"),
        price: parseFloat(data.limit_price ?? "0"),
        status: this._mapStatus(data.status),
        createdAt: new Date(data.created_at).getTime(),
        updatedAt: Date.now(),
        raw: data,
      };
    }, "placeOrder");
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    return this.withRetry(async () => {
      return this.alpacaDelete(`/v2/orders/${orderId}`);
    }, "cancelOrder");
  }

  async getOrder(orderId: string): Promise<OrderResult | null> {
    return this.withRetry(async () => {
      const data = await this.alpacaGet(`/v2/orders/${orderId}`) as {
        id: string; symbol: string; side: string; type: string;
        qty: string; filled_qty: string; limit_price: string;
        status: string; created_at: string; updated_at: string;
      };
      return {
        orderId: data.id, exchange: "alpaca",
        symbol: data.symbol, side: data.side as OrderRequest["side"],
        type: data.type as OrderRequest["type"],
        quantity: parseFloat(data.qty),
        filledQuantity: parseFloat(data.filled_qty ?? "0"),
        price: parseFloat(data.limit_price ?? "0"),
        status: this._mapStatus(data.status),
        createdAt: new Date(data.created_at).getTime(),
        updatedAt: new Date(data.updated_at).getTime(),
        raw: data,
      };
    }, "getOrder");
  }

  async getOpenOrders(symbol?: string): Promise<OrderResult[]> {
    return this.withRetry(async () => {
      const params: Record<string, string> = { status: "open" };
      if (symbol) params.symbols = symbol.replace("/", "");
      const data = await this.alpacaGet("/v2/orders", params) as Array<Record<string, string>>;
      return data.map((d) => ({
        orderId: d.id, exchange: "alpaca" as const,
        symbol: d.symbol, side: d.side as OrderRequest["side"],
        type: d.type as OrderRequest["type"],
        quantity: parseFloat(d.qty),
        filledQuantity: parseFloat(d.filled_qty ?? "0"),
        price: parseFloat(d.limit_price ?? "0"),
        status: this._mapStatus(d.status),
        createdAt: new Date(d.created_at).getTime(),
        updatedAt: Date.now(),
      }));
    }, "getOpenOrders");
  }

  async getTicker(symbol: string): Promise<Ticker> {
    return this.withRetry(async () => {
      const s = symbol.replace("/", "");
      const data = await this.httpGet(
        `${ALPACA_DATA}/v2/stocks/${s}/quotes/latest`,
        this.authHeaders()
      ) as { quote: { ap: number; bp: number; t: string } };
      const q = data.quote;
      return {
        exchange: "alpaca", symbol,
        bid: q.bp, ask: q.ap, last: (q.ap + q.bp) / 2,
        volume24h: 0, priceChange24h: 0, priceChangePct24h: 0,
        high24h: 0, low24h: 0, updatedAt: Date.now(),
      };
    }, "getTicker");
  }

  async getOHLCV(symbol: string, timeframe = "1h", limit = 250): Promise<OHLCV[]> {
    return this.withRetry(async () => {
      const s = symbol.replace("/", "");
      const tf = timeframe === "1d" ? "1Day" : timeframe === "1h" ? "1Hour" : "1Min";
      const data = await this.httpGet(
        `${ALPACA_DATA}/v2/stocks/${s}/bars?timeframe=${tf}&limit=${limit}&sort=asc`,
        this.authHeaders()
      ) as { bars: Array<{ t: string; o: number; h: number; l: number; c: number; v: number }> };
      return (data.bars ?? []).map((b) => ({
        timestamp: new Date(b.t).getTime(),
        open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v,
      }));
    }, "getOHLCV");
  }

  async getOrderBook(symbol: string): Promise<{ bids: [number, number][]; asks: [number, number][] }> {
    // Alpaca doesn't expose full order book for retail — return empty
    return { bids: [], asks: [] };
  }

  private _mapStatus(s: string): OrderResult["status"] {
    const map: Record<string, OrderResult["status"]> = {
      new: "open", partially_filled: "partial", filled: "filled",
      canceled: "cancelled", expired: "cancelled", rejected: "rejected",
      accepted: "open", pending_new: "pending",
    };
    return map[s] ?? "open";
  }
}
