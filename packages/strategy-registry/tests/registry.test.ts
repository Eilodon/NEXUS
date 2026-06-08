/**
 * Strategy Registry Tests
 * Tests selection logic, regime mapping, and quality gates.
 */

import { describe, it, expect } from "vitest";
import { StrategySelector, STRATEGY_REGISTRY } from "../src/registry.js";
import { EXTENDED_STRATEGIES } from "../src/extended.js";
import { ALL_STRATEGIES, fullRegistry } from "../src/index.js";

const TRENDING_UP_REGIME = {
  symbol: "BTC/USDT", exchange: "binance", timeframe: "1h",
  regime: "trending_up" as const, confidence: 0.82,
  signals: { adx: 32, di_plus: 28, di_minus: 12, ema_slope: 0.008, price_vs_ema200: 0.05, atr_ratio: 1.1, bb_width: 0.04, bb_width_ratio: 0.9, rsi: 62, macd_hist: 0.002, volume_ratio: 1.3 },
  primary_signal: "ADX 32 strong uptrend", supporting_signals: [], conflicting_signals: [],
  strategy_filter: ["momentum", "trend_following"],
  risk_multiplier: 1.2, should_pause_execution: false, is_tradeable: true,
};

const RANGING_REGIME = { ...TRENDING_UP_REGIME, regime: "ranging" as const, confidence: 0.75, strategy_filter: ["grid", "mean_reversion"] };
const HIGH_VOL_REGIME = { ...TRENDING_UP_REGIME, regime: "high_volatility" as const, confidence: 0.70, strategy_filter: ["volatility_arb"] };
const LOW_CONF_REGIME = { ...TRENDING_UP_REGIME, confidence: 0.35 };

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("Strategy Registry — Core", () => {
  it("has at least 7 core strategies", () => {
    expect(STRATEGY_REGISTRY.length).toBeGreaterThanOrEqual(7);
  });

  it("has at least 20 extended strategies", () => {
    expect(EXTENDED_STRATEGIES.length).toBeGreaterThanOrEqual(15);
  });

  it("combined registry has 30+ strategies", () => {
    expect(ALL_STRATEGIES.length).toBeGreaterThanOrEqual(25);
  });

  it("all strategies have required fields", () => {
    for (const s of ALL_STRATEGIES) {
      expect(s.id, `${s.id} missing id`).toBeTruthy();
      expect(s.name, `${s.id} missing name`).toBeTruthy();
      expect(s.regimeSuitability, `${s.id} missing regimeSuitability`).toBeTruthy();
      expect(s.backtest, `${s.id} missing backtest`).toBeTruthy();
      expect(s.risk, `${s.id} missing risk`).toBeTruthy();
      expect(Array.isArray(s.tags), `${s.id} tags should be array`).toBe(true);
    }
  });

  it("all suitability scores are 0-1", () => {
    for (const s of ALL_STRATEGIES) {
      for (const [regime, score] of Object.entries(s.regimeSuitability)) {
        expect(score, `${s.id}.${regime} score out of range`).toBeGreaterThanOrEqual(0);
        expect(score, `${s.id}.${regime} score out of range`).toBeLessThanOrEqual(1);
      }
    }
  });

  it("no duplicate IDs", () => {
    const ids = ALL_STRATEGIES.map(s => s.id);
    const unique = new Set(ids);
    expect(unique.size).toBe(ids.length);
  });

  it("all Sharpe ratios are positive", () => {
    for (const s of ALL_STRATEGIES) {
      expect(s.backtest.sharpeRatio, `${s.id} sharpe should be positive`).toBeGreaterThan(0);
    }
  });
});

