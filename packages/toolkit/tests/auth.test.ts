import { expect, test } from "vitest";
import { Database } from "better-sqlite3";
import { initDatabase } from "../src/db/Database";
import { AuthRegistry } from "../src/db/auth";

test("API key creation and verification", () => {
  const db = initDatabase(":memory:");
  const registry = new AuthRegistry(db);
  registry.initTables();
  const keyInfo = registry.createKey("tenant_test", "human", "trade");
  const verified = registry.verifyKey(keyInfo.rawKey);
  expect(verified).not.toBeNull();
  expect(verified?.tenantId).toBe("tenant_test");
  expect(registry.getMaskedKey(keyInfo.rawKey)).toContain("...");
});
