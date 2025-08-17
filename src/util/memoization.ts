/**
 * Memoization utilities for performance optimization
 * 
 * This module provides various memoization strategies for expensive operations
 * including token calculations, config parsing, and provider initialization.
 */

// Simple LRU cache implementation
class LRUCache<K, V> {
  private cache = new Map<K, V>();
  private maxSize: number;

  constructor(maxSize: number = 100) {
    this.maxSize = maxSize;
  }

  get(key: K): V | undefined {
    const value = this.cache.get(key);
    if (value !== undefined) {
      // Move to end (most recently used)
      this.cache.delete(key);
      this.cache.set(key, value);
    }
    return value;
  }

  set(key: K, value: V): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxSize) {
      // Remove least recently used (first item)
      const firstKey = this.cache.keys().next().value;
      this.cache.delete(firstKey);
    }
    this.cache.set(key, value);
  }

  clear(): void {
    this.cache.clear();
  }

  size(): number {
    return this.cache.size;
  }
}

// Generic memoization decorator
export function memoize<TArgs extends any[], TReturn>(
  fn: (...args: TArgs) => TReturn,
  keyGen?: (...args: TArgs) => string,
  cache?: LRUCache<string, TReturn>
): (...args: TArgs) => TReturn {
  const memoCache = cache || new LRUCache<string, TReturn>(50);
  const generateKey = keyGen || ((...args) => JSON.stringify(args));

  return (...args: TArgs): TReturn => {
    const key = generateKey(...args);
    const cached = memoCache.get(key);
    
    if (cached !== undefined) {
      return cached;
    }

    const result = fn(...args);
    memoCache.set(key, result);
    return result;
  };
}

// Async memoization
export function memoizeAsync<TArgs extends any[], TReturn>(
  fn: (...args: TArgs) => Promise<TReturn>,
  keyGen?: (...args: TArgs) => string,
  cache?: LRUCache<string, Promise<TReturn>>
): (...args: TArgs) => Promise<TReturn> {
  const memoCache = cache || new LRUCache<string, Promise<TReturn>>(50);
  const generateKey = keyGen || ((...args) => JSON.stringify(args));

  return async (...args: TArgs): Promise<TReturn> => {
    const key = generateKey(...args);
    const cached = memoCache.get(key);
    
    if (cached !== undefined) {
      return cached;
    }

    const promise = fn(...args).catch(error => {
      // Remove failed promises from cache
      memoCache.cache.delete(key);
      throw error;
    });
    
    memoCache.set(key, promise);
    return promise;
  };
}

// Token counting memoization
const tokenCache = new LRUCache<string, number>(200);

export const memoizedTokenCount = memoize(
  (text: string, model: string) => {
    // Placeholder for actual token counting logic
    // In real implementation, this would use tiktoken
    return Math.ceil(text.length / 4); // Rough estimation
  },
  (text, model) => `${model}:${text.slice(0, 100)}:${text.length}`,
  tokenCache
);

// Config parsing memoization
const configCache = new LRUCache<string, any>(10);

export const memoizedConfigParse = memoizeAsync(
  async (configPath: string, options: any) => {
    // Placeholder for actual config parsing
    const { ConfigResolver } = await import('../core/config/resolver.js');
    const resolver = new ConfigResolver(options);
    return resolver.resolveConfig();
  },
  (configPath, options) => `${configPath}:${JSON.stringify(options)}`,
  configCache
);

// Provider initialization memoization
const providerCache = new LRUCache<string, any>(20);

export const memoizedProviderInit = memoizeAsync(
  async (providerType: string, config: any) => {
    const { loadOpenAIClient, loadMCPClient } = await import('./lazy-loader.js');
    
    switch (providerType) {
      case 'openai':
        const OpenAI = await loadOpenAIClient();
        return new OpenAI(config);
      
      case 'mcp':
        const { StdioClientTransport, Client } = await loadMCPClient();
        return new Client({ transport: new StdioClientTransport(config) });
      
      default:
        throw new Error(`Unknown provider type: ${providerType}`);
    }
  },
  (providerType, config) => `${providerType}:${JSON.stringify(config)}`,
  providerCache
);

// Model metadata memoization
const modelMetadataCache = new LRUCache<string, any>(50);

export const memoizedModelMetadata = memoizeAsync(
  async (model: string) => {
    // Placeholder for model metadata fetching
    return {
      model,
      contextLength: getContextLength(model),
      costPerToken: getCostPerToken(model),
      provider: getProviderForModel(model)
    };
  },
  (model) => model,
  modelMetadataCache
);

// Helper functions for model metadata
function getContextLength(model: string): number {
  const contextLengths: Record<string, number> = {
    'gpt-4': 8192,
    'gpt-4-32k': 32768,
    'gpt-3.5-turbo': 4096,
    'gemini-pro': 32768,
    'gemini-2.0-flash': 1048576,
    'claude-3-opus': 200000,
    'claude-3-sonnet': 200000,
    'claude-3-haiku': 200000
  };
  return contextLengths[model] || 4096;
}

function getCostPerToken(model: string): { input: number; output: number } {
  const costs: Record<string, { input: number; output: number }> = {
    'gpt-4': { input: 0.00003, output: 0.00006 },
    'gpt-3.5-turbo': { input: 0.000001, output: 0.000002 },
    'gemini-pro': { input: 0.00000025, output: 0.0000005 },
    'gemini-2.0-flash': { input: 0.000000075, output: 0.0000003 },
    'claude-3-opus': { input: 0.000015, output: 0.000075 },
    'claude-3-sonnet': { input: 0.000003, output: 0.000015 },
    'claude-3-haiku': { input: 0.00000025, output: 0.00000125 }
  };
  return costs[model] || { input: 0.000001, output: 0.000002 };
}

function getProviderForModel(model: string): string {
  if (model.startsWith('gpt-')) return 'openai';
  if (model.startsWith('gemini')) return 'google';
  if (model.startsWith('claude')) return 'anthropic';
  return 'openai'; // Default fallback
}

// Session state memoization
const sessionStateCache = new LRUCache<string, any>(10);

export const memoizedSessionState = {
  get: (sessionId: string) => sessionStateCache.get(sessionId),
  set: (sessionId: string, state: any) => sessionStateCache.set(sessionId, state),
  clear: () => sessionStateCache.clear()
};

// Performance metrics
export interface MemoizationMetrics {
  hitRate: number;
  totalRequests: number;
  cacheHits: number;
  cacheMisses: number;
}

let totalRequests = 0;
let cacheHits = 0;
let cacheMisses = 0;

export function recordCacheHit(): void {
  totalRequests++;
  cacheHits++;
}

export function recordCacheMiss(): void {
  totalRequests++;
  cacheMisses++;
}

export function getMemoizationMetrics(): MemoizationMetrics {
  return {
    hitRate: totalRequests > 0 ? cacheHits / totalRequests : 0,
    totalRequests,
    cacheHits,
    cacheMisses
  };
}

export function resetMemoizationMetrics(): void {
  totalRequests = 0;
  cacheHits = 0;
  cacheMisses = 0;
}

// Clear all caches
export function clearAllCaches(): void {
  tokenCache.clear();
  configCache.clear();
  providerCache.clear();
  modelMetadataCache.clear();
  sessionStateCache.clear();
  resetMemoizationMetrics();
}

// Export cache instances for external access
export { 
  tokenCache, 
  configCache, 
  providerCache, 
  modelMetadataCache, 
  sessionStateCache,
  LRUCache
};