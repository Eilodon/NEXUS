# NEXUS Operations Runbook

## Severity Levels

| Level | Definition | Response Time | Escalation |
|-------|-----------|---------------|------------|
| P0 | Emergency stop triggered, funds at risk | Immediate | Wake owner |
| P1 | Exchange adapter down, trades failing | < 15 min | Owner alert |
| P2 | Regime detection degraded, using mock data | < 1 hour | Slack |
| P3 | Slow API, elevated latency | < 4 hours | Log ticket |

---

## P0: Emergency Stop Triggered

**Symptoms:** `nexus_emergency_stop` called or `is_stopped=1` in `emergency_state` table.

**Immediate actions:**
```bash
# 1. Verify emergency state
sqlite3 $NEXUS_DB_PATH "SELECT * FROM emergency_state;"

# 2. Check open positions
curl -H "X-API-Key: $NEXUS_API_KEY" localhost:8000/positions

# 3. Check pending proposals (may be waiting approval)
sqlite3 $NEXUS_DB_PATH "SELECT * FROM pending_proposals WHERE expires_at > strftime('%s','now')*1000;"

# 4. Review recent audit
curl -H "X-API-Key: $NEXUS_API_KEY" "localhost:8000/pnl?since_hours=1"
```

**Resolution:**
1. Manually close any open positions on exchange UI if needed
2. Identify root cause from audit log
3. Fix root cause
4. Resume: `nexus_set_autonomy("confirm")` (NOT autopilot — step up gradually)

---

## P1: Exchange Adapter Circuit Breaker Open

**Symptoms:** `nexus_circuit_breaker_opens_total{exchange="binance"} > 0` in Prometheus.

```bash
# Check health
curl -H "X-API-Key: $NEXUS_API_KEY" localhost:8000/health/detailed

# Check exchange directly
curl "https://api.binance.com/api/v3/ping"
```

**Circuit breaker behavior:** Opens after 5 consecutive failures. Resets after 60s automatically.

**Manual reset:** Restart the MCP server — adapters reinitialize on startup.

**Escalation:** If exchange is down (not NEXUS), wait. Do NOT place manual orders while
circuit is open — NEXUS may not be tracking them.

---

## P2: Regime Detection Using Mock Data

**Symptoms:** `nexus_regime_data_source_total{source="mock"}` increasing rapidly.

**Cause options:**
1. ccxt not installed (`pip install ccxt` and restart)
2. Exchange API key invalid/expired
3. Rate limit hit on exchange data API

```bash
# Check ccxt
python3 -c "import ccxt; print(ccxt.__version__)"

# Check OHLCV manually
python3 -c "
import ccxt
ex = ccxt.binance()
data = ex.fetch_ohlcv('BTC/USDT', '1h', limit=5)
print(data)
"
```

**Impact:** Regime detection still works with mock data (reproducible by symbol hash).
Strategies are selected but confidence may not reflect live market.

**Resolution:** Fix ccxt/API connectivity. Regime detector will automatically switch
back to live data on next fetch.

---

## P2: Overfitting Warning on Strategy

**Symptoms:** `/backtest/{strategy_id}` returns `is_overfit: true`.

**Definition:** Out-of-sample Sharpe < 60% of in-sample Sharpe.

**Action:** DO NOT deploy to live trading. Set to paper trading first:
```bash
# Paper trade this strategy only
nexus_set_autonomy("confirm")
# Monitor for 2 weeks before considering live
```

---

## P3: High API Latency

**Symptoms:** `nexus_regime_latency_seconds` p95 > 2.0s.

**Causes:**
- Slow CCXT exchange response (use mock temporarily)
- SQLite lock contention (check DB WAL mode: `PRAGMA journal_mode`)
- EMA/Kalman computation on large dataset (reduce `limit` param)

```bash
# Quick latency test
time curl -H "X-API-Key: $NEXUS_API_KEY" "localhost:8000/regime/BTC%2FUSDT"

# DB WAL mode check
sqlite3 $NEXUS_DB_PATH "PRAGMA journal_mode;"
# Should return "wal" — if not: PRAGMA journal_mode=WAL;
```

---

## Monitoring Checklist (daily)

```bash
# 1. Health
curl -H "X-API-Key: $NEXUS_API_KEY" localhost:8000/health

# 2. Positions (no zombie positions)
curl -H "X-API-Key: $NEXUS_API_KEY" localhost:8000/positions

# 3. Daily P&L
curl -H "X-API-Key: $NEXUS_API_KEY" "localhost:8000/pnl?since_hours=24"

# 4. Stale orders check
sqlite3 $NEXUS_DB_PATH "SELECT * FROM order_tracking WHERE stale_flagged=1;"

# 5. Pending proposals (shouldn't be waiting > 5 minutes)
sqlite3 $NEXUS_DB_PATH "
  SELECT id, created_at, expires_at,
    ROUND((expires_at - strftime('%s','now')*1000)/60000.0, 1) as minutes_remaining
  FROM pending_proposals;
"

# 6. Prometheus metrics
curl localhost:8000/metrics | grep nexus_bridge_decisions
```

---

## Database Maintenance

```bash
# Backup (do before any maintenance)
cp $NEXUS_DB_PATH $NEXUS_DB_PATH.backup.$(date +%Y%m%d)

# Vacuum (reclaim space after deletes)
sqlite3 $NEXUS_DB_PATH "VACUUM;"

# Check table sizes
sqlite3 $NEXUS_DB_PATH "
  SELECT name, COUNT(*) as rows
  FROM sqlite_master
  JOIN (
    SELECT 'bridge_audit' as t UNION SELECT 'order_fills' UNION
    SELECT 'pending_proposals' UNION SELECT 'idempotency_cache'
  ) ON name=t
  GROUP BY name;
"

# Prune old audit entries (keep 90 days)
sqlite3 $NEXUS_DB_PATH "
  DELETE FROM bridge_audit WHERE created_at < strftime('%s','now')*1000 - 90*86400000;
  DELETE FROM idempotency_cache WHERE created_at < strftime('%s','now')*1000 - 86400000;
"
```

---

## Key Rotation

**API keys:**
```bash
# Generate new key
NEW_KEY=$(python3 -c "import secrets; print(secrets.token_urlsafe(32))")
# Update .env: NEXUS_API_KEY=old_key,new_key  (comma-separated for zero-downtime)
# Update all clients to use new key
# Remove old key from NEXUS_API_KEY
```

**Encryption key rotation:**
```bash
# 1. Export all credentials (will decrypt with current key)
# 2. Update NEXUS_ENCRYPTION_KEY in .env
# 3. Re-import credentials (will encrypt with new key)
# WARNING: Must do atomically — partial rotation = locked-out credentials
```

---

## Emergency Contacts

| Role | When to contact |
|------|----------------|
| Exchange support | API issues, unexpected fills, account issues |
| Owner | P0 incidents, >$500 unexpected loss |

---

## Post-Incident Checklist

- [ ] Root cause identified
- [ ] Immediate mitigation documented
- [ ] Audit log reviewed
- [ ] Open positions reconciled
- [ ] P&L impact calculated
- [ ] Prevention added to codebase (test/guard)
- [ ] Runbook updated if new scenario discovered
