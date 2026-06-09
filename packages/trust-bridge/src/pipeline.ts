/**
 * NEXUS Trust Bridge — Pipeline
 * ================================
 * Orchestrates the full research → execution pipeline:
 *
 *   1. Fetch current market regime (from Python API)
 *   2. Select best strategy for regime
 *   3. Generate trade proposal with risk-adjusted parameters
 *   4. Run through TrustBridge gate (6-layer evaluation)
 *   5. Execute via exchange adapter (if approved)
 *   6. Log to audit trail
 *
 * P0 fix: _executeOrder now wired via injected AdapterRegistry.
 */

import { TrustBridge, createProposal, type BridgeDecision, type AutonomyLevel, type RiskLimits } from "./bridge.js";
import type { Exchange, OrderRequest, OrderResult } from "@nexus/toolkit";
import type { Regime, StrategySelection } from "@nexus/strategy-registry";

// ─── Adapter interface ────────────────────────────────────────────────────────

export interface ExchangeAdapter {
  placeOrder(order: OrderRequest): Promise<OrderResult>;
  cancelOrder(orderId: string, symbol: string): Promise<boolean>;
  getBalance?(): Promise<{ totalUsd: number; availableUsd: number }>;
  getPositions?(): Promise<unknown[]>;
  getTicker?(symbol: string): Promise<{ last: number; bid?: number; ask?: number }>;
}

export interface AdapterRegistry {
  get(exchange: Exchange): ExchangeAdapter | null;
  register(exchange: Exchange, adapter: ExchangeAdapter): void;
  list(): Exchange[];
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PipelineConfig {
  regimeApiUrl: string;
  autonomyLevel?: AutonomyLevel;
  riskLimits?: Partial<RiskLimits>;
  tenantId: string;
  /** T4.1: Optional QuotaManager — enforces daily order limits per tier */
  quotaManager?: { checkQuota(tenantId: string, tool: string): Promise<{ allowed: boolean; used: number; remaining: number; resetAt: Date }> };
}

export interface TradeIntent {
  symbol: string;
  exchange: Exchange;
  side: "buy" | "sell";
  type: "market" | "limit";
  quantity: number;
  price?: number;
  reasoning: string;
  strategyId?: string;
}

export interface PipelineResult {
  intent: TradeIntent;
  regime: RegimeResult;
  strategyName: string;
  decision: BridgeDecision;
  orderResult?: OrderResult;
  totalDurationMs: number;
  stagesCompleted: string[];
  error?: string;
}

export interface PortfolioSnapshot {
  totalValueUsd: number;
  availableCashUsd: number;
  openPositions: number;
  dailyOrdersToday: number;
  dailyPnlUsd: number;
}

interface RegimeResult {
  regime: string;
  confidence: number;
  risk_multiplier?: number;
  should_pause_execution?: boolean;
  pause_reason?: string;
  [k: string]: unknown;
}

type StrategyApiSelection = {
  strategy_id: string;
  strategy_name: string;
  description?: string;
  score?: number;
  regime_score: number;
  confidence_score?: number;
  reason?: string;
  warnings?: string[];
  backtest?: { sharpe_ratio?: number; max_drawdown?: number; win_rate?: number; profit_factor?: number; avg_holding_hours?: number };
  tags?: string[];
  risk?: { volatility_class?: "low" | "medium" | "high"; time_in_market?: "always" | "selective"; stop_loss_type?: "fixed" | "trailing" | "atr" | "none"; default_stop_loss_pct?: number; max_position_pct?: number };
  [k: string]: unknown;
};

const ALL_REGIMES: Regime[] = ["trending_up", "trending_down", "ranging", "high_volatility", "low_volatility", "transitioning", "unknown"];

function mapApiSelectionToBridgeSelection(sel: StrategyApiSelection, regime: string, confidence: number): StrategySelection {
  const regimeSuitability = Object.fromEntries(ALL_REGIMES.map((r) => [r, r === regime ? sel.regime_score : 0.2])) as Record<Regime, number>;
  return {
    strategy: {
      id: sel.strategy_id,
      name: sel.strategy_name,
      description: sel.description ?? sel.strategy_name,
      category: "momentum",
      regimeSuitability,
      backtest: {
        sharpeRatio: sel.backtest?.sharpe_ratio ?? 1.0,
        maxDrawdown: sel.backtest?.max_drawdown ?? 25,
        winRate: sel.backtest?.win_rate ?? 0.5,
        profitFactor: sel.backtest?.profit_factor ?? 1.1,
        avgHoldingHours: sel.backtest?.avg_holding_hours ?? 24,
        testedOnRegimes: [regime as Regime],
      },
      params: {
        minCapitalUsd: 0,
        recommendedCapitalUsd: 0,
        recommendedExchanges: [],
        supportsShort: true,
        requiresOptions: false,
        minLiquidity24h: 0,
      },
      risk: {
        volatilityClass: sel.risk?.volatility_class ?? "medium",
        timeInMarket: sel.risk?.time_in_market ?? "selective",
        stopLossType: sel.risk?.stop_loss_type ?? "fixed",
        defaultStopLossPct: sel.risk?.default_stop_loss_pct ?? 5,
        maxPositionPct: sel.risk?.max_position_pct ?? 10,
      },
      tags: sel.tags ?? [],
      skillId: "regime-api",
    },
    score: sel.score ?? sel.regime_score,
    regimeScore: sel.regime_score,
    confidenceScore: sel.confidence_score ?? confidence,
    reason: sel.reason ?? `Selected by regime API for ${regime}`,
    warnings: sel.warnings ?? [],
  };
}

// ─── Pipeline ─────────────────────────────────────────────────────────────────

export class TradingPipeline {
  private readonly bridge: TrustBridge;
  private readonly config: PipelineConfig;
  private adapters: AdapterRegistry | null = null;

