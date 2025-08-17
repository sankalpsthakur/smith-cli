/**
 * Provider Manager - Central hub for managing multiple AI providers
 */

import { createLogger } from '../../util/logger.js';
import type {
  ILLMProvider,
  IProviderConfig,
  IChatCompletionParams,
  IChatCompletionResponse,
  IStreamChunk,
  IProviderRegistryEntry,
  ProviderFactory
} from './interfaces.js';

// Import provider implementations
import { GoogleProvider } from './providers/google.js';
import { OpenAIProvider } from './providers/openai.js';
import { AnthropicProvider } from './providers/anthropic.js';
import { AzureOpenAIProvider } from './providers/azure.js';

const logger = createLogger();

/**
 * Provider Manager class - manages multiple AI providers with automatic detection and fallback
 */
export class ProviderManager {
  private providers: Map<string, ILLMProvider> = new Map();
  private registry: IProviderRegistryEntry[] = [];
  private currentProvider: ILLMProvider | null = null;
  private fallbackChain: string[] = [];
  private initialized = false;

  constructor() {
    this.registerDefaultProviders();
  }

  /**
   * Register default providers
   */
  private registerDefaultProviders(): void {
    // Google/Gemini provider
    this.registerProvider({
      name: 'google',
      factory: (config) => new GoogleProvider(),
      modelPatterns: [
        /^gemini-/i,
        /^models\/gemini-/i,
        /^palm-/i,
        /^bard-/i
      ],
      priority: 10
    });

    // OpenAI provider
    this.registerProvider({
      name: 'openai',
      factory: (config) => new OpenAIProvider(),
      modelPatterns: [
        /^gpt-/i,
        /^davinci-/i,
        /^curie-/i,
        /^babbage-/i,
        /^ada-/i,
        /^text-/i,
        /^code-/i,
        /^o1-/i,
        /^o3-/i
      ],
      priority: 20
    });

    // Anthropic provider
    this.registerProvider({
      name: 'anthropic',
      factory: (config) => new AnthropicProvider(),
      modelPatterns: [
        /^claude-/i,
        /^opus-/i,
        /^sonnet-/i,
        /^haiku-/i
      ],
      priority: 30
    });

    // Azure OpenAI provider
    this.registerProvider({
      name: 'azure',
      factory: (config) => new AzureOpenAIProvider(),
      modelPatterns: [
        /^azure-/i,
        /^deployment-/i
      ],
      priority: 40
    });
  }

  /**
   * Register a custom provider
   */
  public registerProvider(entry: IProviderRegistryEntry): void {
    // Remove existing entry with same name
    this.registry = this.registry.filter(e => e.name !== entry.name);
    
    // Add new entry and sort by priority
    this.registry.push(entry);
    this.registry.sort((a, b) => a.priority - b.priority);
    
    logger.debug({ provider: entry.name }, 'Provider registered');
  }

  /**
   * Initialize the provider manager
   */
  public async initialize(): Promise<void> {
    if (this.initialized) return;

    logger.info('Initializing Provider Manager');

    // Setup fallback chain based on available credentials
    this.fallbackChain = this.determineFallbackChain();
    
    // Initialize providers that have credentials
    for (const providerName of this.fallbackChain) {
      try {
        await this.initializeProvider(providerName);
      } catch (error) {
        logger.warn({ provider: providerName, error }, 'Failed to initialize provider');
      }
    }

    this.initialized = true;
    logger.info({ 
      availableProviders: Array.from(this.providers.keys()),
      fallbackChain: this.fallbackChain 
    }, 'Provider Manager initialized');
  }

  /**
   * Determine fallback chain based on available credentials
   */
  private determineFallbackChain(): string[] {
    const chain: string[] = [];

    // Check for Google/Gemini credentials
    if (process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY) {
      chain.push('google');
    }

    // Check for OpenAI credentials
    if (process.env.OPENAI_API_KEY) {
      chain.push('openai');
    }

    // Check for Anthropic credentials
    if (process.env.ANTHROPIC_API_KEY) {
      chain.push('anthropic');
    }

    // Check for Azure credentials
    if (process.env.AZURE_OPENAI_API_KEY && process.env.AZURE_OPENAI_ENDPOINT) {
      chain.push('azure');
    }

    return chain;
  }

