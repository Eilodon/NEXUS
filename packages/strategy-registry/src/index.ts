export * from "./registry.js";
export * from "./extended.js";

// Re-export combined registry
import { STRATEGY_REGISTRY, StrategySelector } from "./registry.js";
import { EXTENDED_STRATEGIES } from "./extended.js";

export const ALL_STRATEGIES = [...STRATEGY_REGISTRY, ...EXTENDED_STRATEGIES];
export const fullRegistry = new StrategySelector(ALL_STRATEGIES);
