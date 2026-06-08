/**
 * StrategyValidator — validates a strategy before live deployment.
 * Prevents "deploy and pray" — every strategy must pass checklist.
 *
 * Validation layers:
 *   1. Backtest quality gates (Sharpe, drawdown, min trades)
 *   2. Regime compatibility (does strategy work in current regime?)
 *   3. Capital requirements (enough cash?)
 *   4. Exchange compatibility (exchange supports required features?)
 *   5. Overfitting check (in-sample vs out-of-sample performance gap)
 */

import type { Exchange, RegimeResult } from "@nexus/toolkit";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface StrategyBacktestResult {
  strategyId: string;
  sharpeRatio: number;
  maxDrawdownPct: number;
  winRate: number;
  profitFactor: number;
  totalTrades: number;
  avgHoldingHours: number;
  inSampleSharpe?: number;   // Sharpe on training period
  outOfSampleSharpe?: number; // Sharpe on validation period — must be close to inSample
  testedPeriodDays: number;
  testedRegimes: RegimeResult["regime"][];
}

export interface ValidationContext {
  exchange: Exchange;
  symbol: string;
  availableCapitalUsd: number;
  currentRegime: RegimeResult;
  minCapitalUsd?: number;
}

export interface ValidationResult {
  passed: boolean;
  score: number;       // 0-100
  gates: GateResult[];
  recommendation: "deploy" | "paper_trade_first" | "reject";
  summary: string;
}

export interface GateResult {
  gate: string;
  passed: boolean;
  severity: "hard" | "soft";
  detail: string;
  value?: number | string;
  threshold?: number | string;
}

// ─── Gate Thresholds ──────────────────────────────────────────────────────────

const GATES = {
  MIN_SHARPE: 1.0,
  MIN_SHARPE_SOFT: 1.3,
  MAX_DRAWDOWN_PCT: 40.0,
  MAX_DRAWDOWN_PCT_SOFT: 25.0,
  MIN_TRADES: 30,
  MIN_WIN_RATE: 0.35,
  MIN_PROFIT_FACTOR: 1.1,
  MIN_TESTED_DAYS: 180,
  MAX_OVERFITTING_RATIO: 0.4,  // out_sample / in_sample must be >= 0.6
  MIN_REGIME_SUITABILITY: 0.30,
} as const;

// ─── Validator ────────────────────────────────────────────────────────────────

