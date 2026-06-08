# NEXUS — MCP Integration Guide

## Connect to Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS):

```json
{
  "mcpServers": {
    "nexus-trading": {
      "command": "node",
      "args": ["/path/to/nexus-trading/packages/mcp-server/dist/index.js"],
      "env": {
        "NEXUS_API_URL": "http://localhost:8000",
        "NEXUS_AUTONOMY_LEVEL": "confirm",
        "NEXUS_RISK_PRESET": "standard",
        "NEXUS_ENCRYPTION_KEY": "your-32-byte-hex-key",
        "NEXUS_TENANT_ID": "default",
        "ANTHROPIC_API_KEY": "sk-ant-...",
        "GROQ_API_KEY": "gsk_...",
        "BINANCE_API_KEY": "optional",
        "BINANCE_SECRET": "optional"
      }
    }
  }
}
```

Windows path: `%APPDATA%\Claude\claude_desktop_config.json`

## Available MCP Tools

Once connected, your AI agent can use these tools:

### Market Intelligence
| Tool | Description |
|------|-------------|
| `nexus_get_regime` | Current market regime for a symbol |
| `nexus_get_strategy` | Best strategy recommendations |
| `nexus_analyze_market` | Natural language market analysis |

### Trade Execution  
| Tool | Description |
|------|-------------|
| `nexus_propose_trade` | Propose a trade (goes through Trust Bridge) |
| `nexus_approve_trade` | Approve a pending trade (when in confirm mode) |

### System Control
| Tool | Description |
|------|-------------|
| `nexus_set_autonomy` | Change autonomy level |
| `nexus_get_audit` | View recent trade decisions |
| `nexus_emergency_stop` | Halt all trading immediately |

## Example Conversations

**Check regime:**
> "What's the current market regime for BTC/USDT?"

**Get strategy:**
> "Which strategy should I run for BTC right now?"

**Propose trade:**
> "I want to buy 0.01 BTC at market price based on the momentum signal"

**Check safety:**
> "Show me the last 10 trade decisions in the audit log"

**Emergency:**
> "Stop all trading immediately, market is crashing"

## Autonomy Levels

| Level | Behavior |
|-------|----------|
| `observe` | No trades execute. Watch-only. |
| `confirm` | Every trade requires your approval. |
| `auto` | Executes automatically unless regime unclear. |
| `autopilot` | Fully autonomous within risk limits. |

**Recommendation**: Start with `confirm` mode until you trust the system.

## Risk Presets

```bash
# Conservative (default for new users)
NEXUS_RISK_PRESET=conservative
# Max order: $500, Max daily loss: $200, Min confidence: 65%

# Standard  
NEXUS_RISK_PRESET=standard
# Max order: $2000, Max daily loss: $1000, Min confidence: 55%

# Aggressive
NEXUS_RISK_PRESET=aggressive
# Max order: $10000, Max daily loss: $5000, Min confidence: 45%
```

## Starting the Stack

```bash
# 1. Start Python API (regime detection + strategy selection)
cd nexus-trading
uvicorn apps.api.main:app --reload --port 8000

# 2. Build and start MCP server
pnpm build
node packages/mcp-server/dist/index.js

# 3. (Optional) Start frontend dashboard
cd apps/frontend && pnpm dev
# Open http://localhost:5173
```

## Architecture Diagram

```
Your Message in Claude
        │
        ▼
  NEXUS MCP Server
  ┌─────────────────────────────────┐
  │                                 │
  │  nexus_propose_trade            │
  │       │                         │
  │       ▼                         │
  │  [1] Fetch Regime (API:8000)    │
  │       │                         │
  │       ▼                         │
  │  [2] Select Strategy            │
  │       │                         │
  │       ▼                         │
  │  [3] Trust Bridge evaluate()    │
  │       │                         │
  │       ├─► BLOCKED? → Explain    │
  │       │                         │
  │       └─► APPROVED? → Execute   │
  │                │                │
  │                ▼                │
  │         Exchange Adapter        │
  │    (Binance / Kraken / Alpaca)  │
  └─────────────────────────────────┘
        │
        ▼
  Order placed on your exchange
  (your keys, your account, your funds)
```

## Security Notes

- NEXUS never holds, transmits, or custodies funds
- API keys encrypted at rest with AES-256-GCM
- All decisions logged in immutable audit trail
- Hard risk limits cannot be bypassed by AI prompts
- Pending proposals expire after 5 minutes
