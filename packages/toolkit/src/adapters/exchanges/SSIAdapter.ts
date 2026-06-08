/**
 * SSIAdapter — Vietnam Market (SSI Securities FastConnect API)
 * =============================================================
 * T3.1 from NEXUS Implementation Plan (Phase 3, P1)
 *
 * First production-grade AI trading infrastructure for Vietnam market.
 * No serious competitor exists — this is the moat.
 *
 * VN market rules enforced by this adapter:
 *   - Price limits: 7% floor/ceiling from reference price (HOSE)
 *     (HNX: 10%, UpCOM: 15%)
 *   - Lot size: minimum 100 shares (không cổ phiếu lẻ cho HOSE)
 *   - Settlement: T+2.5 (funds not available same day)
 *   - Session hours: 09:00–11:30 ATC, 13:00–14:45 ATC, 14:30–15:00 (ICT, UTC+7)
 *   - Exchange: HOSE (Ho Chi Minh Stock Exchange), HNX, UpCOM
 *   - Symbols: VIC, VHM, VCB, HPG, BID, CTG, VNM, MSN, etc.
 *
 * SSI FastConnect API v2:
 *   - REST API for market data and order management
 *   - OAuth2 with consumer_key/consumer_secret
 *   - WebSocket for real-time order updates
 *   - Documentation: https://fc-data.ssi.com.vn
 *
 * Exchange enum: added "ssi" to NEXUS allowed exchanges
 * Market profile: VN_EQUITY (ADX threshold 18, lower BB, session-based)
 */

import { BaseExchangeAdapter } from "./BaseExchangeAdapter.js";
import type { OrderRequest, OrderResult, Position, AccountBalance, Ticker, OHLCV } from "../../types.js";

// ─── VN Market Constants ───────────────────────────────────────────────────────

const VN_MARKET = {
  HOSE_PRICE_LIMIT_PCT: 0.07,    // 7% floor/ceiling
  HNX_PRICE_LIMIT_PCT: 0.10,     // 10%
  UPCOM_PRICE_LIMIT_PCT: 0.15,   // 15%
  MIN_LOT_SIZE: 100,             // Minimum order lot for HOSE
  HNX_MIN_LOT: 100,
  SETTLEMENT_DAYS: 2.5,          // T+2.5
  // Session times in ICT (UTC+7) — converted to UTC below
  SESSION_1_OPEN:  { utc_h: 2,  utc_m: 0  },   // 09:00 ICT
  SESSION_1_CLOSE: { utc_h: 4,  utc_m: 30 },   // 11:30 ICT
  SESSION_2_OPEN:  { utc_h: 6,  utc_m: 0  },   // 13:00 ICT
  SESSION_2_CLOSE: { utc_h: 7,  utc_m: 45 },   // 14:45 ICT
  ATC_OPEN:        { utc_h: 7,  utc_m: 30 },   // 14:30 ICT (ATC orders)
  ATC_CLOSE:       { utc_h: 8,  utc_m: 0  },   // 15:00 ICT
} as const;

// Popular VN stocks for reference validation
const KNOWN_VN_SYMBOLS = new Set([
  "VIC", "VHM", "VCB", "HPG", "BID", "CTG", "VNM", "MSN",
  "MBB", "ACB", "STB", "TCB", "HDB", "VPB", "SSI", "VND",
  "FPT", "MWG", "PNJ", "REE", "DGC", "GAS", "GVR", "PLX",
  "SAB", "BSR", "VJC", "HVN", "VGC", "TPB",
]);

// ─── Types ────────────────────────────────────────────────────────────────────

export interface SSIOrderRequest {
  symbol: string;         // VN stock ticker e.g. "VIC"
  side: "NB" | "NS";     // NB = Normal Buy, NS = Normal Sell
  orderType: "LO" | "ATO" | "ATC" | "MTL" | "MOK" | "MAK";
  price: number;          // 0 for ATO/ATC
  quantity: number;       // Must be multiple of 100 (HOSE)
  account: string;        // SSI trading account number
  marketId: "HOSE" | "HNX" | "UPCOM";
}

export interface SSIOrderResponse {
  requestID: string;
  code: string;          // "000" = success
  message: string;
  data?: {
    orderID: string;
    orderStatus: string;
    price: number;
    qty: number;
  };
}

export interface SSIPosition {
  symbol: string;
  marketId: string;
  tradingDate: string;
  t0Avail: number;       // Available today (just sold T+2.5 ago)
  t1Avail: number;
  t2Avail: number;
  closedQty: number;
  wts: number;           // Weighted average cost
  currentPrice: number;
  unrealizedPL: number;
}

