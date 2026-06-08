# NEXUS Sprint 9 Production Remediation Report

This patch set remediates the audit blockers in phases, based on direct source-code changes rather than documentation claims.

## Status

- Python/API test suite: **PASS** (`36 passed`).
- Python syntax check: **PASS** for API and detector modules.
- Docker Compose YAML parse: **PASS**.
- TypeScript syntax/parsing blockers found in the audit were remediated. Full TypeScript dependency build could not be executed in this sandbox because `pnpm`/workspace dependencies are not installed and outbound registry access is unavailable.
- Docker image build could not be executed in this sandbox because Docker is unavailable.

## Phase 0 - Build/test blockers

### Fixed

- Replaced the corrupt MCP tools registry with a clean tool registration module.
- Fixed malformed toolkit SQL migration that had raw SQL outside a string literal.
- Fixed `TrustBridge` class/method corruption and moved persistence methods back into class scope.
- Added missing `packages/strategy-registry/src/types.ts`.
- Removed source imports across package boundaries in favor of workspace package imports.
- Added Node/DOM TypeScript libs in `tsconfig.base.json` for Node 20 runtime + global fetch.
- Added `.gitignore` and removed Python bytecode/cache artifacts from release payload.

## Phase 1 - API and market data correctness

### Fixed

- Added safe app state initialization for ASGI tests and non-lifespan clients.
- Fixed `/regime/BTC%2FUSDT` and related path routes by supporting path-style symbols.
- Fixed live data loader import by adding the missing underscore-package loader path.
- Production no longer silently falls back to deterministic mock data when CCXT/live data fails.
- Detector cache key now includes exchange and market profile, not only symbol.
- Detector signal computation now accepts timeframe and avoids hardcoded Kalman `1h` behavior.
- Added finite-value guards to reduce NaN/Infinity leakage in API responses.

## Phase 2 - Security and tenancy hardening

### Fixed

- API key loading now fails closed in production when no `NEXUS_API_KEY` is configured.
- Added tenant binding support via `NEXUS_API_KEY_TENANTS`.
- Positions/PnL routes no longer trust arbitrary `tenant_id` query overrides in production.
- Webhook secret verification is now fail-closed in production.
- CORS wildcard is rejected in production; explicit allowlist required.
- Rate limit client IP extraction only trusts `X-Forwarded-For` from configured trusted proxies.
- Request-size middleware now enforces streaming/chunked bodies, not only `Content-Length`.
- MCP HTTP transport now enforces scope access for `tools/call` before dispatch.
- MCP capability map now matches actual tool names.

## Phase 3 - Trading/risk path hardening

### Fixed

- Market orders now require a trusted reference price before TrustBridge risk evaluation.
- Removed fake $10,000 portfolio fallback from MCP proposal flow; live balance or explicit portfolio snapshot is required.
- Output critic/sanitization runs before pipeline execution.
- Pending proposal storage and approval flow now uses a consistent store and deletes expired/stale proposals.
- Exchange adapter interface was aligned around `placeOrder(order)`.
- Binance order fill parsing was made type-safe.
- SSI exchange support was made explicit and requires account metadata when connecting.
- Fill tracker now records only delta fills for partial orders and avoids double-counting cumulative filled quantity.
- Realized PnL is propagated onto fill records after position update.

## Phase 4 - Deployment/frontend readiness

### Fixed

- API Dockerfile now runs as a non-root user, installs curl for healthcheck, and runs uvicorn without `--reload`.
- MCP Dockerfile now uses a build/runtime multi-stage image and non-root runtime user.
- Added production frontend Dockerfile and nginx config with `/api/` reverse proxy.
- Replaced dev-only compose topology with production-oriented compose services and required env guards.
- Frontend API client now supports API key headers and fetch-based SSE streaming.
- Backtest UI now calls the backend instead of rendering a static placeholder.
- Settings UI can save/clear frontend API key locally.

## Validation commands run

```bash
PYTHONPATH=. pytest -q
# 36 passed

python -m py_compile \
  apps/api/main.py \
  apps/api/middleware.py \
  apps/api/fill_tracker.py \
  packages/regime_engine/src/detector.py \
  packages/regime-engine/src/detector.py

python - <<'PY'
from pathlib import Path
import yaml
compose = yaml.safe_load(Path('docker-compose.yml').read_text())
print(compose['services'].keys())
PY

git diff --check
```

## Known remaining items before commercial launch

These are not hidden; they require a real CI/deployment environment or external credentials.

1. Generate and commit `pnpm-lock.yaml`, then enforce `pnpm install --frozen-lockfile` in CI and Docker.
2. Run full `pnpm build`, `pnpm typecheck`, and `pnpm test` after installing workspace dependencies.
3. Run `docker compose build` and `docker compose up` in an environment with Docker.
4. Add exchange sandbox credentials and run end-to-end order lifecycle tests for Binance/Kraken/Alpaca/SSI.
5. Configure production secrets: `NEXUS_API_KEY`, `NEXUS_API_KEY_TENANTS`, `NEXUS_ENCRYPTION_KEY`, `NEXUS_HMAC_SECRET`, `NEXUS_KEK`, webhook secrets, and explicit `NEXUS_CORS_ORIGINS`.
6. Move API rate limiting to Redis/distributed storage if deploying more than one API replica.
7. Add CI gates for Python tests, TS build/typecheck, frontend build, Docker build, SAST/secret scanning, and dependency audit.

## Production verdict after this patch

This patch upgrades the project from **prototype/alpha with P0 blockers** to a **release-candidate codebase for staging validation**.

It is still not honest to call it commercially production-ready until full Node workspace builds, Docker images, live data, credentials, and sandbox order flows are validated in CI/staging.
