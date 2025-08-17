/**
 * Provider Factory for Creating LLM Provider Instances
 * 
 * This module handles the creation and management of different LLM provider
 * instances with a unified interface.
 * 
 * @module core/llm/provider-factory
 */

import type {
  ILLMProvider,
  IProviderFactory,
  ProviderConfig,
  ProviderType,
  ModelInfo,
  ModelCapabilities,
  ChatCompletionParams,
  ChatCompletionResponse,
  StreamCompletionParams,
  StreamResponse,
  EmbeddingParams,
  EmbeddingResponse,
  Message
} from './interfaces.js';

/**
 * Registry of provider implementations
 */
const providerRegistry = new Map<string, new (config: ProviderConfig) => ILLMProvider>();

/**
 * Base provider implementation with common functionality
 */
export abstract class BaseProvider implements ILLMProvider {
  abstract readonly type: ProviderType;
  abstract readonly name: string;
  
  protected _ready = false;
  protected abortControllers = new Set<AbortController>();

  constructor(public readonly config: ProviderConfig) {}

  /**
   * Initialize the provider
   */
  async initialize(): Promise<void> {
    // Validate required configuration
    this.validateConfig();
    
    // Test credentials
    const valid = await this.validateCredentials();
    if (!valid) {
      throw new Error(`Invalid credentials for ${this.name} provider`);
    }
    
    this._ready = true;
  }

  /**
   * Check if provider is ready
   */
  isReady(): boolean {
    return this._ready;
  }

  /**
   * Validate provider configuration
   */
  protected abstract validateConfig(): void;

  /**
   * Validate API credentials
   */
  abstract validateCredentials(): Promise<boolean>;

  /**
   * List available models
   */
  abstract listModels(): Promise<ModelInfo[]>;

  /**
   * Get model capabilities
   */
  abstract getModelCapabilities(model: string): Promise<ModelCapabilities>;

  /**
   * Perform chat completion
   */
  abstract chatCompletion(params: ChatCompletionParams): Promise<ChatCompletionResponse>;

  /**
   * Perform streaming chat completion
   */
  abstract streamCompletion(params: StreamCompletionParams): StreamResponse;

  /**
   * Generate embeddings
   */
  abstract generateEmbeddings(params: EmbeddingParams): Promise<EmbeddingResponse>;

  /**
   * Count tokens in messages
   */
  abstract countTokens(messages: Message[], model: string): Promise<number>;

  /**
   * Cancel ongoing requests
   */
  cancelRequests(): void {
    for (const controller of this.abortControllers) {
      controller.abort();
    }
    this.abortControllers.clear();
  }

  /**
   * Clean up resources
   */
  async dispose(): Promise<void> {
    this.cancelRequests();
    this._ready = false;
  }

  /**
   * Create abort controller for request
   */
  protected createAbortController(): AbortController {
    const controller = new AbortController();
    this.abortControllers.add(controller);
    
    // Remove from set when done
    const originalAbort = controller.abort.bind(controller);
    controller.abort = () => {
      originalAbort();
      this.abortControllers.delete(controller);
    };
    
    return controller;
  }

  /**
   * Make HTTP request with retry logic
   */
  protected async makeRequest<T>(
    url: string,
    options: RequestInit,
    retries = 3
  ): Promise<T> {
    const controller = this.createAbortController();
    const timeout = this.config.timeout || 30000;
    
    // Set up timeout
    const timeoutId = setTimeout(() => controller.abort(), timeout);
    
    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...this.config.headers,
          ...options.headers
        }
      });
      
      clearTimeout(timeoutId);
      
      if (!response.ok) {
        const error = await response.text();
        throw new Error(`HTTP ${response.status}: ${error}`);
      }
      
      return await response.json();
    } catch (error: any) {
      clearTimeout(timeoutId);
      
      // Retry on network errors
      if (retries > 0 && (error.name === 'AbortError' || error.message.includes('network'))) {
        const delay = this.config.retryDelay || 1000;
        await new Promise(resolve => setTimeout(resolve, delay));
        return this.makeRequest<T>(url, options, retries - 1);
      }
      
      throw error;
    } finally {
      this.abortControllers.delete(controller);
    }
  }
}

/**
 * Provider factory implementation
 */
export class ProviderFactory implements IProviderFactory {
  private static instance: ProviderFactory;
  
  /**
   * Get singleton instance
   */
  static getInstance(): ProviderFactory {
    if (!this.instance) {
      this.instance = new ProviderFactory();
    }
    return this.instance;
  }

