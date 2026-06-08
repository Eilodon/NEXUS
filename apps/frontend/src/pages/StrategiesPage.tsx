import { useState } from "react";
import { hasApiKey, saveApiKey, runBacktest, type BacktestResponse } from "../lib/api";
import { useStrategyList } from "../hooks/useRegime";

// StrategiesPage.tsx
export function StrategiesPage() {
  const { data: strategyList } = useStrategyList();
  
  const strategiesToShow = strategyList?.strategies.slice(0, 9) || [
    { name: "Adaptive Momentum BTC", best_regimes: ["Trending Up"], sharpe: 1.82, tags: ["momentum"] },
    { name: "Adaptive Grid 2.0", best_regimes: ["Ranging"], sharpe: 1.68, tags: ["grid"] },
    { name: "Funding Rate Harvest", best_regimes: ["High Vol"], sharpe: 3.50, tags: ["carry"] },
    { name: "Vol Squeeze Breakout", best_regimes: ["Low Vol"], sharpe: 2.10, tags: ["breakout"] },
    { name: "Stablecoin Yield Rotation", best_regimes: ["Bear"], sharpe: 4.20, tags: ["yield"] },
    { name: "RSI DCA Ladder", best_regimes: ["Any"], sharpe: 1.80, tags: ["dca"] },
    { name: "Pairs Trading BTC/ETH", best_regimes: ["Ranging"], sharpe: 2.15, tags: ["arb"] },
    { name: "SMC Order Block", best_regimes: ["Trending"], sharpe: 1.88, tags: ["institutional"] },
    { name: "Ichimoku Cloud Trend", best_regimes: ["Trending"], sharpe: 1.62, tags: ["trend"] },
  ];

  return (
    <div style={{ padding: "1.5rem" }}>
      <h1 style={{ fontFamily: "'Space Grotesk',sans-serif", fontWeight: 700, fontSize: "1.1rem", marginBottom: "1rem" }}>Strategy Library</h1>
      <div style={{ color: "#6b7280", fontSize: "0.82rem" }}>
        {strategyList ? `${strategyList.count} strategies` : "30+ strategies"} mapped to market regimes. Select a symbol in the dashboard to see real-time recommendations.
      </div>
      <div style={{ marginTop: "1.25rem", display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: "0.75rem" }}>
        {strategiesToShow.map((s) => (
          <div key={s.name} style={{
            padding: "0.85rem 1rem", borderRadius: "10px",
            background: "rgba(255,255,255,0.025)", border: "1px solid rgba(255,255,255,0.06)",
          }}>
            <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "#e2e8f0", marginBottom: "0.3rem" }}>{s.name}</div>
            <div style={{ display: "flex", gap: "0.3rem", marginBottom: "0.4rem", flexWrap: "wrap" }}>
              {s.tags.map((t) => (
                <span key={t} style={{ fontSize: "0.57rem", padding: "0.08em 0.45em", borderRadius: "3px",
                  background: "rgba(99,102,241,0.1)", color: "#a5b4fc", border: "1px solid rgba(99,102,241,0.18)" }}>{t}</span>
              ))}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span style={{ fontSize: "0.65rem", color: "#6b7280" }}>{s.best_regimes.length > 0 ? s.best_regimes.join(", ") : "Any"}</span>
              <span style={{ fontSize: "0.65rem", color: "#22c55e", fontWeight: 600 }}>Sharpe {s.sharpe.toFixed(2)}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// BacktestPage.tsx
export function BacktestPage() {
  const [strategyId, setStrategyId] = useState("adaptive_momentum_btc");
  const [nPaths, setNPaths] = useState(300);
  const [result, setResult] = useState<BacktestResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit() {
    setLoading(true);
    setError(null);
    try {
      setResult(await runBacktest(strategyId, nPaths));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ padding: "1.5rem" }}>
      <h1 style={{ fontFamily: "'Space Grotesk',sans-serif", fontWeight: 700, fontSize: "1.1rem", marginBottom: "1rem" }}>Backtest</h1>
      <div style={{
        padding: "1.25rem", borderRadius: "12px",
        background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.06)",
        maxWidth: "640px",
      }}>
        <div style={{ color: "#6b7280", fontSize: "0.8rem", marginBottom: "1rem" }}>
          Run the backend walk-forward Monte Carlo backtest and compare in-sample vs out-of-sample performance.
        </div>
        <div style={{ marginBottom: "0.75rem" }}>
          <label style={{ display: "block", fontSize: "0.68rem", color: "#6b7280", marginBottom: "0.3rem" }}>Strategy ID</label>
          <input value={strategyId} onChange={(e) => setStrategyId(e.target.value)} style={{
            width: "100%", padding: "0.5rem 0.75rem", borderRadius: "7px",
            background: "rgba(255,255,255,0.04)", color: "#e2e8f0",
            border: "1px solid rgba(255,255,255,0.08)", fontSize: "0.8rem", outline: "none",
          }} />
        </div>
        <div style={{ marginBottom: "0.75rem" }}>
          <label style={{ display: "block", fontSize: "0.68rem", color: "#6b7280", marginBottom: "0.3rem" }}>Monte Carlo paths</label>
          <input type="number" min={50} max={1000} value={nPaths} onChange={(e) => setNPaths(Number(e.target.value))} style={{
            width: "100%", padding: "0.5rem 0.75rem", borderRadius: "7px",
            background: "rgba(255,255,255,0.04)", color: "#e2e8f0",
            border: "1px solid rgba(255,255,255,0.08)", fontSize: "0.8rem", outline: "none",
          }} />
        </div>
        <button onClick={submit} disabled={loading} style={{
          padding: "0.55rem 1.25rem", borderRadius: "8px", cursor: loading ? "wait" : "pointer",
          background: "rgba(99,102,241,0.2)", color: "#a5b4fc",
          border: "1px solid rgba(99,102,241,0.3)", fontSize: "0.8rem", fontWeight: 600,
        }}>{loading ? "Running..." : "Run Backtest"}</button>
        {error && <div style={{ marginTop: "0.85rem", fontSize: "0.72rem", color: "#fca5a5" }}>{error}</div>}
        {result && <div style={{ marginTop: "1rem", display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "0.65rem" }}>
          <Metric label="In-sample Sharpe" value={result.in_sample.sharpe.toFixed(2)} />
          <Metric label="Out-of-sample Sharpe" value={result.out_of_sample.sharpe.toFixed(2)} />
          <Metric label="Win rate" value={`${Math.round(result.win_rate * 100)}%`} />
          <Metric label="Profit factor" value={result.profit_factor.toFixed(2)} />
          <Metric label="Overfit ratio" value={result.overfitting_ratio.toFixed(2)} />
          <Metric label="Recommendation" value={result.is_overfit ? "Paper trade first" : "Eligible"} />
        </div>}
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div style={{ padding: "0.7rem", borderRadius: "8px", background: "rgba(255,255,255,0.025)", border: "1px solid rgba(255,255,255,0.06)" }}>
    <div style={{ fontSize: "0.62rem", color: "#6b7280", marginBottom: "0.2rem" }}>{label}</div>
    <div style={{ fontSize: "0.9rem", color: "#e2e8f0", fontWeight: 700 }}>{value}</div>
  </div>;
}

// SettingsPage.tsx
export function SettingsPage() {
  const [apiKey, setApiKey] = useState("");
  const [saved, setSaved] = useState(hasApiKey());

  return (
    <div style={{ padding: "1.5rem", maxWidth: "600px" }}>
      <h1 style={{ fontFamily: "'Space Grotesk',sans-serif", fontWeight: 700, fontSize: "1.1rem", marginBottom: "1.25rem" }}>Settings</h1>
      <div style={{ marginBottom: "1.5rem", padding: "1rem", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.06)" }}>
        <div style={{ fontSize: "0.62rem", color: "#6b7280", fontWeight: 700, letterSpacing: "0.08em", marginBottom: "0.7rem" }}>
          OPERATOR API ACCESS
        </div>
        <label style={{ display: "block", fontSize: "0.7rem", color: "#9ca3af", marginBottom: "0.25rem" }}>
          Read/operator API key for this browser session
        </label>
        <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} style={{
          width: "100%", padding: "0.48rem 0.75rem", borderRadius: "7px",
          background: "rgba(255,255,255,0.04)", color: "#e2e8f0",
          border: "1px solid rgba(255,255,255,0.08)", fontSize: "0.78rem",
          outline: "none",
        }} placeholder={saved ? "API key saved in browser" : "Paste X-API-Key"} />
        <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.65rem" }}>
          <button onClick={() => { saveApiKey(apiKey); setSaved(Boolean(apiKey.trim())); setApiKey(""); }} style={{
            padding: "0.45rem 0.85rem", borderRadius: "7px", cursor: "pointer",
            background: "rgba(99,102,241,0.2)", color: "#a5b4fc",
            border: "1px solid rgba(99,102,241,0.3)", fontSize: "0.72rem", fontWeight: 600,
          }}>Save Key</button>
          <button onClick={() => { saveApiKey(""); setSaved(false); setApiKey(""); }} style={{
            padding: "0.45rem 0.85rem", borderRadius: "7px", cursor: "pointer",
            background: "rgba(239,68,68,0.12)", color: "#fca5a5",
            border: "1px solid rgba(239,68,68,0.2)", fontSize: "0.72rem", fontWeight: 600,
          }}>Clear</button>
          <span style={{ alignSelf: "center", fontSize: "0.68rem", color: saved ? "#22c55e" : "#6b7280" }}>
            {saved ? "Configured" : "Not configured"}
          </span>
        </div>
      </div>
      {[
        { section: "LLM Providers", fields: [
          { label: "Anthropic API Key", env: "ANTHROPIC_API_KEY", type: "password" },
          { label: "Groq API Key (fast tier)", env: "GROQ_API_KEY", type: "password" },
          { label: "OpenAI API Key", env: "OPENAI_API_KEY", type: "password" },
        ]},
        { section: "Exchange Connections", fields: [
          { label: "Binance API Key", env: "BINANCE_API_KEY", type: "password" },
          { label: "Kraken API Key", env: "KRAKEN_API_KEY", type: "password" },
          { label: "Alpaca API Key", env: "ALPACA_API_KEY", type: "password" },
        ]},
        { section: "Risk Limits", fields: [
          { label: "Max Order Size (USD)", env: "MAX_ORDER_USD", type: "number" },
          { label: "Max Daily Loss (USD)", env: "MAX_DAILY_LOSS_USD", type: "number" },
          { label: "Min Regime Confidence", env: "MIN_REGIME_CONFIDENCE", type: "number" },
        ]},
      ].map(({ section, fields }) => (
        <div key={section} style={{ marginBottom: "1.5rem" }}>
          <div style={{ fontSize: "0.62rem", color: "#6b7280", fontWeight: 700, letterSpacing: "0.08em", marginBottom: "0.7rem" }}>
            {section}
          </div>
          {fields.map(({ label, env, type }) => (
            <div key={env} style={{ marginBottom: "0.65rem" }}>
              <label style={{ display: "block", fontSize: "0.7rem", color: "#9ca3af", marginBottom: "0.25rem" }}>
                {label} <span style={{ color: "#4b5563", fontFamily: "'JetBrains Mono',monospace", fontSize: "0.58rem" }}>${env}</span>
              </label>
              <input type={type} style={{
                width: "100%", padding: "0.48rem 0.75rem", borderRadius: "7px",
                background: "rgba(255,255,255,0.04)", color: "#e2e8f0",
                border: "1px solid rgba(255,255,255,0.08)", fontSize: "0.78rem",
                outline: "none",
              }} placeholder="Set in .env file" disabled />
            </div>
          ))}
        </div>
      ))}
      <div style={{ padding: "0.85rem", borderRadius: "8px",
        background: "rgba(251,191,36,0.06)", border: "1px solid rgba(251,191,36,0.15)",
        fontSize: "0.7rem", color: "#fbbf24" }}>
        ⚠ Settings are configured via the <code style={{ fontFamily: "'JetBrains Mono',monospace" }}>.env</code> file for security.
        Restart the server after changes.
      </div>
    </div>
  );
}

export default StrategiesPage;
