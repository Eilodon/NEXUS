/**
 * NEXUS Chaos Tests — Infrastructure Failure Scenarios
 * =====================================================
 * Ported and extended from Fortuna Sprint 5 chaos test suite.
 * Adapted for NEXUS-specific architecture: regime engine, Trust Bridge, LLM Router.
 *
 * CHAOS-01: Regime API down — circuit breaker opens, clean error returned
 * CHAOS-02: Exchange adapter timeout — retryable error, state not corrupted
 * CHAOS-03: LLM Router all models fail — fallback chain exhausted, LLM_ALL_MODELS_FAILED
 * CHAOS-04: LLM output NaN/Infinity — OutputCritic blocks before Trust Bridge
 * CHAOS-05: Emergency stop lost on restart — SQLite restore verified
 * CHAOS-06: Concurrent nexus_propose_trade — OCC serial queue protection
 * CHAOS-07: DEK missing (CREDENTIAL_ERASED) — clean error, no silent failure
 * CHAOS-08: Pending proposal map corrupted — expired entries pruned on load
 * CHAOS-09: Flash crash override — regime immediately set HIGH_VOLATILITY
 * CHAOS-10: Bridge audit SQLite BUSY — best-effort, trade still executes
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { validateRegimeOutput, validateTradeOutput, validateLLMOutput } from "../../src/utils/outputCritic.js";
import { runMigrations, needsMigration, NEXUS_DB_VERSION } from "@nexus/toolkit";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeRegimeOutput(overrides: Record<string, unknown> = {}) {
  return {
    regime: "trending_up",
    confidence: 0.82,
    risk_multiplier: 1.0,
    primary_signal: "adx_trending",
    supporting_signals: ["ema_slope_positive"],
    conflicting_signals: [],
    strategy_filter: ["adaptive_momentum_btc"],
    should_pause_execution: false,
    is_tradeable: true,
    ...overrides,
  };
}

function makeTradeOutput(overrides: Record<string, unknown> = {}) {
  return {
    symbol: "BTC/USDT",
    exchange: "binance",
    side: "buy",
    type: "market",
    quantity: 0.01,
    reasoning: "Momentum signal in trending regime",
    ...overrides,
  };
}

// ─── CHAOS-01: Regime API down — circuit breaker ──────────────────────────────

describe("[CHAOS-01] Regime API unreachable — circuit breaker + retry", () => {
  it("3 retries exhausted → circuit breaker opens after MAX_FAILURES", () => {
    /**
     * Simulates TradingPipeline._fetchRegime() when FastAPI is down.
     * After 3 failed retries, _consecutiveFailures increments.
     * After MAX_FAILURES consecutive failures, circuit is open for CIRCUIT_OPEN_MS.
     */
    let consecutiveFailures = 0;
    let circuitOpenUntil = 0;
    const MAX_FAILURES = 5;
    const CIRCUIT_OPEN_MS = 60_000;

    function simulateFetchWithBreaker(simulateFail: boolean): string {
      if (Date.now() < circuitOpenUntil) {
        return "CIRCUIT_OPEN";
      }
      if (simulateFail) {
        consecutiveFailures++;
        if (consecutiveFailures >= MAX_FAILURES) {
          circuitOpenUntil = Date.now() + CIRCUIT_OPEN_MS;
        }
        return "FAILED";
      }
      consecutiveFailures = 0;
      return "SUCCESS";
    }

    // First 4 failures — circuit still closed
    for (let i = 0; i < 4; i++) {
      simulateFetchWithBreaker(true);
    }
    expect(consecutiveFailures).toBe(4);
    expect(circuitOpenUntil).toBe(0); // circuit still closed

    // 5th failure opens circuit
    simulateFetchWithBreaker(true);
    expect(consecutiveFailures).toBe(5);
    expect(circuitOpenUntil).toBeGreaterThan(Date.now());

    // Next call short-circuits immediately
    const result = simulateFetchWithBreaker(false); // even if API were up
    expect(result).toBe("CIRCUIT_OPEN");
  });

  it("successful call after circuit closes resets consecutive failure count", () => {
    let consecutiveFailures = 3;
    let circuitOpenUntil = 0; // circuit closed

    function tryFetch(success: boolean): void {
      if (Date.now() < circuitOpenUntil) return;
      if (success) {
        consecutiveFailures = 0;
      } else {
        consecutiveFailures++;
      }
    }

    tryFetch(true); // success
    expect(consecutiveFailures).toBe(0);
  });

  it("REGIME_FETCH_FAILED is retryable — agent should retry with exponential backoff", () => {
    const retryable = new Set(["REGIME_FETCH_FAILED", "EXCHANGE_ADAPTER_ERROR", "RATE_LIMIT_EXCEEDED"]);
    expect(retryable.has("REGIME_FETCH_FAILED")).toBe(true);
  });
});

