# NEXUS Context7 Dependency/API Audit

Scope: patched `NEXUS-sprint9-production-patched.zip`.

Validation executed locally:

```bash
PYTHONPATH=. pytest -q
# 36 passed
python -m py_compile apps/api/main.py apps/api/middleware.py apps/api/fill_tracker.py \
  packages/regime_engine/src/detector.py packages/regime-engine/src/detector.py
# OK
```

Context7 libraries checked:

- FastAPI `/fastapi/fastapi`
- Model Context Protocol TypeScript SDK `/modelcontextprotocol/typescript-sdk`
- Zod `/colinhacks/zod`

Key result: Python/API is healthier than the previous version, but the project is not yet commercial-production-ready because dependency resolution is not reproducible and MCP/Zod APIs are exposed to current-docs drift without a lockfile or migration plan.

## Critical findings

1. No lockfile / no constraints file. Docker builds use non-frozen installs.
2. MCP SDK code is legacy-style relative to current Context7 docs that show `registerTool` and Zod v4 examples.
3. Zod is pinned as `^3.23.0`; Context7 docs for library-author compatibility reference `^3.25.0 || ^4.0.0` for dual Zod 3/4 support.
4. FastAPI route/cors/lifespan patterns are broadly aligned with Context7, but Python deps are lower-bound-only and therefore non-deterministic.
5. RequestSizeLimitMiddleware can break SSE/StreamingResponse in Starlette/FastAPI current runtime under TestClient with `Unexpected message received: http.request`.
6. Frontend proxy misses `/backtest`; production nginx proxies `/api`, dev Vite does not proxy all backend paths.
7. Runtime images include old observability image pins: `prom/prometheus:v2.51.0` while public current info lists Prometheus v3.11.2 as latest in 2026.

## Recommended remediation

- Commit `pnpm-lock.yaml` and use `pnpm install --frozen-lockfile` in all Node Dockerfiles.
- Add Python constraints/lock via `uv.lock`, `poetry.lock`, or `requirements-lock.txt` generated from `pyproject.toml`.
- Choose MCP strategy:
  - short-term: exact-pin `@modelcontextprotocol/sdk` and `zod` versions known to support `server.tool` raw-shape schemas;
  - medium-term: migrate to current `registerTool(name, { inputSchema: z.object(...) }, handler)` and Zod v4-compatible schema imports.
- Raise `zod` minimum to at least `^3.25.0` if supporting Zod 3/4 compatibility, or pin to Zod 4 and migrate.
- Rewrite RequestSizeLimitMiddleware as pass-through receive wrapper instead of pre-consuming/replaying body; skip body counting for GET/SSE.
- Add frontend dev proxy entries for `/backtest`, `/positions`, `/pnl`, `/metrics`, `/intelligence`, `/webhook` where applicable.
- Run `pnpm install && pnpm build && pnpm test && pnpm typecheck` in CI with dependency cache disabled once to validate current registry state.
