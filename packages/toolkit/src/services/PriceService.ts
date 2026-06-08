/**
 * NEXUS PriceService — Multi-source Price Oracle
 * ================================================
 * Ported from Fortuna Sprint 5.
 *
 * 6-source cascade with 60s TTL cache:
 *   L1: Internal cache (60s TTL)
 *   L2: Exchange adapter (connected exchange)
 *   L3: CoinGecko REST (free, no key)
 *   L4: Binance public REST (no auth)
 *   L5: Stale cache (up to 5 min)
 *   L6: Pyth Network Hermes (decentralized oracle)
 *
 * Sanity cap: $10M max — blocks NaN/Infinity from oracle bugs.
 */

export interface PriceResult {
  price: number;
  source: string;
  fetchedAt: number;
  stale?: boolean;
}

interface CacheEntry { price: number; source: string; fetchedAt: number; }

const PRICE_CACHE = new Map<string, CacheEntry>();
const CACHE_TTL_MS  = 60_000;
const STALE_TTL_MS  = 5 * 60_000;
const MAX_SANE_PRICE = 10_000_000;

function norm(sym: string) { return sym.replace("/", "").toLowerCase(); }

function getCached(sym: string, allowStale = false): PriceResult | null {
  const e = PRICE_CACHE.get(norm(sym));
  if (!e) return null;
  const age = Date.now() - e.fetchedAt;
  if (age <= CACHE_TTL_MS) return { ...e, stale: false };
  if (allowStale && age <= STALE_TTL_MS) return { ...e, stale: true };
  return null;
}

function setCache(sym: string, price: number, source: string): PriceResult {
  const entry = { price, source, fetchedAt: Date.now() };
  PRICE_CACHE.set(norm(sym), entry);
  return { ...entry, stale: false };
}

function toCoingeckoId(sym: string): string | null {
  const MAP: Record<string, string> = {
    btc: "bitcoin", eth: "ethereum", bnb: "binancecoin",
    sol: "solana", ada: "cardano", dot: "polkadot",
    avax: "avalanche-2", matic: "matic-network", link: "chainlink",
    uni: "uniswap", aave: "aave",
  };
  const base = norm(sym).replace(/usdt$|usd$|busd$|usdc$/, "");
  return MAP[base] ?? null;
}

function toPythId(sym: string): string | null {
  const MAP: Record<string, string> = {
    btcusdt: "Crypto.BTC/USD", ethusdt: "Crypto.ETH/USD",
    btcusd: "Crypto.BTC/USD", ethusd: "Crypto.ETH/USD",
    bnbusdt: "Crypto.BNB/USD", solusdt: "Crypto.SOL/USD",
    adausdt: "Crypto.ADA/USD", avaxusdt: "Crypto.AVAX/USD",
  };
  return MAP[norm(sym)] ?? null;
}

async function safePrice(price: number): Promise<number | null> {
  return price > 0 && price < MAX_SANE_PRICE && isFinite(price) ? price : null;
}

async function fromCoinGecko(sym: string): Promise<number | null> {
  const id = toCoingeckoId(sym);
  if (!id) return null;
  try {
    const r = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`, { signal: AbortSignal.timeout(5_000) });
    if (!r.ok) return null;
    const d = await r.json() as Record<string, { usd?: number }>;
    return safePrice(d[id]?.usd ?? 0);
  } catch { return null; }
}

async function fromBinancePublic(sym: string): Promise<number | null> {
  const upper = norm(sym).toUpperCase();
  const pairs = [upper.endsWith("USDT") ? upper : `${upper}USDT`, `${upper.replace(/USDT$/, "")}USDC`];
  for (const pair of pairs) {
    try {
      const r = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${pair}`, { signal: AbortSignal.timeout(4_000) });
      if (!r.ok) continue;
      const d = await r.json() as { price: string };
      const p = parseFloat(d.price);
      if (p > 0 && p < MAX_SANE_PRICE) return p;
    } catch { continue; }
  }
  return null;
}

async function fromPyth(sym: string): Promise<number | null> {
  const id = toPythId(sym);
  if (!id) return null;
  try {
    const r = await fetch(`https://hermes.pyth.network/v2/updates/price/latest?ids[]=${encodeURIComponent(id)}&parsed=true`, { signal: AbortSignal.timeout(5_000) });
    if (!r.ok) return null;
    const d = await r.json() as { parsed?: Array<{ price?: { price: string; expo: number } }> };
    const p = d.parsed?.[0]?.price;
    if (!p) return null;
    const price = parseFloat(p.price) * Math.pow(10, p.expo);
    return safePrice(price);
  } catch { return null; }
}

export interface PriceServiceOptions {
  getAdapter?: () => Promise<{ getMarketData?: (s: string) => Promise<{ price: number }> } | null>;
}

export async function getPrice(symbol: string, opts: PriceServiceOptions = {}): Promise<PriceResult> {
  // L1: Fresh cache
  const cached = getCached(symbol);
  if (cached) return cached;

  // L2: Exchange adapter
  if (opts.getAdapter) {
    try {
      const a = await opts.getAdapter();
      if (a?.getMarketData) {
        const d = await a.getMarketData(symbol);
        if (d.price > 0 && d.price < MAX_SANE_PRICE) return setCache(symbol, d.price, "exchange_adapter");
      }
    } catch { /* fallthrough */ }
  }

  // L3: CoinGecko
  const cg = await fromCoinGecko(symbol);
  if (cg) return setCache(symbol, cg, "coingecko");

  // L4: Binance public
  const bn = await fromBinancePublic(symbol);
  if (bn) return setCache(symbol, bn, "binance_public");

  // L5: Stale cache
  const stale = getCached(symbol, true);
  if (stale) return stale;

  // L6: Pyth
  const pyth = await fromPyth(symbol);
  if (pyth) return setCache(symbol, pyth, "pyth_hermes");

  throw new Error(`PriceService: no price available for '${symbol}' from any of 6 sources.`);
}

export async function estimateOrderValueUsd(
  symbol: string, quantity: number, opts: PriceServiceOptions = {}
): Promise<{ valueUsd: number; priceSource: string; priceStale: boolean }> {
  const r = await getPrice(symbol, opts);
  return { valueUsd: r.price * quantity, priceSource: r.source, priceStale: r.stale ?? false };
}

export function invalidatePriceCache(symbol: string): void {
  PRICE_CACHE.delete(norm(symbol));
}
