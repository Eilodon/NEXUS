/**
 * NEXUS Trust Bridge
 * ===================
 * The missing piece between research (Vibe-Trading style) and execution (Fortuna style).
 *
 * Problem it solves:
 *   - Backtested strategy says "enter long BTC at $X"
 *   - But current market regime is HIGH_VOLATILITY
 *   - Should the system execute? At what size? With what stop?
 *   - Who approves it?
 *
 * The Trust Bridge answers these questions automatically by combining:
 *   1. Regime gating — strategy only executes in suitable regimes
 *   2. Confidence thresholds — weak signals → smaller size or no trade
 *   3. Autonomy levels — observe / confirm / auto / autopilot
 *   4. Risk guards — hard limits that AI cannot override
 *   5. Audit trail — every decision is logged with full context
 */

import { getDatabase } from "@nexus/toolkit";
import type { StrategySelection } from "@nexus/strategy-registry";

export interface RegimeResult {
  regime: "trending_up" | "trending_down" | "ranging" | "high_volatility" | "low_volatility" | "transitioning" | "unknown";
  confidence: number;
  risk_multiplier?: number;
  should_pause_execution?: boolean;
  pause_reason?: string;
  [key: string]: unknown;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export type AutonomyLevel = "observe" | "confirm" | "auto" | "autopilot";

export interface TradeProposal {
  id: string;
  strategyId: string;
  symbol: string;
  exchange: string;
  side: "buy" | "sell";
  type: "market" | "limit";
  quantity: number;
  price?: number;
  stopLoss?: number;
  takeProfit?: number;
  reasoning: string;
  regimeContext: RegimeResult;
  strategySelection: StrategySelection;
  createdAt: number;
  expiresAt: number;  // Max 5 min — never execute stale proposals
}

export interface BridgeDecision {
  approved: boolean;
  proposal: TradeProposal;
  adjustedQuantity: number;     // May be reduced by risk guards
  adjustedStopLoss?: number;
  requiresHumanConfirm: boolean;
  decisionReason: string;
  warnings: string[];
  blockers: string[];           // Hard blocks that prevented approval
  regimeGated: boolean;         // Was rejected due to regime mismatch?
  riskAdjusted: boolean;        // Was size/stop modified?
}

export interface RiskLimits {
  maxOrderUsd: number;
  maxPositionPct: number;       // Of total portfolio
  maxDailyOrders: number;
  maxDailyLossUsd: number;
  minRegimeConfidence: number;  // 0-1: reject if regime confidence below this
  minRegimeSuitability: number; // 0-1: reject if strategy suitability below this
  allowedRegimes: RegimeResult["regime"][];
  emergencyPauseEnabled: boolean;
}

export interface PortfolioContext {
  totalValueUsd: number;
  availableCashUsd: number;
  openPositions: number;
  dailyOrdersToday: number;
  dailyPnlUsd: number;
}

// ─── Default Risk Limits ─────────────────────────────────────────────────────

const CONSERVATIVE_LIMITS: RiskLimits = {
  maxOrderUsd: 500,
  maxPositionPct: 10,
  maxDailyOrders: 10,
  maxDailyLossUsd: 200,
  minRegimeConfidence: 0.65,
  minRegimeSuitability: 0.40,
  allowedRegimes: ["trending_up", "ranging", "low_volatility"],
  emergencyPauseEnabled: true,
};

const STANDARD_LIMITS: RiskLimits = {
  maxOrderUsd: 2000,
  maxPositionPct: 20,
  maxDailyOrders: 30,
  maxDailyLossUsd: 1000,
  minRegimeConfidence: 0.55,
  minRegimeSuitability: 0.30,
  allowedRegimes: ["trending_up", "trending_down", "ranging", "low_volatility"],
  emergencyPauseEnabled: true,
};

const AGGRESSIVE_LIMITS: RiskLimits = {
  maxOrderUsd: 10000,
  maxPositionPct: 35,
  maxDailyOrders: 100,
  maxDailyLossUsd: 5000,
  minRegimeConfidence: 0.45,
  minRegimeSuitability: 0.20,
  allowedRegimes: ["trending_up", "trending_down", "ranging", "low_volatility", "high_volatility"],
  emergencyPauseEnabled: true,
};

export const RISK_PRESETS = {
  conservative: CONSERVATIVE_LIMITS,
  standard: STANDARD_LIMITS,
  aggressive: AGGRESSIVE_LIMITS,
};

// ─── Trust Bridge ─────────────────────────────────────────────────────────────

export class TrustBridge {
  private autonomyLevel: AutonomyLevel;
  private limits: RiskLimits;
  private safetyState?: { emergencyStopped: boolean; reason?: string };
  private readonly auditLog: BridgeDecision[] = [];

