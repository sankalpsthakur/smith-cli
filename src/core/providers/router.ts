// Legacy router maintained for backward compatibility
// All new code should use EnhancedProviderRouter from './enhanced-router.js'

import { SmithConfig, ProviderConfig } from '../config/config.js';
import { ChatMessage } from '../llm/interface.js';
import { EnhancedProviderRouter, ProviderConfig as EnhancedProviderConfig } from './enhanced-router.js';

/**
 * @deprecated Use EnhancedProviderRouter instead
 * Legacy interface maintained for backward compatibility
 */
export type LLMProvider = {
  id: string;
  chat: (args: {
    model: string;
    messages: ChatMessage[];
    temperature?: number;
  }) => Promise<string>;
  stream?: (args: {
    model: string;
    messages: ChatMessage[];
    onToken: (t: string) => void;
    temperature?: number;
  }) => Promise<void>;
};

/**
 * @deprecated Use EnhancedProviderRouter instead
 * Legacy router that proxies to EnhancedProviderRouter for backward compatibility
 */
export class ProviderRouter {
  private enhancedRouter: EnhancedProviderRouter;
  private defaultProviderId: string | undefined;
  private defaultModel: string | undefined;

  constructor(cfg: SmithConfig) {
    this.defaultProviderId = cfg.defaults?.providerId;
    this.defaultModel = cfg.defaults?.model;
    
    // Create enhanced router with backward compatibility mode
    this.enhancedRouter = new EnhancedProviderRouter({
      type: 'priority',
      fallbackEnabled: true,
      retryEnabled: false, // Disable for legacy compatibility
      circuitBreakerEnabled: false // Disable for legacy compatibility
    });

    // Convert legacy config to enhanced format
    this.initializeFromLegacyConfig(cfg);
  }

  private async initializeFromLegacyConfig(cfg: SmithConfig): Promise<void> {
    for (const pc of cfg.providers ?? []) {
      if (pc.kind === 'openai-compatible') {
        const enhancedConfig = this.convertToEnhancedConfig(pc);
        await this.enhancedRouter.registerProvider(enhancedConfig);
      }
    }
  }

  private convertToEnhancedConfig(pc: ProviderConfig): EnhancedProviderConfig {
    return {
      name: pc.id || 'default',
      type: 'openai', // Default to OpenAI compatible
      apiKey: pc.apiKey,
      endpoint: pc.baseURL,
      models: pc.model ? [pc.model] : ['gpt-4o-mini'],
      priority: 1,
      features: {
        streaming: true,
        functions: true,
        vision: false,
        embeddings: false
      },
      healthCheck: {
        enabled: false,
        interval: 60000,
        timeout: 10000
      }
    };
  }

  register(p: LLMProvider): void {
    // For legacy compatibility, convert LLMProvider to enhanced format
    const enhancedConfig: EnhancedProviderConfig = {
      name: p.id,
      type: 'custom',
      models: ['unknown'],
      priority: 1,
      features: {
        streaming: !!p.stream,
        functions: false,
        vision: false,
        embeddings: false
      }
    };
    
    this.enhancedRouter.registerProvider(enhancedConfig).catch(console.error);
  }

  get(providerId?: string): LLMProvider | undefined {
    const id = providerId ?? this.defaultProviderId ?? 'default';
    
    // Return a legacy-compatible wrapper
    return {
      id,
      async chat({ model, messages, temperature = 0.2 }) {
        try {
          const response = await this.enhancedRouter.route({
            messages,
            model,
            temperature,
            stream: false
          });
          return response.choices?.[0]?.message?.content ?? '';
        } catch (error) {
          console.error('Legacy router chat error:', error);
          return `ERROR: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
      async stream({ model, messages, onToken, temperature = 0.2 }) {
        try {
          const stream = await this.enhancedRouter.route({
            messages,
            model,
            temperature,
            stream: true
          });
          
          if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
            for await (const chunk of stream) {
              const delta = chunk.choices?.[0]?.delta?.content;
              if (delta) onToken(delta);
            }
          }
        } catch (error) {
          console.error('Legacy router stream error:', error);
          onToken(`ERROR: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
      }
    };
  }

  getDefaultModel(fallback: string): string {
    return this.defaultModel ?? fallback;
  }

  /**
   * Get access to the underlying enhanced router for advanced features
   */
  getEnhancedRouter(): EnhancedProviderRouter {
    return this.enhancedRouter;
  }
}