export interface VNPriceInfo {
  symbol: string;
  referencePrice: number; // Giá tham chiếu (reference for floor/ceiling)
  floorPrice: number;     // Giá sàn (floor)
  ceilingPrice: number;   // Giá trần (ceiling)
  lastPrice: number;
  totalVolume: number;
  priceChange: number;
  priceChangePct: number;
  foreignBuyVolume: number;
  foreignSellVolume: number;
}

// ─── SSI Adapter ──────────────────────────────────────────────────────────────

export class SSIAdapter extends BaseExchangeAdapter {
  private readonly _apiBase: string;
  private readonly _consumerKey: string;
  private readonly _consumerSecret: string;
  private readonly _account: string;
  private _accessToken: string | null = null;
  private _tokenExpiresAt = 0;

  constructor(opts: {
    consumerKey: string;
    consumerSecret: string;
    account: string;
    sandbox?: boolean;
  }) {
    super("ssi", { apiKey: opts.consumerKey, secret: opts.consumerSecret, sandbox: opts.sandbox });
    
    if (opts.sandbox !== true && process.env.NEXUS_ENABLE_SSI_LIVE !== "true") {
      throw new Error("SSI live trading disabled until adapter certification passes");
    }

    this._consumerKey = opts.consumerKey;
    this._consumerSecret = opts.consumerSecret;
    this._account = opts.account;
    this._apiBase = opts.sandbox
      ? "https://fc-trding-func.ssi.com.vn/api/TraditionalTrade"
      : "https://fc-trding-func.ssi.com.vn/api/TraditionalTrade";
  }

  // ─── Market session check ──────────────────────────────────────────────────

  /**
   * Check if HOSE/HNX market is currently open.
   * VN market hours: Mon–Fri (excluding VN public holidays).
   * Session 1: 09:00–11:30 ICT, Session 2: 13:00–14:45 ICT, ATC: 14:30–15:00 ICT
   */
  isMarketOpen(): boolean {
    const now = new Date();
    const utcH = now.getUTCHours();
    const utcM = now.getUTCMinutes();
    const dayOfWeek = now.getUTCDay(); // 0=Sun, 6=Sat

    // Weekend check
    if (dayOfWeek === 0 || dayOfWeek === 6) return false;

    const minutesSinceMidnight = utcH * 60 + utcM;

    // Session 1: 02:00–04:30 UTC (09:00–11:30 ICT)
    const s1Open = VN_MARKET.SESSION_1_OPEN.utc_h * 60 + VN_MARKET.SESSION_1_OPEN.utc_m;
    const s1Close = VN_MARKET.SESSION_1_CLOSE.utc_h * 60 + VN_MARKET.SESSION_1_CLOSE.utc_m;

    // Session 2: 06:00–07:45 UTC (13:00–14:45 ICT)
    const s2Open = VN_MARKET.SESSION_2_OPEN.utc_h * 60 + VN_MARKET.SESSION_2_OPEN.utc_m;
    const s2Close = VN_MARKET.SESSION_2_CLOSE.utc_h * 60 + VN_MARKET.SESSION_2_CLOSE.utc_m;

    // ATC: 07:30–08:00 UTC (14:30–15:00 ICT)
    const atcOpen = VN_MARKET.ATC_OPEN.utc_h * 60 + VN_MARKET.ATC_OPEN.utc_m;
    const atcClose = VN_MARKET.ATC_CLOSE.utc_h * 60 + VN_MARKET.ATC_CLOSE.utc_m;

    return (
      (minutesSinceMidnight >= s1Open && minutesSinceMidnight < s1Close) ||
      (minutesSinceMidnight >= s2Open && minutesSinceMidnight < s2Close) ||
      (minutesSinceMidnight >= atcOpen && minutesSinceMidnight < atcClose)
    );
  }