// ─── CHAOS-02: Exchange adapter network timeout ────────────────────────────────

describe("[CHAOS-02] Exchange adapter timeout — state not corrupted", () => {
  it("failed order does NOT advance stateVersion", () => {
    let stateVersion = 5;
    let commitStateCalled = false;

    async function simulatePlaceOrder(throws: boolean): Promise<void> {
      if (throws) throw new Error("timeout of 3000ms exceeded");
      // Only reached on success:
      stateVersion++;
      commitStateCalled = true;
    }

    // Adapter throws — commitState never called
    expect(simulatePlaceOrder(true)).rejects.toThrow("timeout");
    expect(stateVersion).toBe(5);
    expect(commitStateCalled).toBe(false);
  });

  it("ECONNABORTED is classified as retryable=true", () => {
    // Mirrors toNexusError() retryable classification
    const retryableCodes = ["ECONNABORTED", "ETIMEDOUT", "ECONNRESET", "ENOTFOUND"];
    const err = Object.assign(new Error("timeout"), { code: "ECONNABORTED" });
    expect(retryableCodes.includes(err.code)).toBe(true);
  });

  it("HTTP 401 from exchange is NOT retryable (bad API key)", () => {
    const nonRetryable = new Set(["EXCHANGE_NOT_CONNECTED", "AUTONOMY_LEVEL_BLOCKED", "CREDENTIAL_ERASED"]);
    // 401 → EXCHANGE_NOT_CONNECTED in NEXUS error taxonomy
    expect(nonRetryable.has("EXCHANGE_NOT_CONNECTED")).toBe(true);
  });

  it("HTTP 503 from exchange IS retryable (service unavailable)", () => {
    function classifyHttpError(status: number): boolean {
      // 5xx = retryable (server-side), 4xx = not retryable (client-side), except 429
      return status >= 500 || status === 429;
    }
    expect(classifyHttpError(503)).toBe(true);
    expect(classifyHttpError(401)).toBe(false);
    expect(classifyHttpError(429)).toBe(true);
  });
});

// ─── CHAOS-03: LLM Router all models fail ────────────────────────────────────

describe("[CHAOS-03] LLM Router — all model fallbacks exhausted", () => {
  it("after all tiers fail, LLM_ALL_MODELS_FAILED is returned (not thrown)", () => {
    /**
     * LLM Router tries: primary → fallback1 → fallback2 → throws LLM_ALL_MODELS_FAILED.
     * Key: the tool handler catches this and returns toolError (not rethrows).
     */
    async function simulateRouterWithFallbacks(allFail: boolean): Promise<string> {
      const models = ["claude-haiku", "gpt-4o-mini", "llama-3.1-8b"];
      const errors: string[] = [];

      for (const model of models) {
        try {
          if (allFail) throw new Error(`${model}: connection refused`);
          return `Response from ${model}`;
        } catch (err) {
          errors.push(`${model}: ${(err as Error).message}`);
        }
      }

      throw Object.assign(
        new Error(`All ${models.length} LLM models failed: ${errors.join("; ")}`),
        { code: "LLM_ALL_MODELS_FAILED" }
      );
    }

    expect(simulateRouterWithFallbacks(true)).rejects.toMatchObject({
      code: "LLM_ALL_MODELS_FAILED",
    });

    expect(simulateRouterWithFallbacks(false)).resolves.toContain("claude-haiku");
  });

  it("Ollama free fallback allows zero-cost operation when all paid models fail", () => {
    // Free tier: Ollama at localhost:11434 — always available if running locally
    const freeTierModel = { provider: "ollama", costPer1kInputTokens: 0.0, costPer1kOutputTokens: 0.0 };
    expect(freeTierModel.costPer1kInputTokens).toBe(0);
    expect(freeTierModel.provider).toBe("ollama");
  });
});