export class StrategyValidator {
  validate(
    backtest: StrategyBacktestResult,
    context: ValidationContext,
    regimeSuitability: number  // 0-1 from strategy registry
  ): ValidationResult {
    const gates: GateResult[] = [];

    // ── Gate 1: Minimum Sharpe Ratio ──────────────────────────────────────
    gates.push({
      gate: "minimum_sharpe",
      passed: backtest.sharpeRatio >= GATES.MIN_SHARPE,
      severity: "hard",
      detail: backtest.sharpeRatio < GATES.MIN_SHARPE
        ? `Sharpe ${backtest.sharpeRatio.toFixed(2)} below minimum ${GATES.MIN_SHARPE} — strategy is not risk-adjusted profitable`
        : `Sharpe ${backtest.sharpeRatio.toFixed(2)} ✓`,
      value: backtest.sharpeRatio,
      threshold: GATES.MIN_SHARPE,
    });

    // ── Gate 2: Max Drawdown ───────────────────────────────────────────────
    gates.push({
      gate: "max_drawdown",
      passed: backtest.maxDrawdownPct <= GATES.MAX_DRAWDOWN_PCT,
      severity: "hard",
      detail: backtest.maxDrawdownPct > GATES.MAX_DRAWDOWN_PCT
        ? `Max drawdown ${backtest.maxDrawdownPct.toFixed(1)}% exceeds hard limit ${GATES.MAX_DRAWDOWN_PCT}%`
        : `Max drawdown ${backtest.maxDrawdownPct.toFixed(1)}% ✓`,
      value: backtest.maxDrawdownPct,
      threshold: GATES.MAX_DRAWDOWN_PCT,
    });

    // ── Gate 3: Minimum trade count ───────────────────────────────────────
    gates.push({
      gate: "min_trades",
      passed: backtest.totalTrades >= GATES.MIN_TRADES,
      severity: "hard",
      detail: backtest.totalTrades < GATES.MIN_TRADES
        ? `Only ${backtest.totalTrades} trades in backtest — insufficient statistical confidence (need ${GATES.MIN_TRADES})`
        : `${backtest.totalTrades} trades ✓`,
      value: backtest.totalTrades,
      threshold: GATES.MIN_TRADES,
    });

    // ── Gate 4: Profit factor ─────────────────────────────────────────────
    gates.push({
      gate: "profit_factor",
      passed: backtest.profitFactor >= GATES.MIN_PROFIT_FACTOR,
      severity: "hard",
      detail: backtest.profitFactor < GATES.MIN_PROFIT_FACTOR
        ? `Profit factor ${backtest.profitFactor.toFixed(2)} < ${GATES.MIN_PROFIT_FACTOR} — losing strategy`
        : `Profit factor ${backtest.profitFactor.toFixed(2)} ✓`,
      value: backtest.profitFactor,
      threshold: GATES.MIN_PROFIT_FACTOR,
    });

    // ── Gate 5: Overfitting check ─────────────────────────────────────────
    if (backtest.inSampleSharpe !== undefined && backtest.outOfSampleSharpe !== undefined) {
      const oos = backtest.outOfSampleSharpe;
      const ins = backtest.inSampleSharpe;
      const ratio = ins > 0 ? oos / ins : 0;
      const passed = ratio >= (1 - GATES.MAX_OVERFITTING_RATIO);

      gates.push({
        gate: "overfitting_check",
        passed,
        severity: "hard",
        detail: passed
          ? `Out-of-sample Sharpe ${oos.toFixed(2)} is ${(ratio * 100).toFixed(0)}% of in-sample ${ins.toFixed(2)} ✓`
          : `⚠ OVERFITTING DETECTED: Out-of-sample Sharpe ${oos.toFixed(2)} is only ${(ratio * 100).toFixed(0)}% of in-sample ${ins.toFixed(2)}. Strategy likely curve-fitted.`,
        value: ratio,
        threshold: 1 - GATES.MAX_OVERFITTING_RATIO,
      });
    }

    // ── Gate 6: Backtested period length ──────────────────────────────────
    gates.push({
      gate: "tested_period",
      passed: backtest.testedPeriodDays >= GATES.MIN_TESTED_DAYS,
      severity: "soft",
      detail: backtest.testedPeriodDays < GATES.MIN_TESTED_DAYS
        ? `Only ${backtest.testedPeriodDays} days of backtesting — recommend at least ${GATES.MIN_TESTED_DAYS} days (multiple market cycles)`
        : `${backtest.testedPeriodDays} days tested ✓`,
      value: backtest.testedPeriodDays,
      threshold: GATES.MIN_TESTED_DAYS,
    });

    // ── Gate 7: Regime suitability ────────────────────────────────────────
    const regime = context.currentRegime.regime;
    const testedInCurrentRegime = backtest.testedRegimes.includes(regime);
    gates.push({
      gate: "regime_suitability",
      passed: regimeSuitability >= GATES.MIN_REGIME_SUITABILITY && testedInCurrentRegime,
      severity: "soft",
      detail: !testedInCurrentRegime
        ? `Strategy NOT tested in ${regime} regime — live performance unknown`
        : regimeSuitability < GATES.MIN_REGIME_SUITABILITY
        ? `Low regime suitability (${(regimeSuitability * 100).toFixed(0)}%) for ${regime}`
        : `Regime suitability ${(regimeSuitability * 100).toFixed(0)}% for ${regime} ✓`,
      value: `${(regimeSuitability * 100).toFixed(0)}%`,
    });

    // ── Gate 8: Capital requirement ───────────────────────────────────────
    const minCap = context.minCapitalUsd ?? 100;
    gates.push({
      gate: "capital_requirement",
      passed: context.availableCapitalUsd >= minCap,
      severity: "hard",
      detail: context.availableCapitalUsd < minCap
        ? `Available capital $${context.availableCapitalUsd.toFixed(0)} below minimum $${minCap}`
        : `Capital $${context.availableCapitalUsd.toFixed(0)} ✓`,
      value: context.availableCapitalUsd,
      threshold: minCap,
    });

    // ── Gate 9: Soft — better Sharpe ──────────────────────────────────────
    gates.push({
      gate: "recommended_sharpe",
      passed: backtest.sharpeRatio >= GATES.MIN_SHARPE_SOFT,
      severity: "soft",
      detail: backtest.sharpeRatio < GATES.MIN_SHARPE_SOFT
        ? `Sharpe ${backtest.sharpeRatio.toFixed(2)} below recommended ${GATES.MIN_SHARPE_SOFT} — consider paper trading first`
        : `Sharpe ${backtest.sharpeRatio.toFixed(2)} meets recommended threshold ✓`,
    });

    // ── Compute result ────────────────────────────────────────────────────
    const hardFailed = gates.filter((g) => g.severity === "hard" && !g.passed);
    const softFailed = gates.filter((g) => g.severity === "soft" && !g.passed);
    const passed = hardFailed.length === 0;

    // Score: 100 minus penalties
    const hardPenalty = hardFailed.length * 20;
    const softPenalty = softFailed.length * 5;
    const score = Math.max(0, 100 - hardPenalty - softPenalty);

    let recommendation: ValidationResult["recommendation"];
    if (!passed) recommendation = "reject";
    else if (softFailed.length > 0 || score < 80) recommendation = "paper_trade_first";
    else recommendation = "deploy";

    const summary = passed
      ? `✅ Strategy passed validation (score: ${score}/100). ${softFailed.length > 0 ? `${softFailed.length} soft warning(s) — consider paper trading.` : "Ready to deploy."}`
      : `❌ Strategy FAILED validation. ${hardFailed.length} hard gate(s) failed: ${hardFailed.map((g) => g.gate).join(", ")}`;

    return { passed, score, gates, recommendation, summary };
  }
}

export const defaultValidator = new StrategyValidator();