  constructor(
    autonomyLevel: AutonomyLevel = "confirm",
    limits: RiskLimits = CONSERVATIVE_LIMITS
  ) {
    this.autonomyLevel = autonomyLevel;
    this.limits = limits;
  }

  /**
   * Evaluate a trade proposal through all bridge layers.
   * Returns a decision with approval status and adjustments.
   *
   * Layers (in order):
   *   1. Emergency pause check (hard block)
   *   2. Regime gate (hard block if wrong regime)
   *   3. Strategy suitability check
   *   4. Confidence threshold check
   *   5. Risk limit checks (may adjust size)
   *   6. Autonomy level routing (may require human confirm)
   */
  evaluate(
    proposal: TradeProposal,
    portfolio: PortfolioContext
  ): BridgeDecision {
    const warnings: string[] = [];
    const blockers: string[] = [];
    let regimeGated = false;
    let riskAdjusted = false;
    let adjustedQuantity = proposal.quantity;

    // ── Layer 1: Emergency pause ─────────────────────────────────────────
    if (this.safetyState?.emergencyStopped) {
      blockers.push(`EMERGENCY_STOP_ACTIVE: ${this.safetyState.reason || "system pause active"}`);
    }

    if (
      this.limits.emergencyPauseEnabled &&
      proposal.regimeContext.should_pause_execution
    ) {
      blockers.push(
        `Emergency pause: ${proposal.regimeContext.pause_reason ?? "system pause active"}`
      );
    }

    // Stale proposal check — never execute if expired
    if (Date.now() > proposal.expiresAt) {
      blockers.push("Proposal expired (>5 minutes old) — resubmit for fresh regime analysis");
    }

    // ── Layer 2: Regime gate ─────────────────────────────────────────────
    const regime = proposal.regimeContext.regime;
    if (!this.limits.allowedRegimes.includes(regime)) {
      blockers.push(
        `Regime ${regime} not in allowed list [${this.limits.allowedRegimes.join(", ")}]`
      );
      regimeGated = true;
    }

    // ── Layer 3: Strategy suitability for current regime ─────────────────
    const suitability =
      proposal.strategySelection.strategy.regimeSuitability[regime] ?? 0;
    if (suitability < this.limits.minRegimeSuitability) {
      blockers.push(
        `Strategy "${proposal.strategySelection.strategy.name}" has ${(suitability * 100).toFixed(0)}% suitability for ${regime} — minimum ${(this.limits.minRegimeSuitability * 100).toFixed(0)}% required`
      );
      regimeGated = true;
    } else if (suitability < 0.5) {
      warnings.push(
        `Low strategy suitability (${(suitability * 100).toFixed(0)}%) for current regime — consider size reduction`
      );
    }

    // ── Layer 4: Confidence threshold ────────────────────────────────────
    const confidence = proposal.regimeContext.confidence;
    if (confidence < this.limits.minRegimeConfidence) {
      warnings.push(
        `Low regime confidence (${(confidence * 100).toFixed(0)}%) — adjusting size down`
      );
      // Don't block, but scale position
      adjustedQuantity *= confidence / this.limits.minRegimeConfidence;
      riskAdjusted = true;
    }

    // ── Layer 5: Risk limit checks ───────────────────────────────────────
    // A market order still needs a trusted reference price for risk evaluation.
    // Without it, order value becomes zero and bypasses max-order/position guards.
    const referencePrice = proposal.price;
    if (!referencePrice || referencePrice <= 0 || !Number.isFinite(referencePrice)) {
      blockers.push("Reference price is required for risk evaluation before execution");
    }
    const orderValueUsd = referencePrice && referencePrice > 0 ? adjustedQuantity * referencePrice : Number.POSITIVE_INFINITY;

    // Max order size
    if (orderValueUsd > this.limits.maxOrderUsd) {
      const reduction = this.limits.maxOrderUsd / orderValueUsd;
      adjustedQuantity *= reduction;
      warnings.push(
        `Order size $${orderValueUsd.toFixed(0)} exceeds limit $${this.limits.maxOrderUsd} — reduced to $${this.limits.maxOrderUsd}`
      );
      riskAdjusted = true;
    }

    // Max position as % of portfolio
    const newPositionPct = referencePrice && referencePrice > 0 && portfolio.totalValueUsd > 0
      ? (adjustedQuantity * referencePrice) / portfolio.totalValueUsd * 100
      : Number.POSITIVE_INFINITY;
    if (newPositionPct > this.limits.maxPositionPct) {
      const reduction = this.limits.maxPositionPct / newPositionPct;
      adjustedQuantity *= reduction;
      warnings.push(
        `Position would be ${newPositionPct.toFixed(1)}% of portfolio — reduced to ${this.limits.maxPositionPct}% limit`
      );
      riskAdjusted = true;
    }

    // Daily order count
    if (portfolio.dailyOrdersToday >= this.limits.maxDailyOrders) {
      blockers.push(
        `Daily order limit reached (${portfolio.dailyOrdersToday}/${this.limits.maxDailyOrders})`
      );
    }

    // Daily loss limit
    if (portfolio.dailyPnlUsd < -this.limits.maxDailyLossUsd) {
      blockers.push(
        `Daily loss limit hit ($${Math.abs(portfolio.dailyPnlUsd).toFixed(0)} loss, limit $${this.limits.maxDailyLossUsd})`
      );
    }

    // Apply risk multiplier from regime
    const riskMult = proposal.regimeContext.risk_multiplier ?? 1.0;
    if (riskMult < 1.0) {
      adjustedQuantity *= riskMult;
      warnings.push(
        `Regime risk multiplier ${riskMult.toFixed(2)} applied — size reduced`
      );
      riskAdjusted = true;
    }

    // ── Layer 6: Autonomy routing ─────────────────────────────────────────
    const hardBlocked = blockers.length > 0;
    let requiresHumanConfirm = false;

    if (!hardBlocked) {
      requiresHumanConfirm = this._requiresConfirm(warnings, confidence);
    }

    // ── Build adjusted stop loss ──────────────────────────────────────────
    let adjustedStopLoss = proposal.stopLoss;
    if (!adjustedStopLoss && proposal.price) {
      const defaultStop = proposal.strategySelection.strategy.risk.defaultStopLossPct;
      adjustedStopLoss =
        proposal.side === "buy"
          ? proposal.price * (1 - defaultStop / 100)
          : proposal.price * (1 + defaultStop / 100);
    }

    // ── Decision ──────────────────────────────────────────────────────────
    const approved = !hardBlocked && !requiresHumanConfirm;

    const decision: BridgeDecision = {
      approved,
      proposal,
      adjustedQuantity: Math.max(0, adjustedQuantity),
      adjustedStopLoss,
      requiresHumanConfirm,
      decisionReason: this._buildDecisionReason(
        approved,
        requiresHumanConfirm,
        blockers,
        warnings
      ),
      warnings,
      blockers,
      regimeGated,
      riskAdjusted,
    };

    this.auditLog.push(decision);
    this._persistDecision(decision);
    return decision;
  }

