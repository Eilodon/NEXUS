/**
 * NEXUS HTTP MCP Transport — StreamableHTTPServerTransport
 * =========================================================
 * Ported from Fortuna Sprint 5 ADR-S4-002.
 *
 * Enables NEXUS to run as a hosted/SaaS MCP server:
 *   NEXUS_HTTP_PORT=3001 → starts HTTP transport instead of stdio
 *   No NEXUS_HTTP_PORT → stdio mode (local Claude Desktop)
 *
 * Auth flow:
 *   Request → parse Authorization: Bearer <nexus_<scope>_<token>>
 *   → parseScopeFromApiKey() → enforce toolset access by scope
 *   → dispatch to McpServer
 *
 * Endpoints:
 *   POST /mcp         → JSON-RPC (tools/call, tools/list, initialize)
 *   GET  /mcp         → SSE stream (server-to-client notifications)
 *   GET  /health      → { status: "ok", version, transport: "http" }
 *   POST /sessions    → create new scoped session (returns session token)
 *
 * Mode: stateless (sessionIdGenerator: undefined) — all state in SQLite.
 */

import { AsyncLocalStorage } from "async_hooks";
import { createServer, type IncomingMessage, type ServerResponse } from "http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isToolAllowedForScope, parseScopeFromApiKey, type NexusScope } from "../capability_contract.js";
import type { KeyScope } from "@nexus/toolkit";

export interface HttpTransportConfig {
  port: number;
  host?: string;
  /** Legacy fallback keys. Production deployments should use verifyApiKey. */
  validApiKeys?: Set<string>;
  /** Registry-backed verifier. Scope and tenant come from verified state, not from key text. */
  verifyApiKey?: AuthVerifier;
  /** Server version for /health */
  version?: string;
}

export interface HttpTransportResult {
  transport: StreamableHTTPServerTransport;
  url: string;
  stop: () => Promise<void>;
}

export interface AuthContext {
  apiKey: string;
  scope: NexusScope;
  tenantId: string;
  keyId: string;
  actor: string;
}

export type VerifiedApiKey = {
  keyId: string;
  tenantId: string;
  scope: KeyScope;
  actor: string;
};

export type AuthVerifier = (apiKey: string) => VerifiedApiKey | null | Promise<VerifiedApiKey | null>;

const httpAuthStorage = new AsyncLocalStorage<AuthContext>();

export function getCurrentHttpAuth(): AuthContext | undefined {
  return httpAuthStorage.getStore();
}

function toNexusScope(scope: KeyScope): NexusScope {
  if (scope === "read") return "nexus:read";
  if (scope === "trade") return "nexus:trade";
  return "nexus:admin";
}

export async function authenticateBearerToken(
  authHeader: string | undefined,
  opts: { verifyApiKey?: AuthVerifier; legacyValidApiKeys?: Set<string> } = {}
): Promise<AuthContext | null> {
  if (!authHeader?.startsWith("Bearer ")) return null;
  const apiKey = authHeader.slice(7).trim();

  if (opts.verifyApiKey) {
    const verified = await opts.verifyApiKey(apiKey);
    if (verified) {
      return {
        apiKey,
        keyId: verified.keyId,
        tenantId: verified.tenantId,
        actor: verified.actor,
        scope: toNexusScope(verified.scope),
      };
    }
  }

  if (!opts.legacyValidApiKeys?.has(apiKey)) return null;
  const scope = parseScopeFromApiKey(apiKey);
  if (!scope) return null;
  const parts = apiKey.split("_");
  return {
    apiKey,
    scope,
    tenantId: parts.length >= 3 ? `legacy_${parts.slice(2).join("_").slice(0, 8)}` : "legacy_default",
    keyId: "legacy",
    actor: "legacy-http",
  };
}

const MAX_JSON_RPC_BODY_BYTES = Number(process.env.NEXUS_MCP_MAX_BODY_BYTES ?? 262_144);

/**
 * Read request body with hard size cap (default 256 KB).
 * Exported as readBodyForTest for unit testing.
 */
export function readBodyForTest(
  req: IncomingMessage & { headers: Record<string, string | string[] | undefined> },
  maxBytes: number
): Promise<string> {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers["content-length"] ?? 0);
    if (contentLength > maxBytes) {
      req.destroy();
      reject(new Error("REQUEST_TOO_LARGE"));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error("REQUEST_TOO_LARGE"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readBody(req: IncomingMessage): Promise<string> {
  return readBodyForTest(req as any, MAX_JSON_RPC_BODY_BYTES);
}


interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: { name?: unknown; [key: string]: unknown };
}

function jsonRpcError(id: JsonRpcRequest["id"], code: number, message: string, data?: unknown): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  });
}

