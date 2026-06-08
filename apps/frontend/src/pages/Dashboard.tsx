import { useState } from "react";
import { toast } from "sonner";
import { useRegime, useStrategies, useStrategyList } from "../hooks/useRegime";
import type { RegimeResponse } from "../lib/api";

type Regime = RegimeResponse["regime"];

const REGIME_META: Record<string, { label: string; color: string; bg: string; icon: string }> = {
  trending_up:     { label: "Trending Up",    color: "#22c55e", bg: "rgba(34,197,94,0.1)",  icon: "↗" },
  trending_down:   { label: "Trending Down",  color: "#ef4444", bg: "rgba(239,68,68,0.1)",  icon: "↘" },
  ranging:         { label: "Ranging",         color: "#f59e0b", bg: "rgba(245,158,11,0.1)", icon: "↔" },
  high_volatility: { label: "High Volatility", color: "#f97316", bg: "rgba(249,115,22,0.1)", icon: "⚡" },
  low_volatility:  { label: "Low Volatility",  color: "#06b6d4", bg: "rgba(6,182,212,0.1)",  icon: "〜" },
  transitioning:   { label: "Transitioning",  color: "#a855f7", bg: "rgba(168,85,247,0.1)", icon: "⟳" },
  unknown:         { label: "Unknown",         color: "#6b7280", bg: "rgba(107,114,128,0.1)", icon: "?" },
};

const SYMBOLS = ["BTC/USDT", "ETH/USDT", "SOL/USDT", "BNB/USDT"];
const EXCHANGES = ["binance", "kraken"];

function Signal({ label, value, note, alert }: { label: string; value: string; note: string; alert?: boolean }) {
  return (
    <div style={{
      padding: "0.55rem 0.7rem", borderRadius: "8px",
      background: alert ? "rgba(239,68,68,0.07)" : "rgba(255,255,255,0.03)",
      border: `1px solid ${alert ? "rgba(239,68,68,0.18)" : "rgba(255,255,255,0.05)"}`,
    }}>
      <div style={{ fontSize: "0.6rem", color: "#6b7280", fontWeight: 600, letterSpacing: "0.06em", marginBottom: "0.15rem" }}>{label}</div>
      <div style={{ fontSize: "0.88rem", fontWeight: 700, color: alert ? "#f87171" : "#e2e8f0" }}>{value}</div>
      <div style={{ fontSize: "0.58rem", color: "#4b5563" }}>{note}</div>
    </div>
  );
}

