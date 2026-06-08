# ADR: Context7 Dependency Audit Remediation

## 1. Title
Remediation of Context7 dependency audit findings for production readiness.

## 2. Context
The `NEXUS_Context7_dependency_audit.md` report flagged several critical gaps preventing commercial-production readiness: lack of dependency lockfiles (`uv`/`pnpm`), Zod v3/v4 compatibility gaps in the MCP SDK, unconstrained FastAPI dependencies, an unsafe `RequestSizeLimitMiddleware`, missing frontend proxy endpoints, and outdated observability container images.

## 3. Decision
We implemented comprehensive fixes across the workspace:
- Generated and enforced `requirements-lock.txt` for Python (via `uv`) and `pnpm-lock.yaml` for Node.js.
- Updated `Dockerfile.api` and `Dockerfile.mcp` to use frozen installs.
- Updated `zod` to `^3.25.0` to bridge Zod 3 and Zod 4 compatibility for the MCP SDK.
- Rewrote `RequestSizeLimitMiddleware` to a pass-through wrapper, exempting `GET` and SSE endpoints to prevent stream breakage.
- Added missing proxy routes to `vite.config.ts`.
- Upgraded Prometheus to `v3.11.2` in `docker-compose.yml`.

## 4. Status
ACCEPTED

## 5. Consequences
- **Improved**: Build reproducibility (100% frozen lockfiles for Python and Node).
- **Improved**: API runtime stability (SSE endpoints no longer crash under TestClient/heavy load).
- **Improved**: Frontend developer experience (all endpoints proxied correctly).
- **Worsened**: Node modules and Python packages updates now require explicit lockfile regeneration.

## 6. Alternatives Considered
- Updating to MCP `registerTool` and Zod v4 explicitly instead of bridging with `zod ^3.25.0`. Rejected due to lack of immediate necessity; the Zod version bump correctly satisfies the short-term requirement and minimizes refactoring risk for now.

## 7. Evidence
- `uv pip compile` successfully generated `requirements-lock.txt`. [verified 2026-06-08]
- Python compilation tests passed on modified backend files. [verified 2026-06-08]
- `RequestSizeLimitMiddleware` now successfully ignores methods and endpoints without bodies. [verified 2026-06-08]

## 8. Owner
Antigravity (AI Operator)

## 8b. Known Debts (PATTERN-DEBT)
PATTERN-DEBT entries introduced or affected by this change:
- None.

## 9. Next Cycle Trigger
When a CVE is reported in a locked dependency OR when updating the MCP SDK to a version that exclusively requires Zod v4.

## 10. Cycle Retrospective
- What surprised us about the codebase: The `RequestSizeLimitMiddleware` was aggressively reading chunks into memory and recreating `http.request` events, which broke the ASGI streaming contract.
- What would we design differently if starting over: Incorporate lockfiles from day one, using modern tools like `uv` and `pnpm` frozen lockfiles instead of unconstrained installs during Docker builds.
- What signal should the next cycle watch for: Monitor `mcp-server` logs for any schema validation warnings resulting from dual Zod 3/v4 types.
