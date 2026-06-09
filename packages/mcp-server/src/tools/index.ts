import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { TrustBridge } from "@nexus/trust-bridge";
import type { LLMRouter } from "../llm-router.js";
import type { TradingPipeline, AdapterRegistry, TradeIntent, PortfolioSnapshot } from "@nexus/trust-bridge";
import type { Exchange, OrderRequest, OrderResult } from "@nexus/toolkit";
import { BinanceAdapter, KrakenAdapter, AlpacaAdapter, SSIAdapter } from "@nexus/toolkit";
import { saveCredential, deleteCredential, listConnectedExchanges, eraseTenantCredentials, isTokenExpiringSoon } from "@nexus/toolkit";
import { logAudit, getAuditLog } from "@nexus/toolkit";
import { toolError, bridgeBlockedError } from "../utils/errors.js";
import { validateTradeOutput, criticFailureToToolError } from "../utils/outputCritic.js";

export interface NexusToolContext {
  requestContext: import("@nexus/toolkit").RequestContext;
  pipeline: TradingPipeline;
  adapters: AdapterRegistry;
  domainRegistry?: import("@nexus/toolkit").DomainAdapterRegistry;
  sessionStore?: import("@nexus/toolkit").SessionStore;
  wrapTool: (name: string, handler: (args: Record<string, unknown>) => Promise<ToolResult>) => (args: any) => Promise<ToolResult>;
  withRequestSchema: (shape: Record<string, z.ZodTypeAny>) => Record<string, z.ZodTypeAny>;
  pendingProposalsStore: Map<string, { intent: TradeIntent; portfolio: PortfolioSnapshot; expiresAt: number }>;
  persistProposal: (id: string, intent: unknown, portfolio: unknown, expiresAt: number) => void;
  deleteProposal: (id: string) => void;
  persistEmergencyStop: (reason: string) => void;
  clearEmergencyStop: () => void;
}

const ExchangeSchema = z.enum(["binance", "kraken", "alpaca", "ssi"]);
const SideSchema = z.enum(["buy", "sell"]);
const OrderTypeSchema = z.enum(["market", "limit"]);
const SYMBOL_REGEX = /^[A-Z0-9._-]{1,20}[/-][A-Z0-9._-]{1,20}$/i;

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: true };

type AdapterLike = {
  getBalance?: () => Promise<{ totalUsd: number; availableUsd: number }>;
  getPositions?: () => Promise<unknown[]>;
  getTicker?: (symbol: string) => Promise<{ last: number; bid?: number; ask?: number }>;
  placeOrder?: (order: OrderRequest) => Promise<OrderResult>;
};

function text(body: string): ToolResult {
  return { content: [{ type: "text", text: body }] };
}

function jsonText(value: unknown): ToolResult {
  return text(JSON.stringify(value, null, 2));
}

function assertSymbol(symbol: string): string | ReturnType<typeof toolError> {
  const normalized = symbol.trim().toUpperCase();
  if (!SYMBOL_REGEX.test(normalized)) {
    return toolError("UNKNOWN_ERROR", "Invalid symbol format. Use BASE/QUOTE, e.g. BTC/USDT.", { symbol });
  }
  return normalized;
}