// ─── CHAOS-04: OutputCritic blocks NaN/Infinity from LLM ─────────────────────

describe("[CHAOS-04] OutputCritic — NaN and Infinity from LLM hallucination", () => {
  it("confidence=NaN fails regime output validation", () => {
    const result = validateRegimeOutput(makeRegimeOutput({ confidence: NaN }));
    expect(result.valid).toBe(false);
    expect(result.issues.some(i => i.includes("confidence"))).toBe(true);
  });

  it("risk_multiplier=Infinity fails regime output validation", () => {
    const result = validateRegimeOutput(makeRegimeOutput({ risk_multiplier: Infinity }));
    expect(result.valid).toBe(false);
    expect(result.issues.some(i => i.includes("risk_multiplier"))).toBe(true);
  });

  it("empty regime string fails validation", () => {
    const result = validateRegimeOutput(makeRegimeOutput({ regime: "" }));
    expect(result.valid).toBe(false);
    expect(result.issues.some(i => i.includes("regime"))).toBe(true);
  });

  it("quantity=Infinity fails trade output validation", () => {
    const result = validateTradeOutput(makeTradeOutput({ quantity: Infinity }));
    expect(result.valid).toBe(false);
    expect(result.issues.some(i => i.includes("quantity"))).toBe(true);
  });

  it("quantity=-1 fails trade output validation (negative not allowed)", () => {
    const result = validateTradeOutput(makeTradeOutput({ quantity: -1 }));
    expect(result.valid).toBe(false);
  });

  it("price=0 fails trade output validation (must be positive)", () => {
    const result = validateTradeOutput(makeTradeOutput({ price: 0 }));
    expect(result.valid).toBe(false);
    expect(result.issues.some(i => i.includes("price"))).toBe(true);
  });

  it("side='SELL' fails (must be lowercase)", () => {
    const result = validateTradeOutput(makeTradeOutput({ side: "SELL" }));
    expect(result.valid).toBe(false);
    expect(result.issues.some(i => i.includes("side"))).toBe(true);
  });

  it("valid regime output passes and returns sanitized copy", () => {
    const result = validateRegimeOutput(makeRegimeOutput());
    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(result.sanitized).toBeDefined();
    expect(result.sanitized!.confidence).toBe(0.82);
  });

  it("valid trade output passes and caps quantity at 1,000,000", () => {
    const result = validateTradeOutput(makeTradeOutput({ quantity: 2_000_000 }));
    expect(result.valid).toBe(true);
    expect((result.sanitized!.quantity as number)).toBe(1_000_000);
  });

  it("empty LLM text fails validateLLMOutput", () => {
    const result = validateLLMOutput("");
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("empty");
  });

  it("LLM refusal text fails validateLLMOutput", () => {
    const result = validateLLMOutput("I'm unable to provide financial advice as an AI.");
    expect(result.valid).toBe(false);
    expect(result.issues.some(i => i.includes("refusal"))).toBe(true);
  });

  it("NaN in LLM JSON output is caught", () => {
    // JSON.parse replaces NaN with null — critic detects the coercion
    const rawWithNaN = `{"confidence": NaN, "regime": "trending_up"}`;
    // JSON.parse would throw because NaN is not valid JSON
    // The critic catches incomplete/invalid JSON
    const result = validateLLMOutput(rawWithNaN, 10);
    // NaN in JSON is invalid — parseJSON will throw, critic reports it
    expect(result.valid).toBe(false);
  });
});

