/**
 * KrakenAdapter — Kraken REST API adapter.
 * Uses SHA-512 / HMAC signing per Kraken's auth spec.
 */

import { createHash, createHmac } from "crypto";
import { BaseExchangeAdapter, type AdapterConfig } from "./BaseExchangeAdapter.js";
import type { OrderRequest, OrderResult, Position, AccountBalance, Ticker, OHLCV } from "../../types.js";

const KRAKEN_BASE = "https://api.kraken.com";

const TF_MAP: Record<string, number> = {
  "1m": 1, "5m": 5, "15m": 15, "30m": 30,
  "1h": 60, "4h": 240, "1d": 1440, "1w": 10080,
};

// Kraken uses different symbol names (e.g. XBTUSD instead of BTC/USDT)
const SYMBOL_MAP: Record<string, string> = {
  "BTC/USDT": "XBTUSDT", "ETH/USDT": "ETHUSDT",
  "SOL/USDT": "SOLUSDT", "BTC/USD": "XXBTZUSD",
  "ETH/USD": "XETHZUSD",
};

function normalizeSymbol(s: string): string {
  return SYMBOL_MAP[s] ?? s.replace("/", "");
}

export class KrakenAdapter extends BaseExchangeAdapter {
  constructor(config: AdapterConfig) {
    super("kraken", config);
  }

  private sign(path: string, nonce: string, postData: string): string {
    const hash = createHash("sha256").update(nonce + postData).digest();
    const secretBuf = Buffer.from(this.config.secret, "base64");
    const hmac = createHmac("sha512", secretBuf);
    hmac.update(path);
    hmac.update(hash);
    return hmac.digest("base64");
  }

  private async krakenPost(path: string, params: Record<string, string | number> = {}): Promise<unknown> {
    const nonce = String(Date.now() * 1000);
    const postData = new URLSearchParams({ nonce, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) }).toString();
    const sig = this.sign(path, nonce, postData);

    const res = await fetch(`${KRAKEN_BASE}${path}`, {
      method: "POST",
      headers: {
        "API-Key": this.config.apiKey,
        "API-Sign": sig,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: postData,
    });

    const data = await res.json() as { error: string[]; result: unknown };
    if (data.error?.length > 0) throw new Error(`Kraken error: ${data.error.join(", ")}`);
    return data.result;
  }

  async getTicker(symbol: string): Promise<Ticker> {
    return this.withRetry(async () => {
      const s = normalizeSymbol(symbol);
      const data = await this.httpGet(`${KRAKEN_BASE}/0/public/Ticker?pair=${s}`) as {
        error: string[];
        result: Record<string, { b: string[]; a: string[]; c: string[]; v: string[]; p: string[]; h: string[]; l: string[] }>;
      };
      if (data.error?.length > 0) throw new Error(`Kraken: ${data.error.join(", ")}`);
      const t = Object.values(data.result)[0];
      return {
        exchange: "kraken", symbol,
        bid: parseFloat(t.b[0]), ask: parseFloat(t.a[0]), last: parseFloat(t.c[0]),
        volume24h: parseFloat(t.v[1]),
        priceChange24h: parseFloat(t.p[1]) - parseFloat(t.p[0]),
        priceChangePct24h: ((parseFloat(t.p[1]) - parseFloat(t.p[0])) / parseFloat(t.p[0])) * 100,
        high24h: parseFloat(t.h[1]), low24h: parseFloat(t.l[1]),
        updatedAt: Date.now(),
      };
    }, "getTicker");
  }

  async getOHLCV(symbol: string, timeframe = "1h", limit = 250): Promise<OHLCV[]> {
    return this.withRetry(async () => {
      const pair = normalizeSymbol(symbol);
      const interval = TF_MAP[timeframe] ?? 60;
      const since = Math.floor(Date.now() / 1000) - interval * 60 * limit;
      const data = await this.httpGet(
        `${KRAKEN_BASE}/0/public/OHLC?pair=${pair}&interval=${interval}&since=${since}`
      ) as { error: string[]; result: Record<string, [number, string, string, string, string, string, string, number][]> };

      const pairs = Object.entries(data.result).filter(([k]) => k !== "last");
      const ohlcvs = pairs[0]?.[1] ?? [];
      return ohlcvs.map(([t, o, h, l, c, , v]) => ({
        timestamp: t * 1000, open: parseFloat(o), high: parseFloat(h),
        low: parseFloat(l), close: parseFloat(c), volume: parseFloat(v),
      }));
    }, "getOHLCV");
  }