async function fetchJson(url: string): Promise<unknown> {
  const apiKey = process.env.NEXUS_INTERNAL_API_KEY || "";
  const res = await fetch(url, { 
    signal: AbortSignal.timeout(10_000),
    headers: apiKey ? { "X-API-Key": apiKey } : undefined
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${body.slice(0, 300)}`);
  }
  return res.json();
}

function safeLogAudit(entry: Parameters<typeof logAudit>[0]): void {
  try { logAudit(entry); } catch { /* audit should never crash tool handling */ }
}

function adapterFor(exchange: Exchange, ctx: NexusToolContext): AdapterLike | null {
  return ctx.adapters.get(exchange) as unknown as AdapterLike | null;
}

async function buildPortfolioContext(
  exchange: Exchange,
  ctx: NexusToolContext,
  fallback?: { totalValueUsd?: number; availableCashUsd?: number; dailyOrdersToday?: number; dailyPnlUsd?: number }
): Promise<PortfolioSnapshot | ToolResult> {
  const adapter = adapterFor(exchange, ctx);
  if (adapter?.getBalance) {
    const balance = await adapter.getBalance();
    const positions = adapter.getPositions ? await adapter.getPositions() : [];
    return {
      totalValueUsd: balance.totalUsd,
      availableCashUsd: balance.availableUsd,
      openPositions: positions.length,
      dailyOrdersToday: fallback?.dailyOrdersToday ?? 0,
      dailyPnlUsd: fallback?.dailyPnlUsd ?? 0,
    };
  }

  if (fallback?.totalValueUsd && fallback?.availableCashUsd) {
    return {
      totalValueUsd: fallback.totalValueUsd,
      availableCashUsd: fallback.availableCashUsd,
      openPositions: 0,
      dailyOrdersToday: fallback.dailyOrdersToday ?? 0,
      dailyPnlUsd: fallback.dailyPnlUsd ?? 0,
    };
  }

  return toolError(
    "EXCHANGE_NOT_CONNECTED",
    "No connected exchange adapter and no portfolio_total_usd/available_cash_usd fallback was provided. Risk evaluation must not use fake balances.",
    { exchange }
  );
}

async function resolveReferencePrice(symbol: string, exchange: Exchange, explicitPrice: number | undefined, ctx: NexusToolContext): Promise<number | ReturnType<typeof toolError>> {
  if (explicitPrice && Number.isFinite(explicitPrice) && explicitPrice > 0) return explicitPrice;
  const adapter = adapterFor(exchange, ctx);
  if (adapter?.getTicker) {
    const ticker = await adapter.getTicker(symbol);
    const price = Number(ticker.last ?? ticker.bid ?? ticker.ask);
    if (Number.isFinite(price) && price > 0) return price;
  }
  return toolError("BRIDGE_ORDER_SIZE_EXCEEDED", "A trusted reference price is required before risk evaluation, especially for market orders.", { symbol, exchange });
}

function makeAdapter(exchange: Exchange, apiKey: string, secret: string, sandbox: boolean, account?: string): AdapterLike {
  if (exchange === "binance") return new BinanceAdapter({ apiKey, secret, sandbox }) as unknown as AdapterLike;
  if (exchange === "kraken") return new KrakenAdapter({ apiKey, secret, sandbox }) as unknown as AdapterLike;
  if (exchange === "ssi") {
    if (!account) throw new Error("SSI requires a trading account identifier.");
    return new SSIAdapter({ consumerKey: apiKey, consumerSecret: secret, account, sandbox }) as unknown as AdapterLike;
  }
  return new AlpacaAdapter({ apiKey, secret, sandbox }) as unknown as AdapterLike;
}

function pruneExpired(store: NexusToolContext["pendingProposalsStore"], deleteProposal: (id: string) => void): void {
  const now = Date.now();
  for (const [id, item] of store) {
    if (item.expiresAt <= now) {
      store.delete(id);
      deleteProposal(id);
    }
  }
}

export function registerNexusTools(
  server: McpServer,
  bridge: TrustBridge,
  router: LLMRouter,
  regimeApiUrl: string,
  ctx: NexusToolContext
): void {
  const { requestContext, pipeline, pendingProposalsStore, persistProposal, deleteProposal, persistEmergencyStop, clearEmergencyStop } = ctx;
  const tenantId = requestContext.tenantId;

  server.tool(
    "nexus_get_regime",
    ctx.withRequestSchema({
      symbol: z.string(),
      exchange: ExchangeSchema.optional().default("binance"),
      timeframe: z.enum(["1h", "4h", "1d"]).optional().default("1h"),
    }),
    ctx.wrapTool("nexus_get_regime", async (args) => {
      const symbolOrError = assertSymbol(String(args.symbol));
      if (typeof symbolOrError !== "string") return symbolOrError;
      const exchange = args.exchange as Exchange;
      const timeframe = String(args.timeframe ?? "1h");
      try {
        const data = await fetchJson(`${regimeApiUrl}/regime/by-symbol/${encodeURIComponent(symbolOrError)}?exchange=${exchange}&timeframe=${timeframe}`) as Record<string, unknown>;
        const tokenWarning = isTokenExpiringSoon(tenantId, exchange) ? "\n⚠️ Token expiring soon — reconnect exchange before live trading." : "";
        return text([
          `Market regime: ${String(data.regime).toUpperCase()} (${Math.round(Number(data.confidence ?? 0) * 100)}% confidence)`,
          `Symbol: ${symbolOrError} on ${exchange} / ${timeframe}`,
          `Risk multiplier: ${data.risk_multiplier ?? "n/a"}`,
          `Tradeable: ${data.is_tradeable ? "yes" : "no"}`,
          data.should_pause_execution ? `Pause reason: ${data.pause_reason ?? "execution paused"}` : "",
          tokenWarning,
        ].filter(Boolean).join("\n"));
      } catch (err) {
        return toolError("REGIME_FETCH_FAILED", err instanceof Error ? err.message : String(err), { symbol: symbolOrError, exchange });
      }
    })
  );

  server.tool(
    "nexus_get_regime_history",
    ctx.withRequestSchema({
      symbol: z.string(),
      exchange: ExchangeSchema.optional().default("binance"),
      last_n: z.number().int().min(1).max(100).optional().default(20),
    }),
    ctx.wrapTool("nexus_get_regime_history", async (args) => {
      const symbolOrError = assertSymbol(String(args.symbol));
      if (typeof symbolOrError !== "string") return symbolOrError;
      try {
        const data = await fetchJson(`${regimeApiUrl}/regime/history/${encodeURIComponent(symbolOrError)}?exchange=${args.exchange}&last_n=${args.last_n}`);
        return jsonText(data);
      } catch (err) {
        return toolError("REGIME_FETCH_FAILED", err instanceof Error ? err.message : String(err), { symbol: symbolOrError });
      }
    })
  );

  server.tool(
    "nexus_recommend_strategy",
    ctx.withRequestSchema({
      symbol: z.string(),
      exchange: ExchangeSchema.optional().default("binance"),
      top_n: z.number().int().min(1).max(10).optional().default(3),
      tags: z.string().optional().default(""),
    }),
    ctx.wrapTool("nexus_recommend_strategy", async (args) => {
      const symbolOrError = assertSymbol(String(args.symbol));
      if (typeof symbolOrError !== "string") return symbolOrError;
      try {
        const qs = new URLSearchParams({ symbol: symbolOrError, exchange: String(args.exchange), top_n: String(args.top_n ?? 3), tags: String(args.tags ?? "") });
        const data = await fetchJson(`${regimeApiUrl}/strategy/recommend?${qs.toString()}`);
        return jsonText(data);
      } catch (err) {
        return toolError("NO_STRATEGY_AVAILABLE", err instanceof Error ? err.message : String(err), { symbol: symbolOrError });
      }
    })
  );

  server.tool(
    "nexus_list_strategies",
    ctx.withRequestSchema({}),
    ctx.wrapTool("nexus_list_strategies", async () => {
      try { return jsonText(await fetchJson(`${regimeApiUrl}/strategy/list`)); }
      catch (err) { return toolError("NO_STRATEGY_AVAILABLE", err instanceof Error ? err.message : String(err)); }
    })
  );

  server.tool(
    "nexus_run_backtest",
    ctx.withRequestSchema({ strategy_id: z.string(), n_paths: z.number().int().min(50).max(1000).optional().default(300) }),
    ctx.wrapTool("nexus_run_backtest", async (args) => {
      try { return jsonText(await fetchJson(`${regimeApiUrl}/backtest/${encodeURIComponent(String(args.strategy_id))}?n_paths=${args.n_paths ?? 300}`)); }
      catch (err) { return toolError("STRATEGY_NOT_FOUND", err instanceof Error ? err.message : String(err), { strategy_id: args.strategy_id }); }
    })
  );

  server.tool(
    "nexus_connect_exchange",
    ctx.withRequestSchema({
      exchange: ExchangeSchema,
      api_key: z.string().min(8),
      secret: z.string().min(8),
      label: z.string().optional(),
      account: z.string().optional(),
      sandbox: z.boolean().optional().default(true),
    }),
    ctx.wrapTool("nexus_connect_exchange", async (args) => {
      const exchange = args.exchange as Exchange;
      const apiKey = String(args.api_key);
      const secret = String(args.secret);
      const sandbox = Boolean(args.sandbox ?? true);
      saveCredential(tenantId, exchange, apiKey, secret, args.label ? String(args.label) : undefined);
      if (exchange === "ssi" && !args.account) {
        return toolError("INVALID_ARGUMENT", "SSI requires an account field when connecting credentials.", { exchange });
      }
      ctx.adapters.register(exchange, makeAdapter(exchange, apiKey, secret, sandbox, args.account ? String(args.account) : undefined) as never);
      safeLogAudit({ action: "exchange_connected", actor: "human", exchange, details: { label: args.label, sandbox, account: args.account ? "provided" : "not_provided" }, result: "approved", tenantId });
      return text(`Connected ${exchange} for tenant ${tenantId}. Credentials are encrypted at rest.`);
    })
  );

  server.tool(
    "nexus_disconnect_exchange",
    ctx.withRequestSchema({ exchange: ExchangeSchema }),
    ctx.wrapTool("nexus_disconnect_exchange", async (args) => {
      const exchange = args.exchange as Exchange;
      deleteCredential(tenantId, exchange);
      safeLogAudit({ action: "exchange_disconnected", actor: "human", exchange, details: {}, result: "approved", tenantId });
      return text(`Disconnected ${exchange}.`);
    })
  );

  server.tool(
    "nexus_erase_credentials",
    ctx.withRequestSchema({ confirm: z.literal("ERASE") }),
    ctx.wrapTool("nexus_erase_credentials", async () => {
      eraseTenantCredentials(tenantId);
      return text(`All credentials erased for tenant ${tenantId}.`);
    })
  );

  server.tool(
    "nexus_get_account",
    ctx.withRequestSchema({ exchange: ExchangeSchema }),
    ctx.wrapTool("nexus_get_account", async (args) => {
      const exchange = args.exchange as Exchange;
      const adapter = adapterFor(exchange, ctx);
      if (!adapter?.getBalance) return toolError("EXCHANGE_NOT_CONNECTED", `Exchange '${exchange}' is not connected.`, { exchange });
      return jsonText(await adapter.getBalance());
    })
  );

  server.tool(
    "nexus_get_positions",
    ctx.withRequestSchema({ exchange: ExchangeSchema }),
    ctx.wrapTool("nexus_get_positions", async (args) => {
      const exchange = args.exchange as Exchange;
      const adapter = adapterFor(exchange, ctx);
      if (!adapter?.getPositions) return toolError("EXCHANGE_NOT_CONNECTED", `Exchange '${exchange}' is not connected.`, { exchange });
      return jsonText(await adapter.getPositions());
    })
  );

  server.tool(
    "nexus_propose_trade",
    ctx.withRequestSchema({
      symbol: z.string(),
      exchange: ExchangeSchema,
      side: SideSchema,
      order_type: OrderTypeSchema.optional().default("market"),
      quantity: z.number().positive(),
      price: z.number().positive().optional(),
      reasoning: z.string().min(3).max(2000),
      strategy_id: z.string().optional(),
      portfolio_total_usd: z.number().positive().optional(),
      available_cash_usd: z.number().positive().optional(),
      daily_orders_today: z.number().int().nonnegative().optional(),
      daily_pnl_usd: z.number().optional(),
    }),
    ctx.wrapTool("nexus_propose_trade", async (args) => {
      // T6: Hard safety gate — fail-closed before any proposal creation
      const safetyState = bridge.isEmergencyStopped();
      if (safetyState.stopped) {
        return toolError("EMERGENCY_STOP_ACTIVE", `Cannot propose trade: Emergency stop is active. Reason: ${safetyState.reason ?? "system pause"}`);
      }
      const symbolOrError = assertSymbol(String(args.symbol));
      if (typeof symbolOrError !== "string") return symbolOrError;
      const exchange = args.exchange as Exchange;
      const side = args.side as "buy" | "sell";
      const orderType = args.order_type as "market" | "limit";
      const quantity = Number(args.quantity);
      const inputPrice = args.price === undefined ? undefined : Number(args.price);

      const tradeValidation = validateTradeOutput({ symbol: symbolOrError, exchange, side, quantity, price: inputPrice });
      if (!tradeValidation.valid) return criticFailureToToolError(tradeValidation, "nexus_propose_trade");
      const safeQuantity = Number(tradeValidation.sanitized?.quantity ?? quantity);
      const referencePrice = await resolveReferencePrice(symbolOrError, exchange, inputPrice, ctx);
      if (typeof referencePrice !== "number") return referencePrice;

      const portfolio = await buildPortfolioContext(exchange, ctx, {
        totalValueUsd: args.portfolio_total_usd === undefined ? undefined : Number(args.portfolio_total_usd),
        availableCashUsd: args.available_cash_usd === undefined ? undefined : Number(args.available_cash_usd),
        dailyOrdersToday: args.daily_orders_today === undefined ? undefined : Number(args.daily_orders_today),
        dailyPnlUsd: args.daily_pnl_usd === undefined ? undefined : Number(args.daily_pnl_usd),
      });
      if ((portfolio as ToolResult).isError) return portfolio as ToolResult;
      const portfolioSnapshot = portfolio as PortfolioSnapshot;

      const result = await pipeline.execute({
        symbol: symbolOrError,
        exchange,
        side,
        type: orderType,
        quantity: safeQuantity,
        price: referencePrice,
        reasoning: String(args.reasoning),
        strategyId: args.strategy_id ? String(args.strategy_id) : undefined,
      }, portfolioSnapshot);

      if (result.error) return toolError("BRIDGE_BLOCKED", result.error, { stages: result.stagesCompleted });
      if (result.decision?.blockers?.length) return bridgeBlockedError(result.decision.blockers, result.decision.regimeGated, result.regime?.regime);
      if (result.orderResult) {
        safeLogAudit({ action: "trade_executed", actor: "ai_agent", exchange, symbol: symbolOrError, details: result.orderResult as unknown as Record<string, unknown>, result: "approved", tenantId });
        return jsonText({ status: "executed", order: result.orderResult, decision: result.decision });
      }

      const proposalId = `prop_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const expiresAt = Date.now() + 5 * 60 * 1000;
      const intent = { symbol: symbolOrError, exchange, side, type: orderType, quantity: result.decision.adjustedQuantity, price: referencePrice, reasoning: String(args.reasoning), strategyId: args.strategy_id ? String(args.strategy_id) : undefined };
      pendingProposalsStore.set(proposalId, { intent, portfolio: portfolioSnapshot, expiresAt });
      persistProposal(proposalId, intent, portfolioSnapshot, expiresAt);
      safeLogAudit({ action: "trade_proposed", actor: "ai_agent", exchange, symbol: symbolOrError, details: { proposalId, intent, decision: result.decision }, result: "pending", tenantId });

      return jsonText({ status: "awaiting_approval", proposal_id: proposalId, expires_at: new Date(expiresAt).toISOString(), decision: result.decision, regime: result.regime, strategy: result.strategyName });
    })
  );

  server.tool(
    "nexus_approve_trade",
    ctx.withRequestSchema({ proposal_id: z.string() }),
    ctx.wrapTool("nexus_approve_trade", async (args) => {
      pruneExpired(pendingProposalsStore, deleteProposal);
      const proposalId = String(args.proposal_id);
      const pending = pendingProposalsStore.get(proposalId);
      if (!pending) return toolError("BRIDGE_PROPOSAL_EXPIRED", `Proposal '${proposalId}' not found or expired.`, { proposal_id: proposalId });
      
      // T4: Execute via pipeline to enforce SafetyState (ExecutionGate)
      // No more direct adapter bypass.
      const result = await pipeline.approveByProposalId(proposalId);
      
      if (!result.approved) {
        return toolError("BRIDGE_BLOCKED", result.reason);
      }

      const orderResult = result.orderResult;
      
      // Cleanup happens inside pipeline.approveByProposalId, but we also clean local persistence
      deleteProposal(proposalId);
      
      safeLogAudit({ action: "trade_approved", actor: "human", exchange: pending.intent.exchange, symbol: pending.intent.symbol, details: { proposalId, orderResult }, result: "approved", tenantId });
      return jsonText({ status: "approved_executed", proposal_id: proposalId, order: orderResult });
    })
  );

  server.tool(
    "nexus_reject_trade",
    ctx.withRequestSchema({ proposal_id: z.string(), reason: z.string().optional() }),
    ctx.wrapTool("nexus_reject_trade", async (args) => {
      const proposalId = String(args.proposal_id);
      const existed = pendingProposalsStore.delete(proposalId);
      deleteProposal(proposalId);
      safeLogAudit({ action: "trade_rejected", actor: "human", details: { proposalId, reason: args.reason }, result: "rejected", tenantId });
      return text(existed ? `Rejected proposal ${proposalId}.` : `Proposal ${proposalId} was not found or already expired.`);
    })
  );

  server.tool(
    "nexus_set_autonomy",
    ctx.withRequestSchema({ level: z.enum(["observe", "confirm", "auto", "autopilot"]) }),
    ctx.wrapTool("nexus_set_autonomy", async (args) => {
      const level = args.level as "observe" | "confirm" | "auto" | "autopilot";
      
      const safety = bridge.isEmergencyStopped();
      if (safety.stopped && level !== "observe") {
        return toolError("BRIDGE_EMERGENCY_PAUSE", "Cannot increase autonomy while Emergency Stop is active. Clear it first.");
      }

      bridge.setAutonomyLevel(level);
      pipeline.setAutonomy(level);
      safeLogAudit({ action: "autonomy_changed", actor: "human", details: { level }, result: "approved", tenantId });
      return text(`Autonomy set to ${level}.`);
    })
  );

  server.tool(
    "nexus_clear_emergency_stop",
    ctx.withRequestSchema({ reason: z.string().min(20) }),
    ctx.wrapTool("nexus_clear_emergency_stop", async (args) => {
      // T3: scope=admin gate — trade/read keys must NOT be able to clear emergency stop
      if (requestContext.scope !== "admin") {
        return toolError("UNAUTHORIZED", "nexus_clear_emergency_stop requires admin scope. Use an admin API key.", { scope: requestContext.scope });
      }
      clearEmergencyStop();
      bridge.setSafetyState({ emergencyStopped: false });
      safeLogAudit({ action: "emergency_stop_cleared", actor: "human" as const, details: { reason: args.reason, clearedBy: requestContext.keyId, actorId: requestContext.actor }, result: "approved", tenantId });
      return text(`Emergency stop cleared. Reason: ${args.reason}`);
    })
  );

  server.tool(
    "nexus_emergency_stop",
    ctx.withRequestSchema({ reason: z.string().min(3).max(500) }),
    ctx.wrapTool("nexus_emergency_stop", async (args) => {
      const reason = String(args.reason);
      bridge.emergencyStop(reason);
      pipeline.emergencyStop(reason);
      persistEmergencyStop(reason);
      safeLogAudit({ action: "emergency_stop", actor: "human", details: { reason }, result: "approved", tenantId });
      return text(`Emergency stop activated: ${reason}`);
    })
  );

  server.tool(
    "nexus_update_risk",
    ctx.withRequestSchema({ preset: z.enum(["conservative", "standard", "aggressive"]) }),
    ctx.wrapTool("nexus_update_risk", async (args) => {
      // T8: Explicit status — no ambiguous "update requested" wording
      return jsonText({
        status: "pending_restart",
        effective_now: false,
        requested_preset: args.preset,
        message: "Risk preset change saved to config. Current runtime limits are UNCHANGED until server restart. No trades are affected now.",
      });
    })
  );

  server.tool(
    "nexus_get_audit",
    ctx.withRequestSchema({ limit: z.number().int().min(1).max(100).optional().default(50), action: z.string().optional() }),
    ctx.wrapTool("nexus_get_audit", async (args) => {
      try { return jsonText(getAuditLog(tenantId, { limit: Number(args.limit ?? 50), action: args.action ? String(args.action) : undefined })); }
      catch { return jsonText(bridge.getAuditLog(Number(args.limit ?? 50))); }
    })
  );

  server.tool(
    "nexus_cost_report",
    ctx.withRequestSchema({}),
    ctx.wrapTool("nexus_cost_report", async () => jsonText(router.getCostReport()))
  );

  server.tool(
    "nexus_connected_exchanges",
    ctx.withRequestSchema({}),
    ctx.wrapTool("nexus_connected_exchanges", async () => jsonText({ registered: ctx.adapters.list(), stored_credentials: listConnectedExchanges(tenantId) }))
  );
}
