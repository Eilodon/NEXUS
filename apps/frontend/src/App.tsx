import { Routes, Route, NavLink } from "react-router-dom";
import Dashboard from "./pages/Dashboard";
import StrategiesPage from "./pages/StrategiesPage";
import BacktestPage from "./pages/BacktestPage";
import SettingsPage from "./pages/SettingsPage";

const NAV_ITEMS = [
  { to: "/", label: "Dashboard", exact: true },
  { to: "/strategies", label: "Strategies" },
  { to: "/backtest", label: "Backtest" },
  { to: "/settings", label: "Settings" },
];

export default function App() {
  return (
    <div style={{ display: "flex", minHeight: "100vh", background: "#0a0b0e", color: "#e2e8f0" }}>
      {/* Sidebar */}
      <nav style={{
        width: "200px", flexShrink: 0,
        borderRight: "1px solid rgba(255,255,255,0.06)",
        padding: "1.25rem 0",
        display: "flex", flexDirection: "column",
        background: "rgba(10,11,14,0.98)",
        position: "sticky", top: 0, height: "100vh",
      }}>
        {/* Logo */}
        <div style={{
          display: "flex", alignItems: "center", gap: "0.6rem",
          padding: "0 1.25rem 1.5rem",
          borderBottom: "1px solid rgba(255,255,255,0.06)",
          marginBottom: "0.75rem",
        }}>
          <div style={{
            width: "30px", height: "30px", borderRadius: "8px",
            background: "linear-gradient(135deg, #6366f1, #8b5cf6)",
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: "0.8rem", fontWeight: 800, color: "white",
            fontFamily: "'Space Grotesk', sans-serif",
          }}>N</div>
          <div>
            <div style={{ fontFamily: "'Space Grotesk', sans-serif", fontWeight: 700, fontSize: "0.95rem" }}>NEXUS</div>
            <div style={{ fontSize: "0.58rem", color: "#4b5563" }}>v0.1.0</div>
          </div>
        </div>

        {/* Nav links */}
        <div style={{ flex: 1, padding: "0 0.75rem", display: "flex", flexDirection: "column", gap: "0.2rem" }}>
          {NAV_ITEMS.map(({ to, label, exact }) => (
            <NavLink
              key={to}
              to={to}
              end={exact}
              style={({ isActive }) => ({
                display: "flex", alignItems: "center",
                padding: "0.55rem 0.75rem",
                borderRadius: "8px", fontSize: "0.82rem", fontWeight: 500,
                textDecoration: "none",
                background: isActive ? "rgba(99,102,241,0.12)" : "transparent",
                color: isActive ? "#a5b4fc" : "#6b7280",
                border: isActive ? "1px solid rgba(99,102,241,0.2)" : "1px solid transparent",
                transition: "all 0.15s",
              })}
            >
              {label}
            </NavLink>
          ))}
        </div>

        {/* Bottom status */}
        <div style={{ padding: "0.75rem 1.25rem", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
            <div style={{ width: "6px", height: "6px", borderRadius: "50%", background: "#22c55e", boxShadow: "0 0 6px #22c55e" }} />
            <span style={{ fontSize: "0.65rem", color: "#4b5563" }}>API Connected</span>
          </div>
        </div>
      </nav>

      {/* Main content */}
      <main style={{ flex: 1, overflow: "auto" }}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/strategies" element={<StrategiesPage />} />
          <Route path="/backtest" element={<BacktestPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Routes>
      </main>
    </div>
  );
}
