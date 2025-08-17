/**
 * Provider Adapter - Bridges ProviderManager with existing OpenAI client interface
 */

import OpenAI from 'openai';
import { getProviderManager } from './provider-manager.js';
import { createLogger } from '../../util/logger.js';
import type { IChatCompletionParams } from './interfaces.js';

const logger = createLogger();

/**
 * Creates an OpenAI-compatible client that uses ProviderManager internally
 * This allows gradual migration from OpenAI-specific code to provider-agnostic code
 */
export class ProviderAdapter {
  private providerManager = getProviderManager();
  private currentModel: string;
  private initialized = false;

  constructor(private options: { model?: string; apiKey?: string; baseURL?: string }) {
    this.currentModel = options.model || process.env.DEFAULT_MODEL || 'gemini-2.0-flash';
  }

  /**
   * Initialize the adapter
   */
  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      await this.providerManager.initialize();
      this.initialized = true;
    }
  }

  /**
   * Create a chat completion (OpenAI-compatible interface)
   */
  async create(params: {
    model: string;
    messages: any[];
    temperature?: number;
    max_tokens?: number;
    top_p?: number;
    frequency_penalty?: number;
    presence_penalty?: number;
    stop?: string | string[];
    tools?: any[];
    tool_choice?: any;
    response_format?: any;
    stream?: false;
  }): Promise<OpenAI.Chat.ChatCompletion>;
  
  async create(params: {
    model: string;
    messages: any[];
    temperature?: number;
    max_tokens?: number;
    stream: true;
  }): Promise<AsyncIterable<OpenAI.Chat.ChatCompletionChunk>>;
  
  async create(params: any): Promise<any> {
    await this.ensureInitialized();

    try {
      // Convert to provider-agnostic format
      const providerParams: IChatCompletionParams = {
        model: params.model || this.currentModel,
        messages: params.messages,
        temperature: params.temperature,
        maxTokens: params.max_tokens,
        topP: params.top_p,
        frequencyPenalty: params.frequency_penalty,
        presencePenalty: params.presence_penalty,
        stop: params.stop,
        tools: params.tools,
        toolChoice: params.tool_choice,
        responseFormat: params.response_format,
        stream: params.stream
      };

      if (params.stream) {
        // Return async iterable for streaming
        return this.streamAdapter(providerParams);
      } else {
        // Return regular completion
        const response = await this.providerManager.chatCompletion(providerParams);
        
        // Convert back to OpenAI format
        return {
          id: response.id,
          object: 'chat.completion',
          created: Date.now(),
          model: response.model,
          choices: [{
            index: 0,
            message: {
              role: response.role,
              content: response.content,
              tool_calls: response.toolCalls
            },
            finish_reason: response.finishReason || 'stop'
          }],
          usage: response.usage ? {
            prompt_tokens: response.usage.promptTokens,
            completion_tokens: response.usage.completionTokens,
            total_tokens: response.usage.totalTokens
          } : undefined
        };
      }
    } catch (error: any) {
      logger.error({ error: error.message }, 'Provider adapter error');
      throw error;
    }
  }

  /**
   * Stream adapter to convert provider stream to OpenAI format
   */
  private async *streamAdapter(params: IChatCompletionParams): AsyncIterable<OpenAI.Chat.ChatCompletionChunk> {
    const stream = this.providerManager.streamChatCompletion(params);
    
    for await (const chunk of stream) {
      yield {
        id: 'stream-' + Date.now(),
        object: 'chat.completion.chunk',
        created: Date.now(),
        model: params.model,
        choices: [{
          index: 0,
          delta: {
            content: chunk.delta?.content,
            tool_calls: chunk.delta?.toolCalls
          } as any,
          finish_reason: chunk.finishReason as any
        }]
      };
    }
  }
}

/**
 * Create an OpenAI-compatible client that uses ProviderManager
 * This replaces the direct OpenAI client creation
 */
export function createProviderClient(options: {
  apiKey?: string;
  baseURL?: string;
  model?: string;
}): any {
  const adapter = new ProviderAdapter(options);
  
  // Create a mock OpenAI client structure
  return {
    chat: {
      completions: adapter
    },
    // Add other OpenAI client methods as needed
    models: {
      list: async () => {
        const manager = getProviderManager();
        await manager.initialize();
        const models = await manager.getAllAvailableModels();
        return {
          data: Object.values(models).flat().map(id => ({ id, object: 'model' }))
        };
      }
    }
  };
}

/**
 * Enhanced createOpenAIClient that automatically selects provider based on model
 */
export function createSmartClient(options: OpenAIProviderOptions & { model?: string }) {
  const model = options.model || process.env.DEFAULT_MODEL || 'gemini-2.0-flash';
  
  logger.debug({ model, options }, 'Creating smart client');
  
  // Detect provider from model name
  const manager = getProviderManager();
  const detectedProvider = manager.detectProviderFromModel(model);
  
  logger.info({ 
    model, 
    detectedProvider,
    usingProvider: detectedProvider || 'fallback' 
  }, 'Smart client provider detection');
  
  // Return provider-aware client
  return createProviderClient({
    apiKey: options.apiKey,
    baseURL: options.baseURL,
    model
  });
}