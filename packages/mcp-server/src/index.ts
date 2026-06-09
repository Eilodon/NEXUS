/**
 * NEXUS MCP Server Entry Point — Upgraded
 * =========================================
 * P0 fix: Now uses createNexusRuntime() which properly:
 *   - Initializes SQLite database
 *   - Initializes credential encryption
 *   - Wires adapter registry into pipeline (orders actually execute)
 *   - Registers graceful shutdown handlers
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createNexusRuntime } from "./core.js";
import { createHttpMcpTransport } from "./transport/httpTransport.js";
import { AuthRegistry } from "@nexus/toolkit";

async function main(): Promise<void> {
  const runtime = await createNexusRuntime();

  // Sprint 11 Item #10: HTTP transport when NEXUS_HTTP_PORT is set
  // Otherwise fall back to stdio (local Claude Desktop mode)
  const httpPort = process.env.NEXUS_HTTP_PORT ? parseInt(process.env.NEXUS_HTTP_PORT, 10) : null;

  if (httpPort) {
    // T9: Wire AuthRegistry for DB-backed auth verification
    // Scope and tenant come from DB — never derived from key string
    const authRegistry = new AuthRegistry(runtime.db);
    authRegistry.initTables();

    // Legacy env keys (transitional fallback — remove after migration)
    const rawKeys = process.env.NEXUS_API_KEY ?? "";
    const validKeys = new Set<string>(
      rawKeys.split(",").map((k: string) => k.trim()).filter((k: string) => k.length > 0)
    );

    if (!authRegistry && validKeys.size === 0) {
      console.error("[NEXUS] FATAL: NEXUS_HTTP_PORT set but no auth configured.");
      process.exit(1);
    }

    const { url, stop } = await createHttpMcpTransport(runtime.server, {
      port: httpPort,
      host: process.env.NEXUS_HTTP_HOST ?? "0.0.0.0",
      // T9: Registry-backed verifier takes precedence over legacy env keys
      verifyApiKey: (rawKey: string) => authRegistry.verifyKey(rawKey),
      validApiKeys: validKeys.size > 0 ? validKeys : undefined,
      version: "0.4.0",
    });

    console.error(`[NEXUS] HTTP MCP server running at ${url}`);
    console.error("[NEXUS] Scoped API keys:");
    console.error("  nexus:read  → market data + portfolio (no trade execution)");
    console.error("  nexus:trade → full trading access");
    console.error("  nexus:admin → operator access including emergency stop + DEK rotation");

    // Graceful shutdown already registered in core.ts; also stop HTTP server
    const originalHandler = process.listeners("SIGTERM")[0] as (() => void) | undefined;
    process.removeAllListeners("SIGTERM");
    process.on("SIGTERM", async () => {
      console.error("[NEXUS] SIGTERM — stopping HTTP server...");
      await stop().catch(() => {});
      if (originalHandler) originalHandler();
    });
  } else {
    // stdio mode — local Claude Desktop / Cursor
    console.error("[NEXUS] stdio transport (local mode). Set NEXUS_HTTP_PORT for hosted deployment.");
    const transport = new StdioServerTransport();
    await runtime.connect(transport);
  }
}

main().catch((err: unknown) => {
  console.error("[NEXUS] Fatal error:", err);
  process.exit(1);
});