  async getBalance(): Promise<AccountBalance> {
    return this.withRetry(async () => {
      const data = await this.krakenPost("/0/private/Balance") as Record<string, string>;
      const currencies: AccountBalance["currencies"] = {};
      let totalUsd = 0;

      for (const [asset, bal] of Object.entries(data)) {
        const v = parseFloat(bal);
        if (v > 0) {
          const clean = asset.replace(/^[XZ](?=[A-Z])/, "");
          currencies[clean] = { free: v, used: 0, total: v };
          if (["ZUSD", "USDT", "USDC"].includes(asset)) totalUsd += v;
        }
      }

      return { exchange: "kraken", totalUsd, availableUsd: totalUsd, usedUsd: 0, currencies, updatedAt: Date.now() };
    }, "getBalance");
  }

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    return this.withRetry(async () => {
      const params: Record<string, string | number> = {
        pair: normalizeSymbol(order.symbol),
        type: order.side,
        ordertype: order.type === "market" ? "market" : "limit",
        volume: order.quantity,
      };
      if (order.price) params.price = order.price;
      if (order.clientOrderId) params.cl_ord_id = order.clientOrderId;

      const data = await this.krakenPost("/0/private/AddOrder", params) as {
        txid: string[];
        descr: { order: string };
      };

      return {
        orderId: data.txid[0] ?? "",
        exchange: "kraken",
        symbol: order.symbol,
        side: order.side,
        type: order.type,
        quantity: order.quantity,
        filledQuantity: 0,
        price: order.price ?? 0,
        status: "open",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        raw: data,
      };
    }, "placeOrder");
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    return this.withRetry(async () => {
      await this.krakenPost("/0/private/CancelOrder", { txid: orderId });
      return true;
    }, "cancelOrder");
  }

  async getOrder(orderId: string): Promise<OrderResult | null> {
    return this.withRetry(async () => {
      const data = await this.krakenPost("/0/private/QueryOrders", {
        txid: orderId, trades: 1,
      }) as Record<string, Record<string, unknown>>;
      const o = data[orderId];
      if (!o) return null;
      return {
        orderId, exchange: "kraken",
        symbol: String(o.descr && (o.descr as Record<string, string>).pair),
        side: String(o.descr && (o.descr as Record<string, string>).type) as OrderRequest["side"],
        type: String(o.descr && (o.descr as Record<string, string>).ordertype).includes("limit") ? "limit" : "market",
        quantity: parseFloat(String(o.vol)),
        filledQuantity: parseFloat(String(o.vol_exec ?? 0)),
        price: parseFloat(String(o.price ?? 0)),
        status: String(o.status) === "closed" ? "filled" : "open",
        createdAt: Number(o.opentm) * 1000,
        updatedAt: Date.now(),
        raw: o,
      };
    }, "getOrder");
  }

  async getOpenOrders(): Promise<OrderResult[]> {
    return this.withRetry(async () => {
      const data = await this.krakenPost("/0/private/OpenOrders") as {
        open: Record<string, Record<string, unknown>>;
      };
      return Object.entries(data.open).map(([id, o]) => ({
        orderId: id, exchange: "kraken" as const,
        symbol: String((o.descr as Record<string, string>)?.pair ?? ""),
        side: String((o.descr as Record<string, string>)?.type ?? "buy") as OrderRequest["side"],
        type: String((o.descr as Record<string, string>)?.ordertype ?? "limit").includes("limit") ? "limit" as const : "market" as const,
        quantity: parseFloat(String(o.vol)),
        filledQuantity: parseFloat(String(o.vol_exec ?? 0)),
        price: parseFloat(String(o.price ?? 0)),
        status: "open" as const,
        createdAt: Number(o.opentm) * 1000,
        updatedAt: Date.now(),
      }));
    }, "getOpenOrders");
  }

  async getPositions(): Promise<Position[]> { return []; }

  async getOrderBook(symbol: string, depth = 25): Promise<{ bids: [number, number][]; asks: [number, number][] }> {
    return this.withRetry(async () => {
      const pair = normalizeSymbol(symbol);
      const data = await this.httpGet(`${KRAKEN_BASE}/0/public/Depth?pair=${pair}&count=${depth}`) as {
        error: string[];
        result: Record<string, { bids: [string, string][]; asks: [string, string][] }>;
      };
      const book = Object.values(data.result)[0];
      return {
        bids: book.bids.map(([p, q]) => [parseFloat(p), parseFloat(q)]),
        asks: book.asks.map(([p, q]) => [parseFloat(p), parseFloat(q)]),
      };
    }, "getOrderBook");
  }
}