  /**
   * Initialize a specific provider
   */
  private async initializeProvider(providerName: string): Promise<void> {
    const entry = this.registry.find(e => e.name === providerName);
    if (!entry) {
      throw new Error(`Provider ${providerName} not found in registry`);
    }

    const config = this.getProviderConfig(providerName);
    if (!config.apiKey) {
      throw new Error(`Missing API key for provider ${providerName}`);
    }

    const provider = entry.factory(config);
    await provider.initialize(config);
    
    // Validate credentials
    const isValid = await provider.validateCredentials();
    if (!isValid) {
      throw new Error(`Invalid credentials for provider ${providerName}`);
    }

    this.providers.set(providerName, provider);
    logger.info({ provider: providerName }, 'Provider initialized successfully');
  }

  /**
   * Get configuration for a specific provider
   */
  private getProviderConfig(providerName: string): IProviderConfig {
    switch (providerName) {
      case 'google':
        return {
          apiKey: process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || '',
          baseURL: process.env.GOOGLE_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/',
          model: process.env.GOOGLE_MODEL || 'gemini-2.0-flash'
        };
      
      case 'openai':
        return {
          apiKey: process.env.OPENAI_API_KEY || '',
          baseURL: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
          model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
          organization: process.env.OPENAI_ORGANIZATION
        };
      
      case 'anthropic':
        return {
          apiKey: process.env.ANTHROPIC_API_KEY || '',
          baseURL: process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
          model: process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-20241022'
        };
      
      case 'azure':
        return {
          apiKey: process.env.AZURE_OPENAI_API_KEY || '',
          baseURL: process.env.AZURE_OPENAI_ENDPOINT || '',
          model: process.env.AZURE_OPENAI_MODEL || 'gpt-4o'
        };
      
      default:
        throw new Error(`Unknown provider: ${providerName}`);
    }
  }

  /**
   * Detect provider from model name
   */
  public detectProviderFromModel(model: string): string | null {
    for (const entry of this.registry) {
      for (const pattern of entry.modelPatterns) {
        if (pattern.test(model)) {
          return entry.name;
        }
      }
    }
    return null;
  }

  /**
   * Get or create provider for a model
   */
  public async getProviderForModel(model: string): Promise<ILLMProvider> {
    // Ensure manager is initialized
    if (!this.initialized) {
      await this.initialize();
    }

    // Detect provider from model name
    const detectedProvider = this.detectProviderFromModel(model);
    
    if (detectedProvider) {
      // Try to get existing provider
      let provider = this.providers.get(detectedProvider);
      
      // If not initialized, try to initialize it
      if (!provider) {
        try {
          await this.initializeProvider(detectedProvider);
          provider = this.providers.get(detectedProvider);
        } catch (error) {
          logger.warn({ 
            provider: detectedProvider, 
            model, 
            error 
          }, 'Failed to initialize detected provider');
        }
      }
      
      if (provider && provider.supportsModel(model)) {
        this.currentProvider = provider;
        return provider;
      }
    }

    // Fallback: try each provider in the fallback chain
    for (const providerName of this.fallbackChain) {
      const provider = this.providers.get(providerName);
      if (provider && provider.supportsModel(model)) {
        this.currentProvider = provider;
        return provider;
      }
    }

    // If no provider supports the model, try the first available provider
    if (this.providers.size > 0) {
      const firstProvider = this.providers.values().next().value;
      logger.warn({ 
        model, 
        fallbackProvider: firstProvider.metadata.name 
      }, 'Model not supported by any provider, using fallback');
      this.currentProvider = firstProvider;
      return firstProvider;
    }

    throw new Error(`No provider available for model: ${model}. Please check your API keys.`);
  }

  /**
   * Perform chat completion with automatic provider selection
   */
  public async chatCompletion(params: IChatCompletionParams): Promise<IChatCompletionResponse> {
    const provider = await this.getProviderForModel(params.model);
    
    try {
      logger.debug({ 
        provider: provider.metadata.name, 
        model: params.model 
      }, 'Executing chat completion');
      
      return await provider.chatCompletion(params);
    } catch (error) {
      logger.error({ 
        provider: provider.metadata.name, 
        model: params.model, 
        error 
      }, 'Chat completion failed');
      
      // Try fallback providers
      return await this.tryFallbackProviders(params, provider.metadata.name);
    }
  }

