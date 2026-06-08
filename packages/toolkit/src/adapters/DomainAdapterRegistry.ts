/**
 * NEXUS DomainAdapterRegistry — Generic Adapter Resolution
 * =========================================================
 * Ported from Fortuna Sprint 5.
 *
 * Problem: NEXUS tools/index.ts hardcodes `switch (exchange)` for adapter dispatch.
 * Adding a new exchange requires modifying tools/index.ts AND core.ts.
 *
 * Solution: Registry pattern with priority-based resolution.
 *   - Adapters register themselves with a domain + actions list
 *   - Tools call registry.resolve(domain, action) → adapter
 *   - Adding new exchange = register new adapter (no tool changes)
 *   - Higher-priority adapter wins (override pattern for testing/mocking)
 *
 * Domains: "exchange:binance", "exchange:kraken", "exchange:alpaca",
 *           "blockchain:bsc", "blockchain:ethereum"
 */

export interface DomainAction {
  name: string;
  description: string;
  requiredParams?: string[];
}

export interface AdapterMetadata {
  id: string;           // unique adapter ID e.g. "binance-spot"
  domain: string;       // domain e.g. "exchange:binance"
  version: string;      // semantic version
  actions: DomainAction[];
  priority?: number;    // higher = wins when multiple adapters for same domain
}

export interface IDomainAdapter {
  readonly metadata: AdapterMetadata;
  execute(action: string, params: Record<string, unknown>): Promise<unknown>;
  healthCheck?(): Promise<{ healthy: boolean; latencyMs?: number }>;
}

export interface RegistrationOptions {
  /** If true, override existing adapter with same ID */
  override?: boolean;
}

export class DomainAdapterRegistry {
  private readonly byId   = new Map<string, IDomainAdapter>();
  private readonly byDomain = new Map<string, IDomainAdapter[]>();

  register(adapter: IDomainAdapter, opts: RegistrationOptions = {}): void {
    const id = adapter.metadata.id;

    if (this.byId.has(id) && !opts.override) {
      throw new Error(`Adapter '${id}' already registered. Pass { override: true } to replace.`);
    }

    const existing = this.byId.get(id);
    if (existing) this.removeFromDomainIndex(existing);

    this.byId.set(id, adapter);
    this.addToDomainIndex(adapter);
  }

  unregister(adapterId: string): void {
    const adapter = this.byId.get(adapterId);
    if (!adapter) return;
    this.byId.delete(adapterId);
    this.removeFromDomainIndex(adapter);
  }

  /** Resolve best adapter for a domain — highest priority wins. */
  resolve(domain: string): IDomainAdapter | null {
    const adapters = this.byDomain.get(domain) ?? [];
    if (adapters.length === 0) return null;
    // Sort descending by priority (default 0)
    return [...adapters].sort((a, b) =>
      (b.metadata.priority ?? 0) - (a.metadata.priority ?? 0)
    )[0];
  }

  /** Execute an action on the best adapter for a domain. */
  async execute(domain: string, action: string, params: Record<string, unknown>): Promise<unknown> {
    const adapter = this.resolve(domain);
    if (!adapter) {
      throw new Error(`No adapter registered for domain '${domain}'. Available: ${this.listDomains().join(", ")}`);
    }
    return adapter.execute(action, params);
  }

  has(adapterId: string): boolean { return this.byId.has(adapterId); }
  get(adapterId: string): IDomainAdapter | undefined { return this.byId.get(adapterId); }

  listAdapters(): AdapterMetadata[] {
    return Array.from(this.byId.values()).map(a => a.metadata);
  }

  listDomains(): string[] {
    return Array.from(this.byDomain.keys()).sort();
  }

  listActions(domain?: string): Array<{ domain: string; adapterId: string; actions: DomainAction[] }> {
    const adapters = domain
      ? this.byDomain.get(domain) ?? []
      : Array.from(this.byId.values());
    return adapters.map(a => ({ domain: a.metadata.domain, adapterId: a.metadata.id, actions: a.metadata.actions }));
  }

  private addToDomainIndex(adapter: IDomainAdapter): void {
    const list = this.byDomain.get(adapter.metadata.domain) ?? [];
    list.push(adapter);
    this.byDomain.set(adapter.metadata.domain, list);
  }

  private removeFromDomainIndex(adapter: IDomainAdapter): void {
    const list = this.byDomain.get(adapter.metadata.domain) ?? [];
    const filtered = list.filter(a => a.metadata.id !== adapter.metadata.id);
    if (filtered.length > 0) this.byDomain.set(adapter.metadata.domain, filtered);
    else this.byDomain.delete(adapter.metadata.domain);
  }
}

/** Singleton registry for the NEXUS process */
let _registry: DomainAdapterRegistry | null = null;

export function getDomainRegistry(): DomainAdapterRegistry {
  if (!_registry) _registry = new DomainAdapterRegistry();
  return _registry;
}
