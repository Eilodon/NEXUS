# NEXUS Monitoring Setup

## Overview

NEXUS exposes Prometheus metrics at `/metrics`. This guide covers:
- Prometheus scrape config
- Grafana dashboard JSON
- Alert rules
- Key metrics to watch

---

## Prometheus Config

Add to `prometheus.yml`:

```yaml
scrape_configs:
  - job_name: nexus_api
    static_configs:
      - targets: ['localhost:8000']
    metrics_path: /metrics
    scheme: http
    params:
      auth: []
    # Note: if NEXUS_API_KEY is set, add:
    # authorization:
    #   credentials_file: /etc/prometheus/nexus_key.txt
    scrape_interval: 15s
    scrape_timeout: 10s
```

---

## Key Metrics Reference

### Regime Detection
| Metric | Type | Alert When |
|--------|------|-----------|
| `nexus_regime_requests_total{status="error"}` | Counter | Rate > 1/min |
| `nexus_regime_latency_seconds` | Histogram | p95 > 2.0s |
| `nexus_regime_data_source_total{source="mock"}` | Counter | Rate increases > 10/min |
| `nexus_regime_detected_total` | Counter | (monitor for distribution) |

### Trust Bridge
| Metric | Type | Alert When |
|--------|------|-----------|
| `nexus_bridge_decisions_total{outcome="blocked"}` | Counter | Sudden spike |
| `nexus_bridge_decisions_total{outcome="approved"}` | Counter | Monitor trend |
| `nexus_pending_proposals` | Gauge | > 5 (proposals not being approved) |

### Exchange
| Metric | Type | Alert When |
|--------|------|-----------|
| `nexus_circuit_breaker_opens_total` | Counter | Any increment |
| `nexus_exchange_requests_total{status="error"}` | Counter | Rate > 5/min |
| `nexus_exchange_latency_seconds` | Histogram | p95 > 3.0s |

### LLM Router (Cost Control)
| Metric | Type | Alert When |
|--------|------|-----------|
| `nexus_llm_cost_usd_total` | Counter | Monthly projection > $5 |
| `nexus_llm_requests_total{tier="power"}` | Counter | Rate > 10/hr (expensive tier) |

### System
| Metric | Type | Alert When |
|--------|------|-----------|
| `nexus_active_detectors` | Gauge | > 100 (memory concern) |
| `nexus_db_size_bytes` | Gauge | > 500MB |
| `nexus_uptime_seconds` | Gauge | Resets (unexpected restart) |

---

## Grafana Dashboard JSON

Save as `nexus-dashboard.json` and import in Grafana:

```json
{
  "title": "NEXUS Trading Platform",
  "panels": [
    {
      "title": "Regime Detection Rate",
      "type": "timeseries",
      "targets": [
        {"expr": "rate(nexus_regime_requests_total{status='ok'}[5m])", "legendFormat": "Success"},
        {"expr": "rate(nexus_regime_requests_total{status='error'}[5m])", "legendFormat": "Errors"}
      ]
    },
    {
      "title": "Regime Distribution (last hour)",
      "type": "piechart",
      "targets": [
        {"expr": "increase(nexus_regime_detected_total[1h])", "legendFormat": "{{regime}}"}
      ]
    },
    {
      "title": "API Latency p95",
      "type": "timeseries",
      "targets": [
        {"expr": "histogram_quantile(0.95, rate(nexus_regime_latency_seconds_bucket[5m]))", "legendFormat": "Regime p95"},
        {"expr": "histogram_quantile(0.95, rate(nexus_exchange_latency_seconds_bucket[5m]))", "legendFormat": "Exchange p95"}
      ]
    },
    {
      "title": "Trust Bridge Decisions",
      "type": "barchart",
      "targets": [
        {"expr": "increase(nexus_bridge_decisions_total[1h])", "legendFormat": "{{outcome}}"}
      ]
    },
    {
      "title": "LLM Cost (USD, cumulative)",
      "type": "stat",
      "targets": [
        {"expr": "nexus_llm_cost_usd_total"}
      ]
    },
    {
      "title": "Circuit Breaker Opens",
      "type": "stat",
      "thresholds": {"steps": [{"color": "green", "value": 0}, {"color": "red", "value": 1}]},
      "targets": [
        {"expr": "increase(nexus_circuit_breaker_opens_total[24h])"}
      ]
    },
    {
      "title": "Pending Proposals",
      "type": "gauge",
      "thresholds": {"steps": [{"color": "green", "value": 0}, {"color": "yellow", "value": 3}, {"color": "red", "value": 10}]},
      "targets": [
        {"expr": "nexus_pending_proposals"}
      ]
    },
    {
      "title": "Data Source (Live vs Mock)",
      "type": "piechart",
      "targets": [
        {"expr": "increase(nexus_regime_data_source_total[1h])", "legendFormat": "{{source}}"}
      ]
    }
  ]
}
```

---

## Alert Rules (Prometheus AlertManager)

```yaml
groups:
  - name: nexus_critical
    rules:
      - alert: NexusEmergencyStopPossible
        expr: increase(nexus_circuit_breaker_opens_total[5m]) > 0
        for: 0m
        labels: { severity: critical }
        annotations:
          summary: "Exchange circuit breaker opened — trades may be failing"

      - alert: NexusRegimeAPIDown
        expr: rate(nexus_regime_requests_total{status="ok"}[5m]) == 0
        for: 5m
        labels: { severity: critical }
        annotations:
          summary: "Regime API producing no successful results for 5 minutes"

      - alert: NexusMockDataOnly
        expr: increase(nexus_regime_data_source_total{source="mock"}[10m]) > 50
        for: 10m
        labels: { severity: warning }
        annotations:
          summary: "Regime detection using mock data — check CCXT connectivity"

      - alert: NexusHighPendingProposals
        expr: nexus_pending_proposals > 5
        for: 5m
        labels: { severity: warning }
        annotations:
          summary: "5+ proposals awaiting human approval for > 5 minutes"

      - alert: NexusLLMCostSpike
        expr: rate(nexus_llm_cost_usd_total[1h]) * 24 * 30 > 10
        for: 15m
        labels: { severity: warning }
        annotations:
          summary: "LLM cost projection > $10/month — check tier routing"
```

---

## Quick Verification

After deploying, verify metrics are flowing:

```bash
# Check metrics endpoint
curl localhost:8000/metrics | head -50

# Verify specific metrics exist
curl -s localhost:8000/metrics | grep "nexus_regime_requests_total"
curl -s localhost:8000/metrics | grep "nexus_bridge_decisions_total"
curl -s localhost:8000/metrics | grep "nexus_llm_cost"

# Force some traffic to populate metrics
for i in {1..5}; do
  curl -s -H "X-API-Key: $NEXUS_API_KEY" "localhost:8000/regime/BTC%2FUSDT" > /dev/null
done
curl -s localhost:8000/metrics | grep nexus_regime
```
