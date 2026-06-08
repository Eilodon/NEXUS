/**
 * NEXUS Token Refresher — Proactive OAuth Refresh
 * =================================================
 * Ported from Fortuna Sprint 5 ADR-005, adapted for NEXUS credential schema.
 *
 * Problem: Alpaca OAuth2 tokens expire mid-trade. Current NEXUS CredentialStore
 * stores oauth_expiry but never checks it before trade execution.
 * Result: adapter.execute() returns 401 mid-session → order in limbo.
 *
 * Fix: ADR-008 "Refresh-Ahead" pattern — check expiry 5 min before trade.
 * On refresh success: persist new token to SQLite immediately (not deferred).
 * On refresh fail: log warning, proceed — adapter may still work if token window
 * is generous; hard 401 caught downstream as EXCHANGE_ADAPTER_ERROR (retryable).
 *
 * ADR-008 bug from Fortuna audit: refresh occurred but refreshed credential
 * was dropped (not persisted) → next restart re-used expired token → 401 loop.
 * Fix: persistRefreshedToken() called immediately after successful refresh.
 */

export const REFRESH_WINDOW_MS = 5 * 60 * 1000; // refresh if < 5min to expiry

export interface RefreshResult {
  refreshed: boolean;
  newAccessToken?: string;
  newRefreshToken?: string;
  newExpiryMs?: number;
  reason?: string;
}

/**
 * Check if an OAuth credential needs proactive refresh.
 * Returns false for static API-key credentials (no oauthTokenExpiry).
 */
export function needsTokenRefresh(oauthExpiry: number | null | undefined): boolean {
  if (!oauthExpiry) return false; // static API key — no refresh needed
  return Date.now() + REFRESH_WINDOW_MS >= oauthExpiry;
}

/**
 * Refresh Alpaca OAuth2 access token via refresh_token grant.
 * Alpaca endpoint: POST https://api.alpaca.markets/oauth/token
 */
export async function refreshAlpacaToken(
  refreshToken: string,
  clientId: string,
  clientSecret: string
): Promise<RefreshResult> {
  try {
    const res = await fetch("https://api.alpaca.markets/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      }),
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { refreshed: false, reason: `Alpaca refresh HTTP ${res.status}: ${body.slice(0, 200)}` };
    }

    const data = await res.json() as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };

    return {
      refreshed: true,
      newAccessToken: data.access_token,
      newRefreshToken: data.refresh_token ?? refreshToken,
      newExpiryMs: Date.now() + (data.expires_in * 1000),
    };
  } catch (err) {
    return { refreshed: false, reason: `Alpaca refresh error: ${String(err)}` };
  }
}

/**
 * Pre-trade token refresh check — call before every adapter.execute() for OAuth exchanges.
 *
 * @param exchange - "alpaca" | "binance" | "kraken"
 * @param oauthExpiry - from credentials table oauth_expiry column
 * @param getDecrypted - callback to decrypt oauth tokens from DB
 * @param persistRefreshed - ADR-008 fix: persist immediately on success (not deferred)
 */
export async function checkAndRefreshBeforeTrade(
  exchange: string,
  oauthExpiry: number | null | undefined,
  getDecrypted: () => { refreshToken: string; clientId: string; clientSecret: string } | null,
  persistRefreshed: (result: RefreshResult) => Promise<void>
): Promise<{ proceeded: boolean; refreshed: boolean; warning?: string }> {

  if (!needsTokenRefresh(oauthExpiry)) {
    return { proceeded: true, refreshed: false };
  }

  console.error(`[NEXUS:TokenRefresher] ${exchange} OAuth token expires in ≤5min — refreshing proactively`);

  let result: RefreshResult;
  switch (exchange) {
    case "alpaca": {
      const creds = getDecrypted();
      if (!creds) {
        return { proceeded: true, refreshed: false, warning: "Missing Alpaca OAuth credentials — proceeding with existing token" };
      }
      result = await refreshAlpacaToken(creds.refreshToken, creds.clientId, creds.clientSecret);
      break;
    }
    default:
      // Binance/Kraken: static API keys, no OAuth flow
      return { proceeded: true, refreshed: false, warning: `${exchange} uses static API keys — no refresh needed` };
  }

  if (result.refreshed) {
    // ADR-008 fix: persist IMMEDIATELY — not after trade — to prevent 401 loop on next restart
    try {
      await persistRefreshed(result);
      console.error(`[NEXUS:TokenRefresher] ${exchange} token refreshed and persisted. New expiry: ${new Date(result.newExpiryMs!).toISOString()}`);
    } catch (err) {
      console.error(`[NEXUS:TokenRefresher] WARN: Token refreshed but persist failed: ${err}. Will re-refresh on next call.`);
    }
    return { proceeded: true, refreshed: true };
  } else {
    const msLeft = (oauthExpiry ?? 0) - Date.now();
    const warning = `Token refresh failed for ${exchange}: ${result.reason}. Token ${msLeft > 0 ? `expires in ${Math.round(msLeft / 1000)}s` : "already expired"}.`;
    console.error(`[NEXUS:TokenRefresher] ${warning}`);
    // Non-fatal — proceed with existing token; adapter will throw 401 if truly expired
    return { proceeded: true, refreshed: false, warning };
  }
}
