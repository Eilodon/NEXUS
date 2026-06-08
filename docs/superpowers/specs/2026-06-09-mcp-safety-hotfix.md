---
SPEC_APPROVED: true
---

# NEXUS MCP Safety & Functional Outage Hotfix

**Goal:** Khắc phục đứt gãy chức năng giao tiếp nội bộ (404/401) giữa MCP Server và FastAPI, đồng thời vá lỗ hổng nghiêm trọng cho phép `nexus_set_autonomy` vô hiệu hoá Emergency Stop.
**Context:** Quá trình Audit Phase 1 & 2 đã phát hiện Hệ thống MCP hoàn toàn mù thông tin do sai endpoint `/regime/{symbol}` và thiếu `X-API-Key`. Đồng thời, Emergency Stop có thể bị bypass một cách vô ý. Đây là Hotfix bắt buộc phải triển khai trước khi tiếp tục Phase 3.

## Requirements

1. **Fix MCP 404/401 Outage (Communication Restored)**:
   - Sửa hàm `fetchJson` trong `packages/mcp-server/src/tools/index.ts` để nhận thêm tham số `headers` hoặc tự động chèn `X-API-Key` từ một biến môi trường nội bộ (`NEXUS_INTERNAL_API_KEY`).
   - Sửa toàn bộ lời gọi endpoint `/regime/${encodeURIComponent(symbol)}` thành `/regime/by-symbol/${encodeURIComponent(symbol)}` trong MCP Tools.

2. **Hard Fail-Closed Emergency Stop (Safety Freeze)**:
   - Cắt bỏ hoàn toàn dòng lệnh gọi `clearEmergencyStop()` và `bridge.setSafetyState({ emergencyStopped: false })` bên trong tool `nexus_set_autonomy` (`packages/mcp-server/src/tools/index.ts`).
   - Yêu cầu `nexus_set_autonomy` throw error nếu cố gắng chuyển sang `confirm/auto/autopilot` trong khi Emergency Stop đang Active.
   - Tạo tool mới `nexus_clear_emergency_stop` yêu cầu Scope Admin hoặc chỉ định rõ ràng, có ghi log Audit.
   - Thêm phương thức `assertCanExecuteTrade` vào `SafetyStateService` (`packages/toolkit/src/db/safety.ts`) và đảm bảo `TradingPipeline` gọi nó trước khi approve bất kỳ lệnh nào.

3. **Frontend API Fix (Optional nhưng Recommended)**:
   - Sửa lại route fetch `/regime/` trong `apps/frontend/src/lib/api.ts` thành `/regime/by-symbol/` để Frontend cũng xem được dữ liệu. (Vấn đề `localStorage` sẽ được giải quyết sau bằng BFF ở cuối Phase 2).

## Risk Assessment (audit-design)
<!-- audit-design: DO NOT DUPLICATE — update this section, do not append a second one -->
<!-- last-run: 2026-06-09 | trigger: NORMAL -->

**Tier:** 2 | **Date:** 2026-06-09

### Failure Modes
1. Missing Internal Key at Runtime — MCP Server lacks `NEXUS_INTERNAL_API_KEY` in environment -> MCP server calls still fail with 401 Unauthorized — HIGH — mitigation in plan: NO (Need explicit Env declaration).
2. Stuck Pending Proposals — `nexus_set_autonomy` blocks state transitions if Emergency Stop is active but fails to clear existing pending proposals -> AI Agent gets stuck proposing trades that immediately fail upon approval — MED — mitigation in plan: NO.
3. Incomplete Safety Gate — `assertCanExecuteTrade` is implemented in `SafetyStateService` but `TradingPipeline` has a bypass condition (e.g., specific autonomy levels) -> Trades execute despite Emergency Stop — HIGH — mitigation in plan: YES.

### Layer Signals
L1 Logic: Is there a race condition between `nexus_clear_emergency_stop` and pending trade proposals in the pipeline?
L4 Integration: Internal API key used by `fetchJson` might not match the key-hash logic expected by `verify_api_key` in FastAPI (which checks SQLite `api_keys` table).
L5 Security: How is `NEXUS_INTERNAL_API_KEY` injected into the MCP server container securely without hardcoding?

### Assumptions to Verify
- **ASSUMED:** MCP Server has access to a statically defined or injected environment variable containing the valid internal API key that is also registered in the `api_keys` database table.
- **ASSUMED:** AI Agent knows how to call the new `nexus_clear_emergency_stop` tool when faced with a "blocked" error, rather than looping endlessly.

### Abductive Hypotheses
Abductive 1: If the Internal API Key check requires a database hit per request, injecting it into every MCP fetch will DDoS the SQLite database, causing `database is locked` errors.
Abductive 2: `nexus_clear_emergency_stop` tool could be spammed by an AI agent if not strictly gated by human-in-the-loop, creating an adversarial loop of stop -> clear -> stop.

### Gate Result
<!-- PASS | PASS WITH FLAGS | HOLD -->
PASS WITH FLAGS — proceed; writing-plans MUST include mitigation for HIGH findings (Explicit Env injection, verify SQLite auth overhead).