  /**
   * Stream chat completion with automatic provider selection
   */
  public async *streamChatCompletion(params: IChatCompletionParams): AsyncIterableIterator<IStreamChunk> {
    const provider = await this.getProviderForModel(params.model);
    
    try {
      logger.debug({ 
        provider: provider.metadata.name, 
        model: params.model 
      }, 'Starting streaming chat completion');
      
      yield* provider.streamChatCompletion(params);
    } catch (error) {
      logger.error({ 
        provider: provider.metadata.name, 
        model: params.model, 
        error 
      }, 'Streaming chat completion failed');
      
      // For streaming, we can't easily fallback mid-stream
      throw error;
    }
  }

  /**
   * Try fallback providers when primary fails
   */
  private async tryFallbackProviders(
    params: IChatCompletionParams, 
    failedProvider: string
  ): Promise<IChatCompletionResponse> {
    const remainingProviders = this.fallbackChain.filter(p => p !== failedProvider);
    
    for (const providerName of remainingProviders) {
      const provider = this.providers.get(providerName);
      if (!provider) continue;
      
      try {
        logger.info({ 
          provider: providerName, 
          model: params.model 
        }, 'Trying fallback provider');
        
        // Adjust model name if needed for fallback provider
        const fallbackParams = { ...params };
        if (!provider.supportsModel(params.model)) {
          // Use provider's default model
          const config = this.getProviderConfig(providerName);
          fallbackParams.model = config.model || provider.metadata.capabilities.supportedModels[0];
          logger.debug({ 
            originalModel: params.model, 
            fallbackModel: fallbackParams.model 
          }, 'Using fallback model');
        }
        
        return await provider.chatCompletion(fallbackParams);
      } catch (error) {
        logger.warn({ 
          provider: providerName, 
          error 
        }, 'Fallback provider failed');
        continue;
      }
    }
    
    throw new Error('All providers failed. Please check your API keys and network connection.');
  }

  /**
   * Get list of available providers
   */
  public getAvailableProviders(): string[] {
    return Array.from(this.providers.keys());
  }

  /**
   * Get provider metadata
   */
  public getProviderMetadata(providerName: string) {
    const provider = this.providers.get(providerName);
    return provider?.metadata;
  }

  /**
   * Get all available models across all providers
   */
  public async getAllAvailableModels(): Promise<Record<string, string[]>> {
    const models: Record<string, string[]> = {};
    
    for (const [name, provider] of this.providers) {
      try {
        models[name] = await provider.getAvailableModels();
      } catch (error) {
        logger.warn({ provider: name, error }, 'Failed to get models');
        models[name] = provider.metadata.capabilities.supportedModels;
      }
    }
    
    return models;
  }

  /**
   * Validate all configured providers
   */
  public async validateAllProviders(): Promise<Record<string, boolean>> {
    const results: Record<string, boolean> = {};
    
    for (const providerName of this.fallbackChain) {
      try {
        const provider = this.providers.get(providerName);
        if (provider) {
          results[providerName] = await provider.validateCredentials();
        } else {
          await this.initializeProvider(providerName);
          const newProvider = this.providers.get(providerName);
          results[providerName] = newProvider ? await newProvider.validateCredentials() : false;
        }
      } catch (error) {
        logger.error({ provider: providerName, error }, 'Provider validation failed');
        results[providerName] = false;
      }
    }
    
    return results;
  }

  /**
   * Get usage statistics across all providers
   */
  public async getUsageStats(): Promise<Record<string, any>> {
    const stats: Record<string, any> = {};
    
    for (const [name, provider] of this.providers) {
      if (provider.getUsageStats) {
        try {
          stats[name] = await provider.getUsageStats();
        } catch (error) {
          logger.warn({ provider: name, error }, 'Failed to get usage stats');
        }
      }
    }
    
    return stats;
  }

  /**
   * Clean up all providers
   */
  public dispose(): void {
    for (const provider of this.providers.values()) {
      try {
        provider.dispose();
      } catch (error) {
        logger.error({ error }, 'Error disposing provider');
      }
    }
    
    this.providers.clear();
    this.currentProvider = null;
    this.initialized = false;
  }
}

// Singleton instance
let providerManagerInstance: ProviderManager | null = null;

/**
 * Get or create the provider manager instance
 */
export function getProviderManager(): ProviderManager {
  if (!providerManagerInstance) {
    providerManagerInstance = new ProviderManager();
  }
  return providerManagerInstance;
}

/**
 * Reset the provider manager (mainly for testing)
 */
export function resetProviderManager(): void {
  if (providerManagerInstance) {
    providerManagerInstance.dispose();
    providerManagerInstance = null;
  }
}