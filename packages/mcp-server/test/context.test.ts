import { expect, test, describe, it, vi, afterEach } from "vitest";
import { RequestContext, AuthRegistry, initDatabase } from "@nexus/toolkit";
import { TradingPipeline } from "@nexus/trust-bridge";

test("RequestContext instantiation", () => {
  const ctx = new RequestContext({ requestId: "1", tenantId: "t1", keyId: "k1", actor: "human", scope: "trade", startedAt: Date.now() });
  expect(ctx.tenantId).toBe("t1");
});

// T1 — quotaManager wired into TradingPipeline
describe("TradingPipeline quota wiring", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("calls quotaManager.checkQuota and blocks when quota exceeded", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        regime: "trending_up", confidence: 0.8, risk_multiplier: 1.0, is_tradeable: true, should_pause_execution: false,
        selections: [{ strategy_id: "momentum", strategy_name: "Momentum", score: 0.9, regime_score: 0.9, confidence_score: 0.8, reason: "test", warnings: [], backtest: { sharpe_ratio: 1.5, max_drawdown: 0.1, win_rate: 0.6, profit_factor: 1.8, avg_holding_hours: 4 }, tags: [], risk: { volatility_class: "medium", stop_loss_type: "fixed", default_stop_loss_pct: 0.02, max_position_pct: 0.1 } }],
      }),
    }));
    const mockQuota = { checkQuota: vi.fn().mockResolvedValue({ allowed: false, used: 50, remaining: 0, resetAt: new Date() }) };
    const pipeline = new TradingPipeline({ regimeApiUrl: "http://mock-api", tenantId: "test-quota", quotaManager: mockQuota });
    const result = await pipeline.execute(
      { symbol: "BTC/USDT", exchange: "binance", side: "buy", type: "market", quantity: 0.01, reasoning: "test" },
      { totalValueUsd: 1000, availableCashUsd: 500, openPositions: 0, dailyOrdersToday: 50, dailyPnlUsd: 0 }
    );
    expect(mockQuota.checkQuota).toHaveBeenCalledWith("test-quota", expect.any(String));
    expect(result.error).toMatch(/quota/i);
  });
});

// T4 — verifyKey must reject expired keys
describe("AuthRegistry.verifyKey expires_at enforcement", () => {
  it("returns null for an expired key", () => {
    const db = initDatabase(":memory:");
    const registry = new AuthRegistry(db);
    registry.initTables();
    const { keyId, rawKey } = registry.createKey("tenant1", "actor", "read");
    // Set expires_at to 1000ms in the past
    db.prepare("UPDATE api_keys SET expires_at = ? WHERE key_id = ?").run(Date.now() - 1000, keyId);
    expect(registry.verifyKey(rawKey)).toBeNull();
  });

  it("accepts a key with no expires_at (null = never expires)", () => {
    const db = initDatabase(":memory:");
    const registry = new AuthRegistry(db);
    registry.initTables();
    const { rawKey } = registry.createKey("tenant1", "actor", "trade");
    expect(registry.verifyKey(rawKey)).not.toBeNull();
  });
});