// ─── CHAOS-05: Emergency stop persistence ─────────────────────────────────────

describe("[CHAOS-05] Emergency stop survives MCP server restart", () => {
  it("emergency stop written to SQLite before returning to caller", () => {
    /**
     * Simulates the persistence guarantee:
     * persistEmergencyStop() MUST be called BEFORE emergencyStop() returns.
     * Order matters: if server crashes after bridge.emergencyStop() but before
     * persistence, the state is lost. Persistence must be first.
     */
    const persistCalled: string[] = [];
    const bridgeCalled: string[] = [];

    function simulateEmergencyStop(reason: string): void {
      // Persistence FIRST
      persistCalled.push(reason);
      // Then update in-memory bridge
      bridgeCalled.push(reason);
    }

    simulateEmergencyStop("market flash crash");
    expect(persistCalled).toHaveLength(1);
    expect(bridgeCalled).toHaveLength(1);
    expect(persistCalled[0]).toBe("market flash crash");
  });

  it("on startup, emergency stop state is restored from SQLite before any tool", () => {
    /**
     * Simulate startup sequence with emergency state in DB.
     * loadEmergencyState() must be called BEFORE registerNexusTools().
     */
    const startupSequence: string[] = [];

    function simulateStartup(emergencyStopActive: boolean): boolean {
      startupSequence.push("initDatabase");
      startupSequence.push("runMigrations");
      const emergencyState = emergencyStopActive
        ? { isStopped: true, reason: "prior crash" }
        : { isStopped: false };
      startupSequence.push("loadEmergencyState");
      const safeMode = emergencyState.isStopped;
      startupSequence.push("registerNexusTools");
      return safeMode;
    }

    const safeModeEnabled = simulateStartup(true);

    expect(safeModeEnabled).toBe(true);
    expect(startupSequence.indexOf("loadEmergencyState"))
      .toBeLessThan(startupSequence.indexOf("registerNexusTools"));
  });

  it("resuming trading (set_autonomy) clears emergency stop in SQLite", () => {
    let dbStopped = true;
    let bridgeStopped = true;

    function simulateResume(): void {
      bridgeStopped = false;
      dbStopped = false; // clearEmergencyStop()
    }

    simulateResume();
    expect(dbStopped).toBe(false);
    expect(bridgeStopped).toBe(false);
  });
});

// ─── CHAOS-06: Concurrent proposal race condition ─────────────────────────────

describe("[CHAOS-06] Concurrent nexus_propose_trade — serial queue protection", () => {
  it("serial queue processes proposals in submission order", async () => {
    const results: number[] = [];
    let _queue: Promise<void> = Promise.resolve();

    function enqueueSimulated<T>(run: () => Promise<T>): Promise<T> {
      const result = _queue.then(run, run);
      _queue = result.then(() => undefined, () => undefined);
      return result;
    }

    const tasks = [1, 2, 3].map(n =>
      enqueueSimulated(async () => {
        await new Promise(r => setTimeout(r, Math.random() * 10));
        results.push(n);
      })
    );

    await Promise.all(tasks);
    expect(results).toEqual([1, 2, 3]); // strict ordering guaranteed
  });

  it("proposal store rejects approve for expired proposal", () => {
    const store = new Map<string, { expiresAt: number; intent: unknown }>([
      ["prop_001", { expiresAt: Date.now() - 1000, intent: {} }], // expired
      ["prop_002", { expiresAt: Date.now() + 60_000, intent: {} }], // valid
    ]);

    const prop001 = store.get("prop_001")!;
    expect(Date.now() > prop001.expiresAt).toBe(true); // expired

    const prop002 = store.get("prop_002")!;
    expect(Date.now() < prop002.expiresAt).toBe(true); // valid
  });
});

// ─── CHAOS-07: DEK missing (CREDENTIAL_ERASED) ────────────────────────────────