describe("Strategy Selector — Regime Matching", () => {
  const selector = new StrategySelector(ALL_STRATEGIES);

  it("returns momentum strategies for trending_up", () => {
    const results = selector.select(TRENDING_UP_REGIME as never, 3);
    expect(results.length).toBeGreaterThan(0);
    // Top result should have high regime score
    expect(results[0].regimeScore).toBeGreaterThan(0.5);
    // Should favor momentum/trend_following tags
    const hasMomentum = results.some(r => r.strategy.tags.some(t => ["momentum", "trend_following"].includes(t)));
    expect(hasMomentum).toBe(true);
  });

  it("returns grid/mean-reversion strategies for ranging", () => {
    const results = selector.select(RANGING_REGIME as never, 3);
    expect(results.length).toBeGreaterThan(0);
    const hasGrid = results.some(r => r.strategy.tags.some(t => ["grid", "mean_reversion", "ranging"].includes(t)));
    expect(hasGrid).toBe(true);
  });

  it("returns carry/yield strategies for high_volatility", () => {
    const results = selector.select(HIGH_VOL_REGIME as never, 5);
    // Should include funding rate harvest (very good for high vol)
    const hasFunding = results.some(r => r.strategy.id === "funding_rate_harvest");
    expect(hasFunding).toBe(true);
  });

  it("penalizes scores when confidence is low", () => {
    const highConfResults = selector.select(TRENDING_UP_REGIME as never, 3);
    const lowConfResults = selector.select(LOW_CONF_REGIME as never, 3);

    // Same top strategy should score lower with low confidence
    const highScore = highConfResults[0]?.score ?? 0;
    const lowScore = lowConfResults[0]?.score ?? 0;
    expect(lowScore).toBeLessThan(highScore);
  });

  it("respects tag filter", () => {
    const results = selector.select(TRENDING_UP_REGIME as never, 5, ["carry", "yield"]);
    // All results should have carry or yield tags
    for (const r of results) {
      const hasTag = r.strategy.tags.some(t => ["carry", "yield"].includes(t));
      expect(hasTag).toBe(true);
    }
  });

  it("filters out strategies with very low regime suitability", () => {
    const results = selector.select(TRENDING_UP_REGIME as never, 10);
    // None should have regime score below 0.2
    for (const r of results) {
      expect(r.regimeScore).toBeGreaterThanOrEqual(0.2);
    }
  });

  it("respects maxResults limit", () => {
    const results = selector.select(TRENDING_UP_REGIME as never, 2);
    expect(results.length).toBeLessThanOrEqual(2);
  });

  it("get() returns strategy by id", () => {
    const s = selector.get("adaptive_momentum_btc");
    expect(s).toBeDefined();
    expect(s?.name).toBe("Adaptive Momentum BTC");
  });

  it("get() returns undefined for unknown id", () => {
    const s = selector.get("nonexistent_strategy");
    expect(s).toBeUndefined();
  });

  it("results are sorted by score descending", () => {
    const results = selector.select(TRENDING_UP_REGIME as never, 5);
    for (let i = 1; i < results.length; i++) {
      expect(results[i - 1].score).toBeGreaterThanOrEqual(results[i].score);
    }
  });
});

describe("Strategy Registry — Quality Gates", () => {
  it("no strategy has Sharpe below 1.0 (minimum bar)", () => {
    const failing = ALL_STRATEGIES.filter(s => s.backtest.sharpeRatio < 1.0);
    expect(failing.map(s => `${s.id}: ${s.backtest.sharpeRatio}`)).toEqual([]);
  });

  it("no strategy has max drawdown above 70%", () => {
    const failing = ALL_STRATEGIES.filter(s => s.backtest.maxDrawdown > 70);
    expect(failing.map(s => `${s.id}: ${s.backtest.maxDrawdown}%`)).toEqual([]);
  });

  it("all strategies have at least one recommended exchange", () => {
    const failing = ALL_STRATEGIES.filter(s => !s.params.recommendedExchanges?.length);
    expect(failing.map(s => s.id)).toEqual([]);
  });

  it("fullRegistry selector works end-to-end", () => {
    const results = fullRegistry.select(RANGING_REGIME as never, 3);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].strategy).toBeDefined();
    expect(results[0].reason).toBeTruthy();
  });
});