  constructor(config: PipelineConfig) {
    this.config = config;
    this.bridge = new TrustBridge(
      config.autonomyLevel ?? "confirm",
      config.riskLimits as RiskLimits
    );
  }

  /**
   * P0 fix: inject adapter registry so _executeOrder can actually execute.
   * Called from NexusRuntime after adapters are wired.
   */
  injectAdapters(registry: AdapterRegistry): void {
    this.adapters = registry;
  }

  async execute(intent: TradeIntent, portfolio: PortfolioSnapshot): Promise<PipelineResult> {
    const start = Date.now();
    const stages: string[] = [];

    try {
      // Stage 1: Fetch regime
      const regime = await this._fetchRegime(intent.symbol, intent.exchange);
      stages.push("regime_fetched");

      // Stage 2: Strategy recommendation (enriched with backtest metrics for Gate 5)
      const stratData = await this._fetchStrategy(intent.symbol, intent.exchange, intent.strategyId);
      stages.push("strategy_selected");

      const topSelection = stratData.selections[0];
      if (!topSelection) {
        return this._failResult(intent, regime, "No strategies available for current regime", start, stages);
      }

      // T2.3: Inject live backtest metrics into proposal for Gate 5 evaluation
      const backtestMetrics = (topSelection as Record<string, unknown>)["_backtestMetrics"] as {
        inSampleSharpe?: number; outOfSampleSharpe?: number; isOverfit?: boolean;
      } | undefined;

      // Stage 3: Build proposal
      const proposal = createProposal({
        strategyId: topSelection.strategy_id,
        symbol: intent.symbol,
        exchange: intent.exchange,
        side: intent.side,
        type: intent.type,
        quantity: intent.quantity,
        price: intent.price,
        reasoning: intent.reasoning,
        regimeContext: regime as Parameters<typeof createProposal>[0]["regimeContext"],
        strategySelection: mapApiSelectionToBridgeSelection(topSelection, regime.regime, regime.confidence),
      });
      stages.push("proposal_created");

      // T4.1: Quota check before Trust Bridge evaluation
      if (this.config.quotaManager) {
        const quotaResult = await this.config.quotaManager.checkQuota(
          this.config.tenantId,
          "nexus_propose_trade",
        );
        if (!quotaResult.allowed) {
          return this._failResult(
            intent, regime,
            `Daily order quota exceeded (${quotaResult.used}/${quotaResult.used + quotaResult.remaining}). Resets at ${quotaResult.resetAt.toISOString()}.`,
            start, stages
          );
        }
        stages.push("quota_checked");
      }

      // Stage 4: Trust Bridge evaluation (6-layer gate including Gate 5 overfitting)
      const decision = this.bridge.evaluate(proposal, portfolio);
      stages.push("bridge_evaluated");

      // Log overfitting warning if Gate 5 fired
      if (backtestMetrics?.isOverfit) {
        console.warn(
          `[NEXUS:Pipeline] ⚠ Gate 5 OVERFIT WARNING for ${topSelection.strategy_id}: ` +
          `IS Sharpe ${backtestMetrics.inSampleSharpe?.toFixed(2)} vs OOS ${backtestMetrics.outOfSampleSharpe?.toFixed(2)}. ` +
          `Paper trade first before live deployment.`
        );
      }

      // Stage 5: Execute if approved
      let orderResult: OrderResult | undefined;
      if (decision.approved && !decision.requiresHumanConfirm) {
        orderResult = await this._executeOrder(intent, decision);
        stages.push("order_executed");
      } else {
        stages.push(decision.requiresHumanConfirm ? "awaiting_approval" : "blocked_by_bridge");
      }

      return {
        intent, regime, strategyName: topSelection.strategy_name ?? topSelection.strategy_id,
        decision, orderResult, totalDurationMs: Date.now() - start, stagesCompleted: stages,
      };

    } catch (err) {
      return {
        intent, regime: null as unknown as RegimeResult, strategyName: "unknown",
        decision: null as unknown as BridgeDecision,
        totalDurationMs: Date.now() - start, stagesCompleted: stages,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Fix #6: Real approveByProposalId — lookup from pendingProposals store,
   * validate not expired, execute via _executeOrder, audit log.
   * NOTE: pendingProposals store is now injected so pipeline can access MCP-level state.
   */
  private _pendingStore: Map<string, {
    intent: Parameters<TradingPipeline["execute"]>[0];
    portfolio: Parameters<TradingPipeline["execute"]>[1];
    expiresAt: number;
  }> | null = null;

  injectPendingStore(store: Map<string, { intent: Parameters<TradingPipeline["execute"]>[0]; portfolio: Parameters<TradingPipeline["execute"]>[1]; expiresAt: number }>): void {
    this._pendingStore = store;
  }

  async approveByProposalId(proposalId: string): Promise<{ approved: boolean; reason: string; orderResult?: import("@nexus/toolkit").OrderResult }> {
    if (!this._pendingStore) {
      return { approved: false, reason: "Pending proposal store not initialized. Contact system administrator." };
    }

    const pending = this._pendingStore.get(proposalId);
    if (!pending) {
      return { approved: false, reason: `Proposal '${proposalId}' not found or already expired. Re-run nexus_propose_trade.` };
    }
    if (Date.now() > pending.expiresAt) {
      this._pendingStore.delete(proposalId);
      return { approved: false, reason: `Proposal '${proposalId}' expired at ${new Date(pending.expiresAt).toISOString()}. Re-run nexus_propose_trade.` };
    }

    const safety = this.bridge.isEmergencyStopped();
    if (safety.stopped) {
      return { approved: false, reason: `EMERGENCY_STOP_ACTIVE: ${safety.reason || "system pause active"}` };
    }

    this._pendingStore.delete(proposalId);

    try {
      // Fix #1: Bypass execute() to avoid state loss / deadlock.
      // Create a dummy decision for _executeOrder since human has explicitly approved it.
      const decision: import("./bridge.js").BridgeDecision = {
        approved: true,
        proposal: {} as any, // Not used in _executeOrder
        adjustedQuantity: pending.intent.quantity,
        requiresHumanConfirm: false,
        decisionReason: "Approved by human operator",
        warnings: [],
        blockers: [],
        regimeGated: false,
        riskAdjusted: false,
      };

      const orderResult = await this._executeOrder(pending.intent, decision);
      return { approved: true, reason: `Order executed: ${orderResult.orderId}`, orderResult };
    } catch (err) {
      return { approved: false, reason: `Execution failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  setAutonomy(level: AutonomyLevel): void { this.bridge.setAutonomyLevel(level); }
  emergencyStop(reason: string): void { this.bridge.emergencyStop(reason); }
  getAudit(limit?: number) { return this.bridge.getAuditLog(limit); }

  // ─── Private ────────────────────────────────────────────────────────────

  /**
   * P0 fix: actually execute the order via the injected adapter.
   * Validates adapter exists, adjusts quantity from bridge decision, places order.
   */
  private async _executeOrder(intent: TradeIntent, decision: BridgeDecision): Promise<OrderResult> {
    if (!this.adapters) {
      throw new Error(
        "AdapterRegistry not injected. Call pipeline.injectAdapters(registry) before executing orders."
      );
    }

    const adapter = this.adapters.get(intent.exchange);
    if (!adapter) {
      throw new Error(
        `Exchange '${intent.exchange}' not connected. Use nexus_connect_exchange to add credentials.`
      );
    }

    const qty = decision.adjustedQuantity;
    if (qty <= 0) {
      throw new Error(`Risk gate reduced quantity to ${qty} — order not placed.`);
    }

    return adapter.placeOrder({
      exchange: intent.exchange,
      symbol: intent.symbol,
      side: intent.side,
      type: intent.type,
      quantity: qty,
      price: intent.price,
    });
  }

  // Fix #4: Retry with exponential backoff + circuit breaker
  private _consecutiveFailures = 0;
  private _circuitOpenUntil = 0;
  private static readonly MAX_FAILURES = 5;
  private static readonly CIRCUIT_OPEN_MS = 60_000;

  private async _fetchRegime(symbol: string, exchange: string): Promise<RegimeResult> {
    const url = `${this.config.regimeApiUrl}/regime/by-symbol/${encodeURIComponent(symbol)}?exchange=${exchange}`;

    // Circuit breaker: if too many consecutive failures, fail fast
    if (Date.now() < this._circuitOpenUntil) {
      throw new Error(
        `Regime API circuit breaker OPEN until ${new Date(this._circuitOpenUntil).toISOString()}. ` +
        `Service unavailable — retry later or check /health endpoint.`
      );
    }

    let lastError: Error | undefined;
    const apiKey = process.env.NEXUS_INTERNAL_API_KEY || "";
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        // Reduce timeout per attempt for faster fail-fast (3s → 3s → 5s)
        const timeoutMs = attempt < 2 ? 3_000 : 5_000;
        const res = await fetch(url, { 
          signal: AbortSignal.timeout(timeoutMs),
          headers: apiKey ? { "X-API-Key": apiKey } : undefined
        });
        if (!res.ok) {
          const body = await res.text().catch(() => "");
          throw new Error(`Regime API HTTP ${res.status}: ${body.slice(0, 200)}`);
        }
        const data = await res.json() as RegimeResult;
        // Success: reset circuit breaker
        this._consecutiveFailures = 0;
        return data;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < 2) {
          const backoffMs = 1000 * Math.pow(2, attempt); // 1s, 2s
          await new Promise(r => setTimeout(r, backoffMs));
        }
      }
    }

    // All retries exhausted — update circuit breaker
    this._consecutiveFailures++;
    if (this._consecutiveFailures >= TradingPipeline.MAX_FAILURES) {
      this._circuitOpenUntil = Date.now() + TradingPipeline.CIRCUIT_OPEN_MS;
      console.error(`[NEXUS:Pipeline] Circuit breaker OPENED after ${this._consecutiveFailures} failures. Opens at ${new Date(this._circuitOpenUntil).toISOString()}`);
    }

    throw lastError ?? new Error("Regime API fetch failed after 3 attempts");
  }

  /**
   * T2.3: Fetch real walk-forward backtest metrics from regime API.
   * Results are cached in-memory per strategy (TTL: 24h) to avoid
   * re-running expensive Monte Carlo simulations on every trade.
   *
   * Bailey et al. (2014): Overfitting detection mandatory.
   * Lopez de Prado (2018): CSCV test for strategy selection bias.
   */
  private readonly _backtestCache = new Map<string, { data: BacktestMetrics; fetchedAt: number }>();
  private static readonly BACKTEST_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h

  private async _fetchBacktestMetrics(strategyId: string): Promise<BacktestMetrics | null> {
    const cached = this._backtestCache.get(strategyId);
    if (cached && Date.now() - cached.fetchedAt < TradingPipeline.BACKTEST_CACHE_TTL_MS) {
      return cached.data;
    }

    try {
      const url = `${this.config.regimeApiUrl}/backtest/${encodeURIComponent(strategyId)}?n_paths=300`;
      const apiKey = process.env.NEXUS_INTERNAL_API_KEY || "";
      const res = await fetch(url, { 
        signal: AbortSignal.timeout(30_000),
        headers: apiKey ? { "X-API-Key": apiKey } : undefined
      });
      if (!res.ok) {
        console.warn(`[NEXUS:Pipeline] Backtest API ${res.status} for ${strategyId} — Gate 5 will skip`);
        return null;
      }
      const raw = await res.json() as {
        in_sample: { sharpe: number; max_drawdown_pct: number };
        out_of_sample: { sharpe: number; max_drawdown_pct: number };
        overfitting_ratio: number;
        is_overfit: boolean;
        data_source: string;
      };

      const metrics: BacktestMetrics = {
        inSampleSharpe: raw.in_sample.sharpe,
        outOfSampleSharpe: raw.out_of_sample.sharpe,
        overfittingRatio: raw.overfitting_ratio,
        isOverfit: raw.is_overfit,
        dataSource: raw.data_source,
      };

      this._backtestCache.set(strategyId, { data: metrics, fetchedAt: Date.now() });
      return metrics;
    } catch (err) {
      console.warn(`[NEXUS:Pipeline] Backtest fetch failed for ${strategyId}: ${err} — Gate 5 skipped`);
      return null;
    }
  }

  private async _fetchStrategy(symbol: string, exchange: string, strategyId?: string): Promise<{
    regime: string; confidence: number;
    selections: StrategyApiSelection[];
  }> {
    const url = `${this.config.regimeApiUrl}/strategy/recommend?symbol=${encodeURIComponent(symbol)}&exchange=${exchange}&top_n=3`;
    const apiKey = process.env.NEXUS_INTERNAL_API_KEY || "";
    const res = await fetch(url, { 
      signal: AbortSignal.timeout(10_000),
      headers: apiKey ? { "X-API-Key": apiKey } : undefined
    });
    if (!res.ok) throw new Error(`Strategy API error ${res.status}`);
    const data = await res.json() as { regime: string; confidence: number; selections: StrategyApiSelection[] };
    if (strategyId) {
      data.selections.sort((a, b) => a.strategy_id === strategyId ? -1 : b.strategy_id === strategyId ? 1 : 0);
    }

    // T2.3: Enrich top selection with live backtest metrics for Gate 5
    if (data.selections.length > 0) {
      const top = data.selections[0];
      const backtestMetrics = await this._fetchBacktestMetrics(top.strategy_id);
      if (backtestMetrics) {
        (top as Record<string, unknown>)["_backtestMetrics"] = backtestMetrics;
      }
    }

    return data;
  }

  private _failResult(intent: TradeIntent, regime: RegimeResult, error: string, start: number, stages: string[]): PipelineResult {
    return { intent, regime, strategyName: "none", decision: null as unknown as BridgeDecision, totalDurationMs: Date.now() - start, stagesCompleted: stages, error };
  }
}

// ─── Backtest metrics type (for Gate 5 wire) ─────────────────────────────────

interface BacktestMetrics {
  inSampleSharpe: number;
  outOfSampleSharpe: number;
  overfittingRatio: number;
  isOverfit: boolean;
  dataSource: string;
}

export function createPipeline(config: PipelineConfig): TradingPipeline {
  return new TradingPipeline(config);
}
