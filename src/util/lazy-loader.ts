/**
 * Lazy Loading Utility for Performance Optimization
 * 
 * This module provides utilities for lazy loading heavy dependencies
 * to improve startup time and reduce initial bundle load.
 */

type LoaderFunction<T> = () => Promise<T>;
type LoaderCache<T> = Map<string, Promise<T>>;

class LazyLoader {
  private cache: LoaderCache<any> = new Map();
  
  /**
   * Lazy load a module with caching
   */
  async load<T>(key: string, loader: LoaderFunction<T>): Promise<T> {
    if (this.cache.has(key)) {
      return this.cache.get(key);
    }
    
    const promise = loader();
    this.cache.set(key, promise);
    return promise;
  }
  
  /**
   * Preload a module without awaiting (warming cache)
   */
  preload<T>(key: string, loader: LoaderFunction<T>): void {
    if (!this.cache.has(key)) {
      this.cache.set(key, loader());
    }
  }
  
  /**
   * Clear cache for a specific key or all
   */
  clear(key?: string): void {
    if (key) {
      this.cache.delete(key);
    } else {
      this.cache.clear();
    }
  }
  
  /**
   * Check if module is loaded
   */
  isLoaded(key: string): boolean {
    return this.cache.has(key);
  }
}

// Global instance
const lazyLoader = new LazyLoader();

/**
 * Lazy load OpenAI client
 */
export async function loadOpenAIClient() {
  return lazyLoader.load('openai', async () => {
    const { default: OpenAI } = await import('openai');
    return OpenAI;
  });
}

/**
 * Lazy load OpenAI providers
 */
export async function loadOpenAIProvider() {
  return lazyLoader.load('openai-provider', async () => {
    const module = await import('../core/llm/openai.js');
    return module;
  });
}

/**
 * Lazy load MCP SDK
 */
export async function loadMCPSDK() {
  return lazyLoader.load('mcp-sdk', async () => {
    const sdk = await import('@modelcontextprotocol/sdk');
    return sdk;
  });
}

/**
 * Lazy load MCP client types
 */
export async function loadMCPClient() {
  return lazyLoader.load('mcp-client', async () => {
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    return { StdioClientTransport, Client };
  });
}

/**
 * Lazy load logging
 */
export async function loadLogger() {
  return lazyLoader.load('logger', async () => {
    const { createLogger } = await import('./logger.js');
    return createLogger();
  });
}

/**
 * Lazy load UI components
 */
export async function loadUIComponents() {
  return lazyLoader.load('ui-components', async () => {
    const [ora, chalk, ink] = await Promise.all([
      import('ora').then(m => m.default),
      import('chalk').then(m => m.default), 
      import('ink')
    ]);
    return { ora, chalk, ink };
  });
}

/**
 * Lazy load tiktoken for token counting
 */
export async function loadTiktoken() {
  return lazyLoader.load('tiktoken', async () => {
    const tiktoken = await import('tiktoken');
    return tiktoken;
  });
}

/**
 * Lazy load heavy CLI utilities
 */
export async function loadCLIUtilities() {
  return lazyLoader.load('cli-utilities', async () => {
    const [cliTable, yaml] = await Promise.all([
      import('cli-table3').then(m => m.default),
      import('js-yaml')
    ]);
    return { cliTable, yaml };
  });
}

/**
 * Preload commonly used modules in background
 */
export function preloadCommonModules(): void {
  // Preload in background without blocking startup
  setTimeout(() => {
    lazyLoader.preload('logger', () => import('./logger.js').then(m => m.createLogger()));
    lazyLoader.preload('chalk', () => import('chalk').then(m => m.default));
  }, 100);
}

/**
 * Provider factory for lazy provider instantiation
 */
export class ProviderFactory {
  private providers: Map<string, Promise<any>> = new Map();
  
  async getProvider(providerType: string, config: any) {
    const key = `${providerType}-${JSON.stringify(config)}`;
    
    if (this.providers.has(key)) {
      return this.providers.get(key);
    }
    
    const providerPromise = this.createProvider(providerType, config);
    this.providers.set(key, providerPromise);
    return providerPromise;
  }
  
  private async createProvider(providerType: string, config: any) {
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
  }
  
  clear(): void {
    this.providers.clear();
  }
}

// Global provider factory instance
export const providerFactory = new ProviderFactory();

export default lazyLoader;