export type NexusApiClientConfig = {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
};

export class NexusApiClient {
  constructor(private readonly cfg: NexusApiClientConfig) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const url = new URL(path, this.cfg.baseUrl);
    const res = await fetch(url, {
      ...init,
      headers: {
        "Accept": "application/json",
        "X-API-Key": this.cfg.apiKey,
        ...init.headers,
      },
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`NEXUS_API_${res.status}: ${body.slice(0, 500)}`);
    }
    return res.json() as Promise<T>;
  }

  async getRegimeBySymbol(args: { symbol: string; exchange: string; timeframe: string }) {
    const qs = new URLSearchParams({ exchange: args.exchange, timeframe: args.timeframe });
    return this.request<any>(`/regime/by-symbol/${encodeURIComponent(args.symbol)}?${qs}`);
  }
}