  /**
   * Create a provider instance
   */
  create(config: ProviderConfig): ILLMProvider {
    const ProviderClass = providerRegistry.get(config.provider);
    
    if (!ProviderClass) {
      throw new Error(`Unsupported provider: ${config.provider}`);
    }
    
    return new ProviderClass(config);
  }

  /**
   * Register a custom provider implementation
   */
  registerProvider(
    type: string,
    implementation: new (config: ProviderConfig) => ILLMProvider
  ): void {
    providerRegistry.set(type, implementation);
  }

  /**
   * Get supported provider types
   */
  getSupportedProviders(): ProviderType[] {
    return Array.from(providerRegistry.keys()) as ProviderType[];
  }

  /**
   * Check if provider is supported
   */
  isSupported(provider: string): boolean {
    return providerRegistry.has(provider);
  }

  /**
   * Create provider with auto-detection
   */
  async createAuto(config: Partial<ProviderConfig>): Promise<ILLMProvider> {
    // Try to detect provider from environment variables
    const provider = this.detectProvider(config);
    
    if (!provider) {
      throw new Error('Could not auto-detect provider. Please specify provider type.');
    }
    
    const fullConfig: ProviderConfig = {
      ...config,
      provider
    } as ProviderConfig;
    
    const instance = this.create(fullConfig);
    await instance.initialize();
    
    return instance;
  }

  /**
   * Detect provider from configuration or environment
   */
  private detectProvider(config: Partial<ProviderConfig>): ProviderType | null {
    // Check explicit provider
    if (config.provider) {
      return config.provider;
    }
    
    // Check environment variables
    if (process.env.OPENAI_API_KEY) {
      return 'openai';
    }
    
    if (process.env.ANTHROPIC_API_KEY) {
      return 'anthropic';
    }
    
    if (process.env.GOOGLE_API_KEY || process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      return 'google';
    }
    
    if (process.env.AZURE_OPENAI_API_KEY) {
      return 'azure';
    }
    
    return null;
  }

  /**
   * Load provider configuration from environment
   */
  static loadConfigFromEnv(provider: ProviderType): ProviderConfig {
    const config: ProviderConfig = { provider };
    
    switch (provider) {
      case 'openai':
        config.apiKey = process.env.OPENAI_API_KEY;
        config.organizationId = process.env.OPENAI_ORG_ID;
        config.baseUrl = process.env.OPENAI_BASE_URL;
        break;
        
      case 'anthropic':
        config.apiKey = process.env.ANTHROPIC_API_KEY;
        config.baseUrl = process.env.ANTHROPIC_BASE_URL;
        break;
        
      case 'google':
        config.apiKey = process.env.GOOGLE_API_KEY;
        config.projectId = process.env.GOOGLE_PROJECT_ID;
        break;
        
      case 'azure':
        config.apiKey = process.env.AZURE_OPENAI_API_KEY;
        config.baseUrl = process.env.AZURE_OPENAI_ENDPOINT;
        config.apiVersion = process.env.AZURE_OPENAI_API_VERSION || '2024-02-01';
        break;
    }
    
    return config;
  }
}

/**
 * Provider manager for caching and reusing provider instances
 */
export class ProviderManager {
  private providers = new Map<string, ILLMProvider>();
  private factory = ProviderFactory.getInstance();
  
  /**
   * Get or create a provider instance
   */
  async getProvider(config: ProviderConfig): Promise<ILLMProvider> {
    const key = this.getProviderKey(config);
    
    let provider = this.providers.get(key);
    if (!provider) {
      provider = this.factory.create(config);
      await provider.initialize();
      this.providers.set(key, provider);
    }
    
    return provider;
  }

  /**
   * Remove a provider from cache
   */
  async removeProvider(config: ProviderConfig): Promise<void> {
    const key = this.getProviderKey(config);
    const provider = this.providers.get(key);
    
    if (provider) {
      await provider.dispose();
      this.providers.delete(key);
    }
  }

  /**
   * Clear all cached providers
   */
  async clearAll(): Promise<void> {
    for (const provider of this.providers.values()) {
      await provider.dispose();
    }
    this.providers.clear();
  }

  /**
   * Get unique key for provider configuration
   */
  private getProviderKey(config: ProviderConfig): string {
    return `${config.provider}:${config.apiKey?.slice(0, 8)}:${config.baseUrl || 'default'}`;
  }
}

/**
 * Export singleton instances
 */
export const providerFactory = ProviderFactory.getInstance();
export const providerManager = new ProviderManager();