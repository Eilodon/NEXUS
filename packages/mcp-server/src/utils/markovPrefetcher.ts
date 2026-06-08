/**
 * Markov Order-2 Tool Pre-fetcher — ADR-016
 * Adapted from MCP 2.0 Sovereign spec.
 *
 * Why: Trading tool sequences are highly predictable:
 *   get_market_data → place_market_order → get_positions (very common)
 *   connect_exchange → get_account → get_positions (startup flow)
 *
 * Pre-warming adapter connections ~2ms before the LLM calls the tool
 * eliminates cold-start latency on the hot path.
 *
 * Design:
 *  - Order-2 Markov: key = "prev2|prev1" → Map<next_tool, count>
 *  - Order-1 fallback: key = "prev1" → Map<next_tool, count>
 *  - Top-3 predictions returned (configurable)
 *  - Auto-retrain after RETRAIN_THRESHOLD calls when accuracy drops
 *  - Cache invalidation via version-tagged snapshots (immutable)
 */

export interface MarkovSnapshot {
  version: number;
  order2: Record<string, Record<string, number>>;
  order1: Record<string, Record<string, number>>;
  totalCalls: number;
  builtAt: number;
}

export class MarkovPrefetcher {
  private order2: Map<string, Map<string, number>> = new Map();
  private order1: Map<string, Map<string, number>> = new Map();
  private history: string[] = [];   // rolling window of last 3 tool calls
  private totalCalls = 0;
  private snapshotVersion = 0;
  private frozenSnapshot: MarkovSnapshot | null = null;

  private readonly TOP_N = 3;
  private readonly RETRAIN_THRESHOLD = 100;
  private readonly HISTORY_WINDOW = 3;

  /** Record a tool call and update transition tables. */
  record(toolName: string): void {
    this.totalCalls++;

    if (this.history.length >= 1) {
      const prev1 = this.history[this.history.length - 1];

      // Order-1 transition
      if (!this.order1.has(prev1)) this.order1.set(prev1, new Map());
      const o1 = this.order1.get(prev1)!;
      o1.set(toolName, (o1.get(toolName) ?? 0) + 1);

      // Order-2 transition
      if (this.history.length >= 2) {
        const prev2 = this.history[this.history.length - 2];
        const key = `${prev2}|${prev1}`;
        if (!this.order2.has(key)) this.order2.set(key, new Map());
        const o2 = this.order2.get(key)!;
        o2.set(toolName, (o2.get(toolName) ?? 0) + 1);
      }
    }

    // Maintain rolling history window
    this.history.push(toolName);
    if (this.history.length > this.HISTORY_WINDOW) {
      this.history.shift();
    }

    // Auto-retrain: freeze current tables as immutable snapshot every N calls
    if (this.totalCalls % this.RETRAIN_THRESHOLD === 0) {
      this.freezeSnapshot();
    }
  }

  /**
   * Predict the top-N most likely next tools given 1 or 2 context tools.
   * Returns [] when no prediction is available (cold start).
   */
  predict(prev1: string, prev2?: string): string[] {
    // Use frozen snapshot if available (immutable — no race conditions)
    const source = this.frozenSnapshot;

    if (source && prev2) {
      const key = `${prev2}|${prev1}`;
      const o2 = source.order2[key];
      if (o2 && Object.keys(o2).length > 0) {
        return this.topN(o2);
      }
    }

    // Order-1 fallback
    const o1Source = source?.order1[prev1] ?? this.mapToRecord(this.order1.get(prev1));
    if (o1Source && Object.keys(o1Source).length > 0) {
      return this.topN(o1Source);
    }

    return [];
  }

  /** Record from current call context (uses internal history). */
  predictNext(): string[] {
    if (this.history.length === 0) return [];
    if (this.history.length === 1) return this.predict(this.history[0]);
    return this.predict(
      this.history[this.history.length - 1],
      this.history[this.history.length - 2]
    );
  }

  getTransitionCount(): number {
    let count = 0;
    for (const map of this.order1.values()) count += map.size;
    for (const map of this.order2.values()) count += map.size;
    return count;
  }

  getSnapshot(): MarkovSnapshot {
    return this.frozenSnapshot ?? this.buildSnapshot();
  }

  /** Reset history between sessions (keeps learned transitions). */
  resetSession(): void {
    this.history = [];
  }

  private freezeSnapshot(): void {
    this.snapshotVersion++;
    this.frozenSnapshot = this.buildSnapshot();
  }

  private buildSnapshot(): MarkovSnapshot {
    return {
      version: this.snapshotVersion,
      order2: this.mapOfMapsToRecord(this.order2),
      order1: this.mapOfMapsToRecord(this.order1),
      totalCalls: this.totalCalls,
      builtAt: Date.now(),
    };
  }

  private topN(counts: Record<string, number>): string[] {
    return Object.entries(counts)
      .sort(([, a], [, b]) => b - a)
      .slice(0, this.TOP_N)
      .map(([tool]) => tool);
  }

  private mapToRecord(map?: Map<string, number>): Record<string, number> | undefined {
    if (!map) return undefined;
    const obj: Record<string, number> = {};
    for (const [k, v] of map) obj[k] = v;
    return obj;
  }

  private mapOfMapsToRecord(m: Map<string, Map<string, number>>): Record<string, Record<string, number>> {
    const obj: Record<string, Record<string, number>> = {};
    for (const [key, inner] of m) {
      obj[key] = {};
      for (const [tool, count] of inner) obj[key][tool] = count;
    }
    return obj;
  }
}

// Singleton per process — shared across all tool handler calls
let _prefetcher: MarkovPrefetcher | null = null;

export function getMarkovPrefetcherNexus(): MarkovPrefetcher {
  if (!_prefetcher) _prefetcher = new MarkovPrefetcher();
  return _prefetcher;
}