function findDeniedToolCall(body: unknown, scope: NexusScope): { id: JsonRpcRequest["id"]; name: string } | null {
  const calls = Array.isArray(body) ? body : [body];
  for (const candidate of calls) {
    if (!candidate || typeof candidate !== "object") continue;
    const req = candidate as JsonRpcRequest;
    if (req.method !== "tools/call") continue;
    const toolName = req.params?.name;
    if (typeof toolName !== "string") {
      return { id: req.id, name: "<missing>" };
    }
    if (!isToolAllowedForScope(toolName, scope)) {
      return { id: req.id, name: toolName };
    }
  }
  return null;
}

/**
 * Create and start a StreamableHTTP MCP transport.
 * After this returns, mcpServer is connected to HTTP — do NOT also connect stdio.
 */
export async function createHttpMcpTransport(
  mcpServer: McpServer,
  config: HttpTransportConfig
): Promise<HttpTransportResult> {
  if (!config.verifyApiKey && (!config.validApiKeys || config.validApiKeys.size === 0)) {
    throw new Error("HTTP transport requires a registry auth verifier or at least one legacy API key.");
  }

  // Stateless mode — each POST /mcp is an independent JSON-RPC exchange.
  // State lives in SQLite, not the MCP connection layer.
  const mcpTransport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  await mcpServer.connect(mcpTransport);

  const version = config.version ?? "0.3.0";
  let httpServer: ReturnType<typeof createServer> | null = null;

  const ready = new Promise<string>((resolve, reject) => {
    httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const urlPath = req.url?.split("?")[0] ?? "/";

      // Health endpoint — no auth required
      if (urlPath === "/health" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok", version, transport: "http", timestamp: new Date().toISOString() }));
        return;
      }

      // MCP endpoints require auth
      const auth = await authenticateBearerToken(req.headers.authorization, {
        verifyApiKey: config.verifyApiKey,
        legacyValidApiKeys: config.validApiKeys,
      });
      if (!auth) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          error: "Unauthorized",
          message: "Authorization: Bearer nexus_<scope>_<token> header required.",
          hint: "scope must be one of: read, trade, admin",
        }));
        return;
      }

      // Attach scope to request for tool dispatch (read from req in wrapTool)
      (req as IncomingMessage & { nexusAuth?: AuthContext }).nexusAuth = auth;

      await httpAuthStorage.run(auth, async () => {
      if (urlPath === "/mcp") {
        if (req.method === "POST") {
          try {
            const rawBody = await readBody(req);
            const parsedBody = JSON.parse(rawBody);
            const denied = findDeniedToolCall(parsedBody, auth.scope);
            if (denied) {
              res.writeHead(403, { "Content-Type": "application/json" });
              res.end(jsonRpcError(denied.id, -32003, "Forbidden", {
                tool: denied.name,
                scope: auth.scope,
                message: "The API key scope does not grant access to this NEXUS tool.",
              }));
              return;
            }
            // Delegate to StreamableHTTPServerTransport
            await mcpTransport.handleRequest(req, res, parsedBody);
          } catch (err) {
            if (!res.headersSent) {
              const isTooLarge = err instanceof Error && err.message === "REQUEST_TOO_LARGE";
              res.writeHead(isTooLarge ? 413 : 400, { "Content-Type": "application/json" });
              res.end(JSON.stringify(
                isTooLarge
                  ? { error: "REQUEST_TOO_LARGE", maxBytes: MAX_JSON_RPC_BODY_BYTES }
                  : { error: "Bad Request", detail: String(err) }
              ));
            }
          }
        } else if (req.method === "GET") {
          // SSE stream
          await mcpTransport.handleRequest(req, res);
        } else if (req.method === "DELETE") {
          // Session teardown (stateless mode: no-op)
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        } else {
          res.writeHead(405);
          res.end("Method Not Allowed");
        }
        return;
      }

      // Unknown path
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not Found", paths: ["/mcp", "/health"] }));
      });
    });

    const host = config.host ?? "0.0.0.0";
    httpServer!.listen(config.port, host, () => {
      const url = `http://${host === "0.0.0.0" ? "localhost" : host}:${config.port}/mcp`;
      console.error(`[NEXUS:HTTP] MCP transport listening on ${url}`);
      console.error(`[NEXUS:HTTP] Auth: Bearer nexus_<read|trade|admin>_<token>`);
      console.error(`[NEXUS:HTTP] Health: http://${host === "0.0.0.0" ? "localhost" : host}:${config.port}/health`);
      resolve(url);
    });

    httpServer!.on("error", reject);
  });

  const url = await ready;

  return {
    transport: mcpTransport,
    url,
    stop: async () => {
      await new Promise<void>((resolve, reject) => {
        httpServer?.close((err?: Error) => err ? reject(err) : resolve());
      });
    },
  };
}