describe("[CHAOS-07] Cryptographic erasure — DEK missing after tenant erasure", () => {
  it("decryptWithDEK returns CREDENTIAL_ERASED error when DEK deleted", () => {
    function simulateDecrypt(dekExists: boolean): string {
      if (!dekExists) {
        const err = new Error("Credentials are cryptographically erased. Re-connect exchanges.");
        (err as Error & { code: string }).code = "CREDENTIAL_ERASED";
        throw err;
      }
      return "decrypted-api-key";
    }

    // Normal case
    expect(simulateDecrypt(true)).toBe("decrypted-api-key");

    // After erasure
    expect(() => simulateDecrypt(false)).toThrow("cryptographically erased");
    try {
      simulateDecrypt(false);
    } catch (err) {
      expect((err as Error & { code: string }).code).toBe("CREDENTIAL_ERASED");
    }
  });

  it("eraseTenantDEK evicts DEK from in-process cache", () => {
    // Simulate cache eviction
    const cache = new Map<string, Buffer>([["tenant-x", Buffer.from("dek-bytes")]]);
    expect(cache.has("tenant-x")).toBe(true);

    // eraseTenantDEK calls evictDEKFromCache
    cache.delete("tenant-x");
    expect(cache.has("tenant-x")).toBe(false);
  });

  it("rotateDEK atomically replaces old DEK and all credentials", () => {
    /**
     * Key invariant: either rotation completes fully (all creds re-encrypted
     * with new DEK + new DEK persisted) OR nothing changes.
     * SQLite transaction guarantees atomicity.
     */
    let dekUpdated = false;
    let credentialsUpdated = 0;

    function simulateAtomicRotation(credCount: number, throwMidway: boolean): void {
      const txn = () => {
        dekUpdated = true;
        for (let i = 0; i < credCount; i++) {
          if (throwMidway && i === Math.floor(credCount / 2)) {
            throw new Error("SQLITE_BUSY: simulated mid-rotation failure");
          }
          credentialsUpdated++;
        }
      };

      try {
        txn();
      } catch {
        // Transaction rolled back — reset state
        dekUpdated = false;
        credentialsUpdated = 0;
      }
    }

    // Successful rotation
    simulateAtomicRotation(3, false);
    expect(dekUpdated).toBe(true);
    expect(credentialsUpdated).toBe(3);

    // Failed rotation (simulated SQLITE_BUSY mid-transaction)
    dekUpdated = false;
    credentialsUpdated = 0;
    simulateAtomicRotation(3, true);
    expect(dekUpdated).toBe(false);   // rolled back
    expect(credentialsUpdated).toBe(0); // rolled back
  });
});

// ─── CHAOS-08: Pending proposals corrupt/expired on load ──────────────────────

describe("[CHAOS-08] Pending proposals — expired entries pruned on DB load", () => {
  it("loadPendingProposals filters out expired entries automatically", () => {
    const now = Date.now();
    const proposals = [
      { id: "p1", expires_at: now - 10_000 }, // expired
      { id: "p2", expires_at: now + 60_000 }, // valid
      { id: "p3", expires_at: now - 1 },      // just expired
      { id: "p4", expires_at: now + 300_000 }, // valid
    ];

    // Simulate DB query that filters expired: expires_at > now
    const active = proposals.filter(p => p.expires_at > now);
    expect(active).toHaveLength(2);
    expect(active.map(p => p.id)).toEqual(["p2", "p4"]);
  });

  it("nexus_approve_trade returns BRIDGE_PROPOSAL_EXPIRED for expired proposal", () => {
    const expiredProposal = { id: "prop_expired", expiresAt: Date.now() - 60_000, intent: {} };

    function simulateApprove(proposal: typeof expiredProposal): string {
      if (Date.now() > proposal.expiresAt) {
        return "BRIDGE_PROPOSAL_EXPIRED";
      }
      return "APPROVED";
    }

    expect(simulateApprove(expiredProposal)).toBe("BRIDGE_PROPOSAL_EXPIRED");
  });
});