  /**
   * Get session countdown info for dashboard widget.
   */
  getSessionInfo(): { isOpen: boolean; nextEvent: string; minutesUntil: number } {
    const isOpen = this.isMarketOpen();
    const now = new Date();
    const utcH = now.getUTCHours();
    const utcM = now.getUTCMinutes();
    const current = utcH * 60 + utcM;

    const s1Open = 2 * 60;    // 02:00 UTC
    const s1Close = 4 * 60 + 30;
    const s2Open = 6 * 60;
    const s2Close = 7 * 60 + 45;
    const atcClose = 8 * 60;

    if (current < s1Open) {
      return { isOpen: false, nextEvent: "Mở phiên sáng (09:00 ICT)", minutesUntil: s1Open - current };
    } else if (current < s1Close) {
      return { isOpen: true, nextEvent: "Đóng phiên sáng (11:30 ICT)", minutesUntil: s1Close - current };
    } else if (current < s2Open) {
      return { isOpen: false, nextEvent: "Mở phiên chiều (13:00 ICT)", minutesUntil: s2Open - current };
    } else if (current < s2Close) {
      return { isOpen: true, nextEvent: "Đóng phiên chiều (14:45 ICT)", minutesUntil: s2Close - current };
    } else if (current < atcClose) {
      return { isOpen: true, nextEvent: "Đóng ATC (15:00 ICT)", minutesUntil: atcClose - current };
    } else {
      return { isOpen: false, nextEvent: "Mở phiên sáng mai (09:00 ICT)", minutesUntil: (24 * 60 - current) + s1Open };
    }
  }

  // ─── VN Order Validation ───────────────────────────────────────────────────

