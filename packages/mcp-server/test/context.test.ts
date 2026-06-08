import { expect, test } from "vitest";
import { RequestContext } from "@nexus/toolkit";

test("RequestContext instantiation", () => {
  const ctx = new RequestContext({ requestId: "1", tenantId: "t1", keyId: "k1", actor: "human", scope: "trade", startedAt: Date.now() });
  expect(ctx.tenantId).toBe("t1");
});
