import { describe, expect, it } from "vitest";
import { AuthRegistry, initDatabase } from "@nexus/toolkit";
import { EventEmitter } from "events";

describe("HTTP MCP auth registry integration", () => {
  it("authenticates a registry key without deriving scope from the key string", async () => {
    const db = initDatabase(":memory:");
    const registry = new AuthRegistry(db);
    registry.initTables();

    const created = registry.createKey("tenant_a", "operator", "trade");
    const transport = await import("../src/transport/httpTransport.js");
    const auth = await transport.authenticateBearerToken(`Bearer ${created.rawKey}`, {
      verifyApiKey: (rawKey: string) => registry.verifyKey(rawKey),
    });

    expect(auth).toMatchObject({
      keyId: created.keyId,
      tenantId: "tenant_a",
      actor: "operator",
      scope: "nexus:trade",
    });
  });

  it("rejects revoked registry keys", async () => {
    const db = initDatabase(":memory:");
    const registry = new AuthRegistry(db);
    registry.initTables();

    const created = registry.createKey("tenant_a", "operator", "trade");
    db.prepare("UPDATE api_keys SET status = 'revoked' WHERE key_id = ?").run(created.keyId);

    const transport = await import("../src/transport/httpTransport.js");
    const auth = await transport.authenticateBearerToken(`Bearer ${created.rawKey}`, {
      verifyApiKey: (rawKey: string) => registry.verifyKey(rawKey),
    });

    expect(auth).toBeNull();
  });
});

// T2 — TDD: readBody must reject oversized requests
describe("readBody size cap", () => {
  it("rejects oversized Content-Length with REQUEST_TOO_LARGE", async () => {
    const { readBodyForTest } = await import("../src/transport/httpTransport.js");

    // Simulate IncomingMessage with large Content-Length
    const fakeReq = new EventEmitter() as any;
    fakeReq.headers = { "content-length": "999999999" };
    fakeReq.destroy = () => {};

    await expect(readBodyForTest(fakeReq, 262144)).rejects.toThrow("REQUEST_TOO_LARGE");
  });

  it("rejects chunked body that exceeds limit mid-stream", async () => {
    const { readBodyForTest } = await import("../src/transport/httpTransport.js");

    const fakeReq = new EventEmitter() as any;
    fakeReq.headers = {};
    fakeReq.destroy = () => {};

    const promise = readBodyForTest(fakeReq, 10); // 10 byte limit

    // Emit a 20-byte chunk
    fakeReq.emit("data", Buffer.alloc(20, "x"));

    await expect(promise).rejects.toThrow("REQUEST_TOO_LARGE");
  });
});