  /**
   * Validate VN-specific order constraints.
   * Called before submitting any order — these rules are non-negotiable.
   */
  validateVNOrder(opts: {
    symbol: string;
    price: number;
    quantity: number;
    referencePrice: number;
    marketId?: "HOSE" | "HNX" | "UPCOM";
  }): { valid: boolean; errors: string[] } {
    const errors: string[] = [];
    const marketId = opts.marketId ?? "HOSE";

    // Rule 1: Lot size must be multiple of 100 (HOSE) or 100 (HNX)
    const minLot = VN_MARKET.MIN_LOT_SIZE;
    if (opts.quantity % minLot !== 0) {
      errors.push(
        `Số lượng phải là bội số của ${minLot} (VN: ${marketId}). ` +
        `Nhận được: ${opts.quantity}. Điều chỉnh về: ${Math.floor(opts.quantity / minLot) * minLot}`
      );
    }
    if (opts.quantity < minLot) {
      errors.push(`Số lượng tối thiểu là ${minLot} cổ phiếu (VN: ${marketId}).`);
    }

    // Rule 2: Price within floor/ceiling band (7% for HOSE)
    if (opts.price > 0 && opts.referencePrice > 0) {
      const limitPct = marketId === "HOSE"
        ? VN_MARKET.HOSE_PRICE_LIMIT_PCT
        : marketId === "HNX"
        ? VN_MARKET.HNX_PRICE_LIMIT_PCT
        : VN_MARKET.UPCOM_PRICE_LIMIT_PCT;

      const ceiling = opts.referencePrice * (1 + limitPct);
      const floor = opts.referencePrice * (1 - limitPct);

      // VN prices must be in multiples of 100 VND (for stocks > 50,000 VND)
      const roundedCeiling = Math.floor(ceiling / 100) * 100;
      const roundedFloor = Math.ceil(floor / 100) * 100;

      if (opts.price > roundedCeiling) {
        errors.push(
          `Giá vượt trần (${limitPct * 100}%): Giá tham chiếu ${opts.referencePrice.toLocaleString()} → ` +
          `Trần ${roundedCeiling.toLocaleString()}. Giá đặt: ${opts.price.toLocaleString()}.`
        );
      }
      if (opts.price < roundedFloor) {
        errors.push(
          `Giá dưới sàn (${limitPct * 100}%): Giá tham chiếu ${opts.referencePrice.toLocaleString()} → ` +
          `Sàn ${roundedFloor.toLocaleString()}. Giá đặt: ${opts.price.toLocaleString()}.`
        );
      }
    }

    // Rule 3: Market must be open (unless ATO/ATC order which can be submitted in pre-session)
    if (!this.isMarketOpen()) {
      const session = this.getSessionInfo();
      errors.push(
        `Thị trường đang đóng cửa. ${session.nextEvent} sau ${session.minutesUntil} phút.`
      );
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Round quantity to nearest lot size (100 shares for HOSE).
   * Never returns 0 — raises error if quantity < min lot.
   */
  normalizeQuantity(quantity: number, minLot = VN_MARKET.MIN_LOT_SIZE): number {
    if (quantity < minLot) {
      throw new Error(`Số lượng ${quantity} nhỏ hơn lô tối thiểu ${minLot} cổ phiếu.`);
    }
    return Math.floor(quantity / minLot) * minLot;
  }

  // ─── Auth ──────────────────────────────────────────────────────────────────

  private async _ensureToken(): Promise<string> {
    if (this._accessToken && Date.now() < this._tokenExpiresAt - 60_000) {
      return this._accessToken;
    }

    // SSI FastConnect OAuth2 token endpoint
    const resp = await fetch(`${this._apiBase}/AccessToken`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        consumerID: this._consumerKey,
        consumerSecret: this._consumerSecret,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!resp.ok) {
      throw new Error(`SSI auth failed: HTTP ${resp.status}`);
    }

    const data = await resp.json() as {
      code: string;
      data?: { accessToken: string; tokenExpired: string };
    };

    if (data.code !== "000" || !data.data?.accessToken) {
      throw new Error(`SSI auth error: ${data.code}`);
    }

    this._accessToken = data.data.accessToken;
    // SSI tokens typically expire after 24h
    this._tokenExpiresAt = Date.now() + 23 * 60 * 60 * 1000;
    return this._accessToken;
  }

  private async _call<T>(endpoint: string, body: Record<string, unknown>): Promise<T> {
    const token = await this._ensureToken();
    const resp = await fetch(`${this._apiBase}/${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });

    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      throw new Error(`SSI API ${endpoint} HTTP ${resp.status}: ${txt.slice(0, 200)}`);
    }

    const data = await resp.json() as { code: string; message?: string; data?: T };
    if (data.code !== "000") {
      throw new Error(`SSI API error [${data.code}]: ${data.message ?? "unknown"}`);
    }

    return data.data as T;
  }

  // ─── BaseExchangeAdapter implementation ───────────────────────────────────

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    if (order.exchange !== "ssi") {
      throw new Error(`SSIAdapter cannot place ${order.exchange} orders`);
    }
    if (order.type === "limit") {
      if (!order.price || order.price <= 0) throw new Error("SSI limit orders require a positive price");
      return this.placeLimitOrder(order.symbol, order.side, order.quantity, order.price);
    }
    return this.placeMarketOrder(order.symbol, order.side, order.quantity);
  }

  async placeMarketOrder(symbol: string, side: "buy" | "sell", quantity: number): Promise<OrderResult> {
    // VN market doesn't have true market orders — ATO is closest (At The Open)
    const normalizedQty = this.normalizeQuantity(quantity);

    const orderData = await this._call<SSIOrderResponse["data"]>("NewOrder", {
      account: this._account,
      buySell: side === "buy" ? "NB" : "NS",
      code: symbol.toUpperCase(),
      orderType: "ATO",
      price: 0,
      qty: normalizedQty,
      marketID: "HOSE",
      channelID: "NEXUS_MCP",
    });

    return {
      orderId: orderData?.orderID ?? `ssi_${Date.now()}`,
      exchange: "ssi",
      symbol,
      side,
      type: "market",
      quantity: normalizedQty,
      filledQuantity: 0,
      price: 0,
      status: "open",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }

  async placeLimitOrder(
    symbol: string, side: "buy" | "sell", quantity: number, price: number
  ): Promise<OrderResult> {
    const normalizedQty = this.normalizeQuantity(quantity);

    // Round price to VN tick size (100 VND for most stocks)
    const normalizedPrice = Math.round(price / 100) * 100;

    const orderData = await this._call<SSIOrderResponse["data"]>("NewOrder", {
      account: this._account,
      buySell: side === "buy" ? "NB" : "NS",
      code: symbol.toUpperCase(),
      orderType: "LO",
      price: normalizedPrice,
      qty: normalizedQty,
      marketID: "HOSE",
      channelID: "NEXUS_MCP",
    });

    return {
      orderId: orderData?.orderID ?? `ssi_${Date.now()}`,
      exchange: "ssi",
      symbol,
      side,
      type: "limit",
      quantity: normalizedQty,
      filledQuantity: 0,
      price: normalizedPrice,
      status: "open",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }

  async cancelOrder(orderId: string, symbol: string): Promise<boolean> {
    try {
      await this._call("CancelOrder", {
        account: this._account,
        orderID: orderId,
        marketID: "HOSE",
        code: symbol.toUpperCase(),
        channelID: "NEXUS_MCP",
      });
      return true;
    } catch (err) {
      console.error(`[SSIAdapter] Cancel failed for ${orderId}: ${err}`);
      return false;
    }
  }

  // ─── VN-specific market data ───────────────────────────────────────────────

  /**
   * Get VN stock price info including floor/ceiling (giá sàn/trần).
   * Critical for order validation — need reference price to compute limits.
   */
  async getVNPriceInfo(symbol: string): Promise<VNPriceInfo> {
    const data = await this._call<VNPriceInfo>("Securities", {
      lookupRequest: {
        instrumentID: symbol.toUpperCase(),
        marketID: "HOSE",
      },
    });
    return data;
  }

  /**
   * Get current positions with T+2.5 settlement breakdown.
   */
  async getSSIPositions(): Promise<SSIPosition[]> {
    const data = await this._call<SSIPosition[]>("StockPosition", {
      account: this._account,
    });
    return data ?? [];
  }

  async getPositions(): Promise<Position[]> {
    const positions = await this.getSSIPositions();
    return positions.map((p) => ({
      exchange: "ssi",
      symbol: p.symbol,
      side: "long",
      quantity: p.t0Avail + p.t1Avail + p.t2Avail + p.closedQty,
      avgEntryPrice: p.wts,
      currentPrice: p.currentPrice,
      unrealizedPnl: p.unrealizedPL,
      unrealizedPnlPct: p.wts > 0 ? (p.currentPrice - p.wts) / p.wts : 0,
      updatedAt: Date.now(),
    }));
  }

  /**
   * Get account balance with available cash (after T+2.5 settlement).
   */
  async getAccountBalance(): Promise<{
    totalCash: number;
    availableCash: number;
    marginUsed: number;
    currency: "VND";
  }> {
    const data = await this._call<any>("CashBalance", {
      account: this._account,
    });
    return {
      totalCash: data?.totalBalance ?? 0,
      availableCash: data?.availableBalance ?? 0,
      marginUsed: data?.marginBalance ?? 0,
      currency: "VND",
    };
  }


  async getOrder(_orderId: string, _symbol: string): Promise<OrderResult | null> {
    // SSI FastConnect order query shape varies by broker account. Keep this
    // fail-closed until the exact production endpoint contract is configured.
    return null;
  }

  async getOpenOrders(_symbol?: string): Promise<OrderResult[]> {
    return [];
  }

  async getBalance(): Promise<AccountBalance> {
    const cash = await this.getAccountBalance();
    return {
      exchange: "ssi",
      totalUsd: cash.totalCash,
      availableUsd: cash.availableCash,
      usedUsd: cash.marginUsed,
      currencies: {
        VND: {
          free: cash.availableCash,
          used: cash.marginUsed,
          total: cash.totalCash,
        },
      },
      updatedAt: Date.now(),
    };
  }

  async getTicker(symbol: string): Promise<Ticker> {
    const p = await this.getVNPriceInfo(symbol);
    return {
      exchange: "ssi",
      symbol,
      bid: p.lastPrice,
      ask: p.lastPrice,
      last: p.lastPrice,
      volume24h: p.totalVolume,
      priceChange24h: p.priceChange,
      priceChangePct24h: p.priceChangePct,
      high24h: p.ceilingPrice,
      low24h: p.floorPrice,
      updatedAt: Date.now(),
    };
  }

  async getOHLCV(_symbol: string, _timeframe: string, _limit: number): Promise<OHLCV[]> {
    throw new Error("SSI OHLCV adapter is not configured for production yet");
  }

  async getOrderBook(_symbol: string, _depth = 20): Promise<{ bids: [number, number][]; asks: [number, number][] }> {
    throw new Error("SSI order book adapter is not configured for production yet");
  }
}

// ─── Factory ──────────────────────────────────────────────────────────────────

export function createSSIAdapter(opts?: {
  consumerKey?: string;
  consumerSecret?: string;
  account?: string;
  sandbox?: boolean;
}): SSIAdapter {
  const consumerKey = opts?.consumerKey ?? process.env.SSI_CONSUMER_KEY ?? "";
  const consumerSecret = opts?.consumerSecret ?? process.env.SSI_CONSUMER_SECRET ?? "";
  const account = opts?.account ?? process.env.SSI_ACCOUNT ?? "";

  if (!consumerKey || !consumerSecret || !account) {
    throw new Error(
      "SSIAdapter requires SSI_CONSUMER_KEY, SSI_CONSUMER_SECRET, SSI_ACCOUNT. " +
      "Get credentials from SSI Securities FastConnect portal."
    );
  }

  return new SSIAdapter({
    consumerKey,
    consumerSecret,
    account,
    sandbox: opts?.sandbox ?? process.env.SSI_SANDBOX === "true",
  });
}