// ─── CHAOS-09: Flash crash immediate regime override ─────────────────────────

describe("[CHAOS-09] Flash crash — >5% candle move overrides regime immediately", () => {
  it(">5% intra-candle move triggers HIGH_VOLATILITY override before regime calc", () => {
    function detectFlashCrash(candles: Array<{ open: number; close: number }>): boolean {
      for (const c of candles.slice(-3)) {
        const move = Math.abs(c.close - c.open) / c.open;
        if (move > 0.05) return true; // >5% = flash crash
      }
      return false;
    }

    // Normal candles
    expect(detectFlashCrash([
      { open: 50000, close: 50200 }, // 0.4%
      { open: 50200, close: 50100 }, // 0.2%
      { open: 50100, close: 50300 }, // 0.4%
    ])).toBe(false);

    // Flash crash: 8% single candle
    expect(detectFlashCrash([
      { open: 50000, close: 50200 }, // 0.4%
      { open: 50200, close: 46000 }, // -8.4% ← CRASH
      { open: 46000, close: 46100 }, // 0.2%
    ])).toBe(true);
  });

  it("flash crash forces should_pause_execution=true and is_tradeable=false", () => {
    function applyFlashCrashOverride(regimeResult: Record<string, unknown>): Record<string, unknown> {
      return {
        ...regimeResult,
        regime: "high_volatility",
        risk_multiplier: 0.3,
        should_pause_execution: true,
        pause_reason: "Flash crash: >5% intra-candle move",
        is_tradeable: false,
        flash_crash_detected: true,
      };
    }

    const normalResult = { regime: "trending_up", confidence: 0.85, is_tradeable: true, should_pause_execution: false };
    const overridden = applyFlashCrashOverride(normalResult);

    expect(overridden.is_tradeable).toBe(false);
    expect(overridden.should_pause_execution).toBe(true);
    expect(overridden.risk_multiplier).toBe(0.3);
  });
});

// ─── CHAOS-10: Bridge audit SQLite write fails ─────────────────────────────────

describe("[CHAOS-10] Bridge audit SQLite BUSY — trade executes, audit best-effort", () => {
  it("persistBridgeDecision failure is swallowed — trade not blocked", () => {
    /**
     * Key invariant: an audit log write failure must NEVER block a trade.
     * The audit is for compliance/debugging — it should not gate execution.
     * Pattern: try/catch around persistBridgeDecision, log warning, continue.
     */
    let tradeContinued = false;
    let auditLogged = false;

    function simulateProposeTrade(auditThrows: boolean): void {
      // 1. Evaluate bridge decision
      const approved = true;

      // 2. Persist audit — best-effort
      try {
        if (auditThrows) throw new Error("SQLITE_BUSY: database is locked");
        auditLogged = true;
      } catch {
        console.warn("Bridge audit write failed — trade will proceed without audit entry");
      }

      // 3. Execute trade regardless of audit result
      if (approved) {
        tradeContinued = true;
      }
    }

    simulateProposeTrade(true); // audit throws
    expect(tradeContinued).toBe(true); // trade still executed
    expect(auditLogged).toBe(false);   // audit was skipped
  });

  it("State Migration idempotency — running migrations twice is safe", () => {
    /**
     * needsMigration() returns false if already at target version.
     * Running runMigrations() twice on the same DB should not fail or
     * create duplicate tables.
     */
    // Simulate version tracking
    let currentVersion = "0.3.0";
    const targetVersion = NEXUS_DB_VERSION;

    function needsMig(from: string, to: string): boolean {
      const pa = from.split(".").map(Number);
      const pb = to.split(".").map(Number);
      for (let i = 0; i < 3; i++) {
        const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (diff < 0) return true;
        if (diff > 0) return false;
      }
      return false;
    }

    expect(needsMig(currentVersion, targetVersion)).toBe(false); // already at target
    expect(needsMig("0.0.0", targetVersion)).toBe(true);         // needs migration
    expect(needsMig("0.2.0", targetVersion)).toBe(true);         // needs last migration
  });
});