function StrategyCard({ sel, rank }: { sel: any; rank: number }) {
  const [open, setOpen] = useState(false);
  const rankColor = ["#f59e0b", "#94a3b8", "#cd7c5b"][rank - 1] ?? "#6b7280";
  return (
    <div
      onClick={() => setOpen(!open)}
      style={{
        padding: "0.85rem 1rem", borderRadius: "10px", cursor: "pointer",
        background: "rgba(255,255,255,0.025)",
        border: "1px solid rgba(255,255,255,0.06)",
        transition: "border-color 0.15s",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
          <div style={{
            width: "20px", height: "20px", borderRadius: "50%", flexShrink: 0,
            background: `${rankColor}18`, border: `1px solid ${rankColor}55`,
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: "0.6rem", fontWeight: 800, color: rankColor,
          }}>{rank}</div>
          <div>
            <div style={{ fontSize: "0.8rem", fontWeight: 700, color: "#e2e8f0" }}>{sel.strategy_name}</div>
            <div style={{ display: "flex", gap: "0.25rem", marginTop: "0.2rem", flexWrap: "wrap" }}>
              {sel.tags.slice(0, 3).map((t: string) => (
                <span key={t} style={{ fontSize: "0.57rem", padding: "0.08em 0.45em", borderRadius: "3px",
                  background: "rgba(99,102,241,0.1)", color: "#a5b4fc", border: "1px solid rgba(99,102,241,0.18)" }}>
                  {t}
                </span>
              ))}
            </div>
          </div>
        </div>
        <div style={{ textAlign: "right", flexShrink: 0 }}>
          <div style={{ fontSize: "1rem", fontWeight: 800, color: "#22c55e" }}>{(sel.score * 100).toFixed(0)}</div>
          <div style={{ fontSize: "0.57rem", color: "#4b5563" }}>score</div>
        </div>
      </div>
      {open && (
        <div style={{ marginTop: "0.7rem", paddingTop: "0.7rem", borderTop: "1px solid rgba(255,255,255,0.05)" }}>
          <p style={{ fontSize: "0.7rem", color: "#9ca3af", marginBottom: "0.55rem" }}>{sel.reason}</p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: "0.35rem" }}>
            {[
              { l: "Sharpe", v: sel.backtest.sharpe_ratio.toFixed(2) },
              { l: "Max DD", v: `${sel.backtest.max_drawdown.toFixed(1)}%` },
              { l: "Win Rate", v: `${(sel.backtest.win_rate * 100).toFixed(0)}%` },
            ].map(({ l, v }) => (
              <div key={l} style={{ textAlign: "center", padding: "0.35rem", background: "rgba(255,255,255,0.02)", borderRadius: "5px" }}>
                <div style={{ fontSize: "0.82rem", fontWeight: 700, color: "#e2e8f0" }}>{v}</div>
                <div style={{ fontSize: "0.58rem", color: "#6b7280" }}>{l}</div>
              </div>
            ))}
          </div>
          {sel.warnings.length > 0 && (
            <div style={{ marginTop: "0.4rem", fontSize: "0.65rem", color: "#fbbf24",
              background: "rgba(251,191,36,0.05)", padding: "0.35rem 0.55rem", borderRadius: "4px" }}>
              ⚠ {sel.warnings[0]}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function Dashboard() {
  const [symbol, setSymbol] = useState("BTC/USDT");
  const [exchange, setExchange] = useState("binance");
  const [autonomy, setAutonomy] = useState<"observe" | "confirm" | "auto" | "autopilot">("confirm");

  const { regime, loading, error, refresh, lastUpdate } = useRegime(symbol, exchange);
  const { data: stratData, loading: stratLoading } = useStrategies(symbol, exchange);
  const { data: strategyList } = useStrategyList();

  const meta = regime ? (REGIME_META[regime.regime] ?? REGIME_META.unknown) : null;

  const handleRefresh = () => {
    refresh();
    toast.info("Refreshing regime analysis...");
  };

  return (
    <div style={{ padding: "1.5rem", maxWidth: "960px", margin: "0 auto" }}>

      {/* Controls */}
      <div style={{ display: "flex", gap: "0.6rem", marginBottom: "1.25rem", flexWrap: "wrap" }}>
        {/* Symbol tabs */}
        <div style={{ display: "flex", gap: "0.3rem" }}>
          {SYMBOLS.map((s) => (
            <button key={s} onClick={() => setSymbol(s)} style={{
              padding: "0.38rem 0.8rem", borderRadius: "7px",
              fontSize: "0.72rem", fontWeight: 600,
              fontFamily: "'JetBrains Mono', monospace",
              background: symbol === s ? "rgba(99,102,241,0.15)" : "rgba(255,255,255,0.03)",
              color: symbol === s ? "#a5b4fc" : "#6b7280",
              border: symbol === s ? "1px solid rgba(99,102,241,0.3)" : "1px solid rgba(255,255,255,0.06)",
              cursor: "pointer", transition: "all 0.15s",
            }}>{s}</button>
          ))}
        </div>

        {/* Exchange */}
        <select value={exchange} onChange={(e) => setExchange(e.target.value)} style={{
          padding: "0.38rem 0.8rem", borderRadius: "7px",
          fontSize: "0.72rem", fontWeight: 600,
          background: "rgba(255,255,255,0.03)", color: "#9ca3af",
          border: "1px solid rgba(255,255,255,0.06)",
        }}>
          {EXCHANGES.map((ex) => <option key={ex} value={ex}>{ex}</option>)}
        </select>

        {/* Refresh */}
        <button onClick={handleRefresh} style={{
          padding: "0.38rem 0.8rem", borderRadius: "7px",
          fontSize: "0.72rem", fontWeight: 600,
          background: "rgba(255,255,255,0.03)", color: "#6b7280",
          border: "1px solid rgba(255,255,255,0.06)", cursor: "pointer",
          marginLeft: "auto",
        }}>↻ Refresh</button>
      </div>

      {/* Main grid */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>

        {/* Regime Card */}
        <div style={{
          gridColumn: "1 / -1", padding: "1.25rem", borderRadius: "14px",
          background: meta ? `linear-gradient(135deg, ${meta.bg}, rgba(10,11,14,0.5))` : "rgba(255,255,255,0.02)",
          border: `1px solid ${meta ? `${meta.color}22` : "rgba(255,255,255,0.06)"}`,
          minHeight: "180px",
        }}>
          {error ? (
            <div style={{ color: "#f87171", fontSize: "0.8rem" }}>
              ⚠ API Error: {error}
              <br /><span style={{ fontSize: "0.68rem", color: "#6b7280" }}>Make sure the API server is running at localhost:8000</span>
            </div>
          ) : loading ? (
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", color: "#4b5563", fontSize: "0.8rem" }}>
              <div style={{
                width: "18px", height: "18px", borderRadius: "50%",
                border: "2px solid #f59e0b", borderTopColor: "transparent",
                animation: "spin 0.8s linear infinite",
              }} />
              <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
              Analyzing market regime for {symbol}...
            </div>
          ) : regime ? (
            <>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "0.85rem" }}>
                <div>
                  <div style={{ fontSize: "0.6rem", color: "#6b7280", fontWeight: 600, letterSpacing: "0.08em", marginBottom: "0.4rem" }}>
                    CURRENT REGIME — {regime.symbol}
                  </div>
                  <span style={{
                    display: "inline-flex", alignItems: "center", gap: "0.35em",
                    padding: "0.4em 1em", borderRadius: "999px",
                    background: meta!.bg, border: `1px solid ${meta!.color}44`,
                    color: meta!.color, fontSize: "0.9rem", fontWeight: 700,
                    fontFamily: "'Space Grotesk', sans-serif",
                  }}>
                    {meta!.icon} {meta!.label}
                  </span>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: "0.6rem", color: "#6b7280", marginBottom: "0.35rem" }}>CONFIDENCE</div>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                    <div style={{ width: "120px", height: "5px", borderRadius: "3px", background: "rgba(255,255,255,0.07)", overflow: "hidden" }}>
                      <div style={{
                        width: `${regime.confidence * 100}%`, height: "100%",
                        background: regime.confidence >= 0.7 ? "#22c55e" : regime.confidence >= 0.55 ? "#f59e0b" : "#ef4444",
                        borderRadius: "3px", transition: "width 0.8s ease",
                      }} />
                    </div>
                    <span style={{
                      color: regime.confidence >= 0.7 ? "#22c55e" : regime.confidence >= 0.55 ? "#f59e0b" : "#ef4444",
                      fontSize: "0.78rem", fontWeight: 700,
                    }}>{(regime.confidence * 100).toFixed(0)}%</span>
                  </div>
                </div>
              </div>

              {regime.primary_signal && (
                <p style={{ fontSize: "0.73rem", color: "#9ca3af", marginBottom: "0.5rem" }}>{regime.primary_signal}</p>
              )}

              {regime.should_pause_execution && (
                <div style={{ fontSize: "0.7rem", color: "#f87171", background: "rgba(239,68,68,0.06)",
                  padding: "0.4rem 0.7rem", borderRadius: "6px", marginBottom: "0.5rem" }}>
                  🛑 Execution paused: {regime.pause_reason}
                </div>
              )}

              {!regime.should_pause_execution && (
                <div style={{ fontSize: "0.7rem", color: "#22c55e", background: "rgba(34,197,94,0.05)",
                  padding: "0.4rem 0.7rem", borderRadius: "6px", marginBottom: "0.5rem" }}>
                  ✓ Tradeable · Risk multiplier {regime.risk_multiplier.toFixed(2)}x · Strategies: {regime.strategy_filter.slice(0,3).join(", ")}
                </div>
              )}

              {/* Signals grid */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: "0.45rem", marginTop: "0.65rem" }}>
                <Signal label="ADX" value={regime.signals.adx.toFixed(1)} note={regime.signals.adx > 25 ? "trending" : "ranging"} alert={regime.signals.adx > 40} />
                <Signal label="RSI" value={regime.signals.rsi.toFixed(1)} note={regime.signals.rsi > 60 ? "bullish" : regime.signals.rsi < 40 ? "bearish" : "neutral"} alert={regime.signals.rsi > 78 || regime.signals.rsi < 22} />
                <Signal label="ATR Ratio" value={`${regime.signals.atr_ratio.toFixed(2)}x`} note={regime.signals.atr_ratio > 1.5 ? "elevated" : "normal"} alert={regime.signals.atr_ratio > 2.5} />
                <Signal label="BB Width" value={`${regime.signals.bb_width_ratio.toFixed(2)}x`} note={regime.signals.bb_width_ratio > 1.5 ? "expanding" : "compressed"} />
                <Signal label="vs EMA200" value={`${(regime.signals.price_vs_ema200 * 100).toFixed(2)}%`} note={regime.signals.price_vs_ema200 > 0 ? "above" : "below"} />
                <Signal label="Volume" value={`${regime.signals.volume_ratio.toFixed(2)}x`} note={regime.signals.volume_ratio > 1.5 ? "above avg" : "normal"} />
              </div>

              {lastUpdate && (
                <p style={{ marginTop: "0.65rem", fontSize: "0.6rem", color: "#374151" }}>
                  Updated {lastUpdate.toLocaleTimeString()} · Live via SSE
                </p>
              )}
            </>
          ) : null}
        </div>

        {/* Strategy Recommendations */}
        <div style={{
          gridColumn: "1 / -1", padding: "1.25rem", borderRadius: "14px",
          background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.06)",
        }}>
          <div style={{ fontSize: "0.6rem", color: "#6b7280", fontWeight: 600, letterSpacing: "0.08em", marginBottom: "0.85rem" }}>
            RECOMMENDED STRATEGIES
          </div>
          {stratLoading ? (
            <div style={{ color: "#4b5563", fontSize: "0.75rem" }}>Loading strategies...</div>
          ) : stratData?.selections.length ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
              {stratData.selections.map((sel, i) => (
                <StrategyCard key={sel.strategy_id} sel={sel} rank={i + 1} />
              ))}
            </div>
          ) : (
            <div style={{ color: "#4b5563", fontSize: "0.75rem" }}>No strategies found for current regime.</div>
          )}
        </div>

        {/* Autonomy ladder */}
        <div style={{
          padding: "1.25rem", borderRadius: "14px",
          background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.06)",
        }}>
          <div style={{ fontSize: "0.6rem", color: "#6b7280", fontWeight: 600, letterSpacing: "0.08em", marginBottom: "0.75rem" }}>
            TRUST LADDER
          </div>
          {(["observe", "confirm", "auto", "autopilot"] as const).map((level, idx) => {
            const icons = ["👁", "✋", "⚙", "🚀"];
            const descs = ["Watch-only, no execution", "Every trade needs approval", "Auto-execute, alert on issues", "Fully autonomous"];
            return (
              <div key={level} onClick={() => { setAutonomy(level); toast.success(`Autonomy set to ${level}`); }} style={{
                display: "flex", alignItems: "center", gap: "0.65rem",
                padding: "0.55rem 0.7rem", borderRadius: "8px", cursor: "pointer",
                marginBottom: "0.3rem",
                background: autonomy === level ? "rgba(99,102,241,0.09)" : "transparent",
                border: `1px solid ${autonomy === level ? "rgba(99,102,241,0.22)" : "transparent"}`,
                transition: "all 0.15s",
              }}>
                <span style={{ fontSize: "0.88rem" }}>{icons[idx]}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: "0.75rem", fontWeight: 600, color: autonomy === level ? "#a5b4fc" : "#9ca3af" }}>
                    {level.charAt(0).toUpperCase() + level.slice(1)}
                  </div>
                  <div style={{ fontSize: "0.6rem", color: "#4b5563" }}>{descs[idx]}</div>
                </div>
                {autonomy === level && (
                  <div style={{ width: "5px", height: "5px", borderRadius: "50%", background: "#6366f1", boxShadow: "0 0 5px #6366f1" }} />
                )}
              </div>
            );
          })}
        </div>

        {/* Quick stats */}
        <div style={{
          padding: "1.25rem", borderRadius: "14px",
          background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.06)",
        }}>
          <div style={{ fontSize: "0.6rem", color: "#6b7280", fontWeight: 600, letterSpacing: "0.08em", marginBottom: "0.75rem" }}>
            SYSTEM STATUS
          </div>
          {[
            { label: "Regime Engine", status: "online", color: "#22c55e" },
            { label: "Strategy Registry", status: strategyList ? `${strategyList.count} strategies` : "loading...", color: "#22c55e" },
            { label: "Trust Bridge", status: autonomy, color: "#a5b4fc" },
            { label: "Exchange Adapters", status: "3 supported", color: "#22c55e" },
            { label: "LLM Router", status: "3 tiers active", color: "#22c55e" },
          ].map(({ label, status, color }) => (
            <div key={label} style={{ display: "flex", justifyContent: "space-between", alignItems: "center",
              padding: "0.45rem 0", borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
              <span style={{ fontSize: "0.72rem", color: "#6b7280" }}>{label}</span>
              <span style={{ fontSize: "0.68rem", fontWeight: 600, color }}>{status}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
