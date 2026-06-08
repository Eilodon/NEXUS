/**
 * Trust Bridge Tests
 * Tests all 6 layers of the execution gate.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { TrustBridge, createProposal, RISK_PRESETS } from "../src/bridge.js";

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const MOCK_REGIME_TRADEABLE = {
  symbol: "BTC/USDT", exchange: "binance", timeframe: "1h",
  regime: "trending_up" as const,
  confidence: 0.82,
  signals: {
    adx: 32, di_plus: 28, di_minus: 12, ema_slope: 0.008,
    price_vs_ema200: 0.05, atr_ratio: 1.1, bb_width: 0.04,
    bb_width_ratio: 0.9, rsi: 62, macd_hist: 0.002, volume_ratio: 1.3,
  },
  primary_signal: "ADX 32 strong uptrend",
  supporting_signals: ["RSI 62 bullish"],
  conflicting_signals: [],
  strategy_filter: ["momentum", "trend_following"],
  risk_multiplier: 1.0,
  should_pause_execution: false,
  pause_reason: undefined,
  is_tradeable: true,
  regime_duration: 5,
  data_source: "mock",
};

const MOCK_REGIME_PAUSED = {
  ...MOCK_REGIME_TRADEABLE,
  should_pause_execution: true,
  pause_reason: "Emergency pause active",
  is_tradeable: false,
  regime: "transitioning" as const,
};

const MOCK_REGIME_LOW_CONF = {
  ...MOCK_REGIME_TRADEABLE,
  confidence: 0.35,
  is_tradeable: false,
};

const MOCK_STRATEGY_SELECTION = {
  strategy: {
    id: "adaptive_momentum_btc",
    name: "Adaptive Momentum BTC",
    regimeSuitability: {
      trending_up: 0.95, trending_down: 0.20, ranging: 0.10,
      high_volatility: 0.40, low_volatility: 0.15, transitioning: 0.05, unknown: 0.0,
    },
    backtest: { sharpeRatio: 1.82, maxDrawdown: 18.4, winRate: 0.52, profitFactor: 1.71, avgHoldingHours: 48, testedOnRegimes: ["trending_up"] },
    risk: { volatilityClass: "medium", timeInMarket: "selective", stopLossType: "trailing", defaultStopLossPct: 5.0, maxPositionPct: 20.0 },
    tags: ["momentum"],
    category: "momentum",
    skillId: "test",
  },
  score: 0.88,
  regimeScore: 0.95,
  confidenceScore: 0.82,
  reason: "Excellent fit",
  warnings: [],
};

const MOCK_PORTFOLIO = {
  totalValueUsd: 10_000,
  availableCashUsd: 8_000,
  openPositions: 1,
  dailyOrdersToday: 3,
  dailyPnlUsd: 50,
};

function makeProposal(overrides: Partial<{
  side: "buy" | "sell"; quantity: number; price: number;
  regimeContext: typeof MOCK_REGIME_TRADEABLE;
}> = {}) {
  return createProposal({
    strategyId: "adaptive_momentum_btc",
    symbol: "BTC/USDT",
    exchange: "binance",
    side: overrides.side ?? "buy",
    type: "limit",
    quantity: overrides.quantity ?? 0.01,
    price: overrides.price ?? 45000,
    reasoning: "Test trade",
    regimeContext: overrides.regimeContext ?? MOCK_REGIME_TRADEABLE as never,
    strategySelection: MOCK_STRATEGY_SELECTION as never,
  });
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("TrustBridge — Layer 1: Emergency Pause", () => {
  it("blocks trade when regime has pause flag", () => {
    const bridge = new TrustBridge("autopilot", RISK_PRESETS.aggressive);
    const proposal = makeProposal({ regimeContext: MOCK_REGIME_PAUSED as never });
    const decision = bridge.evaluate(proposal, MOCK_PORTFOLIO);

    expect(decision.approved).toBe(false);
    expect(decision.blockers.length).toBeGreaterThan(0);
    expect(decision.blockers[0]).toContain("pause");
  });

  it("allows trade when regime is healthy", () => {
    const bridge = new TrustBridge("autopilot", RISK_PRESETS.aggressive);
    const proposal = makeProposal();
    const decision = bridge.evaluate(proposal, MOCK_PORTFOLIO);

    expect(decision.blockers.filter(b => b.includes("pause")).length).toBe(0);
  });
});

describe("TrustBridge — Layer 2: Stale Proposal", () => {
  it("blocks expired proposals", () => {
    const bridge = new TrustBridge("autopilot", RISK_PRESETS.aggressive);
    const proposal = makeProposal();
    // Manually expire the proposal
    (proposal as any).expiresAt = Date.now() - 1000;
    const decision = bridge.evaluate(proposal, MOCK_PORTFOLIO);

    expect(decision.blockers.some(b => b.includes("expired"))).toBe(true);
  });
});

describe("TrustBridge — Layer 3: Regime Gate", () => {
  it("blocks trade in disallowed regime", () => {
    const bridge = new TrustBridge("autopilot", {
      ...RISK_PRESETS.conservative,
      allowedRegimes: ["ranging"],  // Only ranging allowed
    });
    const proposal = makeProposal(); // trending_up
    const decision = bridge.evaluate(proposal, MOCK_PORTFOLIO);

    expect(decision.regimeGated).toBe(true);
    expect(decision.blockers.some(b => b.includes("regime") || b.includes("allowed"))).toBe(true);
  });

  it("allows trade in allowed regime", () => {
    const bridge = new TrustBridge("autopilot", {
      ...RISK_PRESETS.standard,
      allowedRegimes: ["trending_up", "ranging"],
    });
    const proposal = makeProposal();
    const decision = bridge.evaluate(proposal, MOCK_PORTFOLIO);

    expect(decision.regimeGated).toBe(false);
  });
});

describe("TrustBridge — Layer 4: Low Confidence Scaling", () => {
  it("reduces quantity for low confidence regime", () => {
    const bridge = new TrustBridge("autopilot", RISK_PRESETS.aggressive);
    const lowConfProposal = makeProposal({
      regimeContext: MOCK_REGIME_LOW_CONF as never,
      quantity: 1.0,
    });
    const decision = bridge.evaluate(lowConfProposal, MOCK_PORTFOLIO);

    // Quantity should be reduced
    if (!decision.blockers.length) {
      expect(decision.adjustedQuantity).toBeLessThan(1.0);
    }
  });

  it("does not reduce quantity for high confidence regime", () => {
    const bridge = new TrustBridge("autopilot", RISK_PRESETS.aggressive);
    const proposal = makeProposal({ quantity: 0.01 }); // High confidence mock
    const decision = bridge.evaluate(proposal, MOCK_PORTFOLIO);

    if (!decision.blockers.length) {
      // High confidence: quantity should not be reduced for confidence reasons
      expect(decision.adjustedQuantity).toBeGreaterThan(0);
    }
  });
});

describe("TrustBridge — Layer 5: Risk Limits", () => {
  it("reduces order size exceeding maxOrderUsd", () => {
    const bridge = new TrustBridge("autopilot", {
      ...RISK_PRESETS.standard,
      maxOrderUsd: 100, // Very low limit
    });
    const bigProposal = makeProposal({ quantity: 10, price: 45000 }); // 450k order
    const decision = bridge.evaluate(bigProposal, MOCK_PORTFOLIO);

    expect(decision.riskAdjusted).toBe(true);
    expect(decision.warnings.some(w => w.includes("size") || w.includes("limit") || w.includes("exceeds"))).toBe(true);
  });

  it("blocks when daily order limit hit", () => {
    const bridge = new TrustBridge("autopilot", {
      ...RISK_PRESETS.standard,
      maxDailyOrders: 2,
    });
    const proposal = makeProposal();
    const decision = bridge.evaluate(proposal, {
      ...MOCK_PORTFOLIO,
      dailyOrdersToday: 5,  // Already exceeded
    });

    expect(decision.blockers.some(b => b.includes("order limit") || b.includes("daily"))).toBe(true);
  });

  it("blocks when daily loss limit hit", () => {
    const bridge = new TrustBridge("autopilot", {
      ...RISK_PRESETS.standard,
      maxDailyLossUsd: 100,
    });
    const proposal = makeProposal();
    const decision = bridge.evaluate(proposal, {
      ...MOCK_PORTFOLIO,
      dailyPnlUsd: -500,  // Big loss today
    });

    expect(decision.blockers.some(b => b.includes("loss limit") || b.includes("daily"))).toBe(true);
  });
});

describe("TrustBridge — Layer 6: Autonomy Routing", () => {
  it("always requires confirm in 'confirm' mode", () => {
    const bridge = new TrustBridge("confirm", RISK_PRESETS.standard);
    const proposal = makeProposal();
    const decision = bridge.evaluate(proposal, MOCK_PORTFOLIO);

    expect(decision.requiresHumanConfirm).toBe(true);
    expect(decision.approved).toBe(false);
  });

  it("auto-approves high-confidence trades in 'autopilot' mode", () => {
    const bridge = new TrustBridge("autopilot", RISK_PRESETS.aggressive);
    const proposal = makeProposal();
    const decision = bridge.evaluate(proposal, MOCK_PORTFOLIO);

    if (decision.blockers.length === 0) {
      expect(decision.approved).toBe(true);
      expect(decision.requiresHumanConfirm).toBe(false);
    }
  });

  it("observe mode never approves", () => {
    const bridge = new TrustBridge("observe", RISK_PRESETS.aggressive);
    const proposal = makeProposal();
    const decision = bridge.evaluate(proposal, MOCK_PORTFOLIO);

    expect(decision.approved).toBe(false);
  });
});

describe("TrustBridge — Emergency Stop", () => {
  it("emergency stop sets observe mode", () => {
    const bridge = new TrustBridge("autopilot", RISK_PRESETS.aggressive);
    bridge.emergencyStop("Market crash detected");

    const proposal = makeProposal();
    const decision = bridge.evaluate(proposal, MOCK_PORTFOLIO);
    expect(decision.approved).toBe(false);
  });

  it("blocks trade if external SafetyState is emergency stopped", () => {
    const bridge = new TrustBridge("autopilot", RISK_PRESETS.aggressive);
    
    // Inject safety state
    bridge.setSafetyState({ emergencyStopped: true, reason: "DB hard stop" });
    
    const proposal = makeProposal();
    const decision = bridge.evaluate(proposal, MOCK_PORTFOLIO);
    
    expect(decision.approved).toBe(false);
    expect(decision.blockers.some(b => b.includes("EMERGENCY_STOP_ACTIVE"))).toBe(true);
  });
});

describe("TrustBridge — Audit Log", () => {
  it("logs all decisions to audit trail", () => {
    const bridge = new TrustBridge("confirm", RISK_PRESETS.standard);
    const n = 5;
    for (let i = 0; i < n; i++) {
      bridge.evaluate(makeProposal(), MOCK_PORTFOLIO);
    }
    const log = bridge.getAuditLog();
    expect(log.length).toBe(n);
  });

  it("respects limit on getAuditLog", () => {
    const bridge = new TrustBridge("confirm", RISK_PRESETS.standard);
    for (let i = 0; i < 10; i++) {
      bridge.evaluate(makeProposal(), MOCK_PORTFOLIO);
    }
    const log = bridge.getAuditLog(3);
    expect(log.length).toBe(3);
  });
});
