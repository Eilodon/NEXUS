# NEXUS — Regime-Adaptive AI Trading Platform

> The intelligence layer the MCP ecosystem was missing.

```
┌──────────────────────────────────────────────────────────┐
│          AI Agent (Claude / Cursor / ChatGPT)            │
└─────────────────────┬────────────────────────────────────┘
                      │  MCP Protocol
┌─────────────────────▼────────────────────────────────────┐
│                  NEXUS CORE                               │
│                                                           │
│  ┌───────────────┐      ┌──────────────────────────────┐ │
│  │ Regime Engine │      │   MCP Intelligence Layer     │ │
│  │   (Python)    │◄────►│      (TypeScript)            │ │
│  │               │      │                              │ │
│  │ • Detect      │      │ • Multi-LLM Router           │ │
│  │   regime      │      │ • Trust Ladder               │ │
│  │ • Classify    │      │ • Idempotency / Audit        │ │
│  │   signals     │      │ • Risk Guards                │ │
│  └───────┬───────┘      └──────────┬───────────────────┘ │
│          │                         │                      │
│  ┌───────▼───────┐      ┌──────────▼───────────────────┐ │
│  │Strategy       │      │    Trust Bridge              │ │
│  │Registry       │◄────►│  Research → Execution        │ │
│  │               │      │                              │ │
│  │ 74 strategies │      │ • Backtest validation        │ │
│  │ mapped to     │      │ • Regime-gated approval      │ │
│  │ regimes       │      │ • Shadow account diff        │ │
│  └───────────────┘      └──────────────────────────────┘ │
└──────────────────────┬───────────────────────────────────┘
                       │
        ┌──────────────┼──────────────┐
        │              │              │
   ┌────▼────┐   ┌─────▼────┐  ┌─────▼────┐
   │ Binance │   │  Kraken  │  │  Alpaca  │
   │  (CEX)  │   │  (CEX)   │  │  (Stock) │
   └─────────┘   └──────────┘  └──────────┘
```

## What NEXUS solves

**The 73% failure rate problem**: Existing bots fail because they use static strategies
in dynamic markets. NEXUS detects market regime in real-time and automatically switches
to the strategy most likely to perform in current conditions.

**The token economics crisis**: 70% of AI bot builders spend more on inference than
they earn from trading. NEXUS routes simple decisions to cheap models and complex
analysis to capable models — 5-10x cost reduction.

**The "set and forget" myth**: NEXUS is the first platform where automation is genuine,
not just marketing. Strategies pause, adapt, or switch automatically when regime shifts.

## Architecture

```
packages/
  regime_engine/       # Python: real-time market regime classification
  strategy-registry/   # TypeScript: 74 strategies mapped to regimes
  mcp-server/          # TypeScript: MCP with embedded intelligence
  trust-bridge/        # TypeScript: research → execution pipeline
apps/
  api/                 # FastAPI: unified REST + SSE API
  frontend/            # React 19: trading dashboard
```

## Quick Start

```bash
# Install dependencies
pnpm install
pip install -e packages/regime_engine

# Configure
cp .env.example .env
# Fill in exchange API keys, LLM keys

# Start
docker-compose up -d          # Redis + Postgres
pnpm dev                      # TypeScript services
uvicorn apps.api.main:app     # Python API
```

## Market Regimes

| Regime | Description | Preferred Strategies |
|--------|-------------|---------------------|
| `TRENDING_UP` | Strong bullish momentum | Momentum breakout, trend following |
| `TRENDING_DOWN` | Strong bearish momentum | Short momentum, inverse ETF |
| `RANGING` | Sideways, mean-reverting | Grid, DCA, mean reversion |
| `HIGH_VOLATILITY` | Explosive moves, wide spreads | Volatility arbitrage, straddles |
| `LOW_VOLATILITY` | Compressed, quiet markets | Carry, yield farming, range scalp |
| `TRANSITIONING` | Regime change detected | Reduce position, await signal |

## Revenue Model

- **Free**: 2 strategies, paper trading only, 1 exchange
- **Starter** ($29/month): 10 strategies, 3 exchanges, basic regime detection
- **Pro** ($79/month): All 74 strategies, unlimited exchanges, full adaptive mode
- **API** ($149/month): Direct API access, custom strategy injection, webhooks

## Stack

- Python 3.11+, FastAPI, pandas, scikit-learn, ta-lib
- TypeScript 5, Node 20, MCP SDK, Zod
- React 19, Vite, TailwindCSS, ECharts
- Redis (state), SQLite (audit/events), PostgreSQL (timeseries)
- Docker, Turborepo

## License

MIT — non-custodial software tool.
Users maintain full custody of funds. NEXUS never holds, transmits, or controls assets.