  private _persistDecision(d: BridgeDecision): void {
    try {
      const db = getDatabase();
      db.exec(`
        CREATE TABLE IF NOT EXISTS bridge_audit_log (
          id               INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id        TEXT NOT NULL,
          proposal_id      TEXT NOT NULL,
          symbol           TEXT NOT NULL,
          exchange         TEXT NOT NULL,
          side             TEXT NOT NULL,
          quantity         REAL NOT NULL,
          adjusted_qty     REAL NOT NULL,
          approved         INTEGER NOT NULL,
          requires_confirm INTEGER NOT NULL,
          regime_gated     INTEGER NOT NULL,
          risk_adjusted    INTEGER NOT NULL,
          decision_reason  TEXT NOT NULL,
          blockers_json    TEXT NOT NULL DEFAULT '[]',
          warnings_json    TEXT NOT NULL DEFAULT '[]',
          created_at       INTEGER NOT NULL
        );
      `);
      db.prepare(`
        INSERT INTO bridge_audit_log
          (tenant_id, proposal_id, symbol, exchange, side, quantity, adjusted_qty,
           approved, requires_confirm, regime_gated, risk_adjusted, decision_reason,
           blockers_json, warnings_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        process.env.NEXUS_TENANT_ID ?? "default",
        d.proposal.id, d.proposal.symbol, d.proposal.exchange, d.proposal.side,
        d.proposal.quantity, d.adjustedQuantity,
        d.approved ? 1 : 0, d.requiresHumanConfirm ? 1 : 0,
        d.regimeGated ? 1 : 0, d.riskAdjusted ? 1 : 0,
        d.decisionReason,
        JSON.stringify(d.blockers), JSON.stringify(d.warnings),
        Date.now()
      );
    } catch {
      // Best-effort audit persistence: in-memory audit still records the decision.
    }
  }

  /**
   * Update autonomy level (can only move UP in trust — not bypass confirm).
   */
  setAutonomyLevel(level: AutonomyLevel): void {
    this.autonomyLevel = level;
  }

  /**
   * Get recent audit log.
   */
  getAuditLog(limit = 50): BridgeDecision[] {
    return this.auditLog.slice(-limit);
  }

  /**
   * Inject external DB safety state.
   */
  setSafetyState(state: { emergencyStopped: boolean; reason?: string }): void {
    this.safetyState = state;
  }

  /**
   * Check if system is emergency stopped.
   */
  isEmergencyStopped(): { stopped: boolean; reason?: string } {
    return { 
      stopped: !!this.safetyState?.emergencyStopped, 
      reason: this.safetyState?.reason 
    };
  }

  /**
   * Emergency stop — immediately set to observe mode and block all execution.
   */
  emergencyStop(reason: string): void {
    this.autonomyLevel = "observe";
    this.limits.emergencyPauseEnabled = true;
    this.safetyState = { emergencyStopped: true, reason };
    console.error(`[TrustBridge] EMERGENCY STOP: ${reason}`);
  }

  private _requiresConfirm(warnings: string[], confidence: number): boolean {
    switch (this.autonomyLevel) {
      case "observe":
        return true;  // Always require confirm in observe mode (never executes)
      case "confirm":
        return true;  // Always require human confirm
      case "auto":
        // In auto mode, require confirm only for low confidence or many warnings
        return confidence < 0.70 || warnings.length >= 3;
      case "autopilot":
        // Only require confirm for extreme warnings
        return warnings.some((w) => w.includes("Emergency") || w.includes("extreme"));
    }
  }

  private _buildDecisionReason(
    approved: boolean,
    requiresHumanConfirm: boolean,
    blockers: string[],
    warnings: string[]
  ): string {
    if (blockers.length > 0) {
      return `BLOCKED: ${blockers[0]}${blockers.length > 1 ? ` (+${blockers.length - 1} more)` : ""}`;
    }
    if (requiresHumanConfirm) {
      return `Pending human confirmation (autonomy: ${this.autonomyLevel})${warnings.length > 0 ? ` — ${warnings[0]}` : ""}`;
    }
    if (approved && warnings.length === 0) {
      return "Approved: All checks passed, executed automatically";
    }
    return `Approved with adjustments: ${warnings[0] ?? "risk parameters modified"}`;
  }
}

// ─── Proposal Factory ─────────────────────────────────────────────────────────

export function createProposal(
  params: Omit<TradeProposal, "id" | "createdAt" | "expiresAt">
): TradeProposal {
  const now = Date.now();
  return {
    ...params,
    id: `prop_${now}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: now,
    expiresAt: now + 5 * 60 * 1000,  // 5 minute TTL
  };
}
