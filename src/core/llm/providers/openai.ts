/**
 * OpenAI Provider Implementation
 */

import OpenAI from 'openai';
import { createLogger } from '../../../util/logger.js';
import type {
  ILLMProvider,
  IProviderConfig,
  IProviderMetadata,
  IChatCompletionParams,
  IChatCompletionResponse,
  IStreamChunk,
  IToolDefinition
} from '../interfaces.js';
import type { ChatMessage } from '../interface.js';

const logger = createLogger();

/**
 * OpenAI Provider
 */
export class OpenAIProvider implements ILLMProvider {
  private client: OpenAI | null = null;
  private config: IProviderConfig | null = null;
  private usageStats = {
    tokensUsed: 0,
    requestsCount: 0,
    estimatedCost: 0
  };

  readonly metadata: IProviderMetadata = {
    name: 'openai',
    displayName: 'OpenAI',
    description: 'OpenAI provider supporting GPT models',
    website: 'https://openai.com',
    capabilities: {
      chat: true,
      streaming: true,
      functionCalling: true,
      vision: true,
      embeddings: true,
      maxContextTokens: 128000, // GPT-4o context
      maxOutputTokens: 16384,
      supportedModels: [
        'gpt-4o',
        'gpt-4o-mini',
        'gpt-4-turbo',
        'gpt-4-turbo-preview',
        'gpt-4',
        'gpt-4-32k',
        'gpt-3.5-turbo',
        'gpt-3.5-turbo-16k',
        'o1-preview',
        'o1-mini',
        'o3-mini'
      ]
    }
  };

  /**
   * Initialize the provider
   */
  async initialize(config: IProviderConfig): Promise<void> {
    this.config = config;
    
    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseURL || 'https://api.openai.com/v1',
      organization: config.organization,
      maxRetries: config.maxRetries || 3,
      timeout: config.timeout || 60000
    });

    logger.info({ 
      provider: 'openai',
      baseURL: config.baseURL || 'https://api.openai.com/v1',
      organization: config.organization,
      models: this.metadata.capabilities.supportedModels 
    }, 'OpenAI provider initialized');
  }

  /**
   * Validate credentials
   */
  async validateCredentials(): Promise<boolean> {
    if (!this.client) {
      logger.error('OpenAI provider not initialized');
      return false;
    }

    try {
      // Try to list models
      const models = await this.client.models.list();
      logger.debug({ 
        provider: 'openai',
        modelCount: models.data.length 
      }, 'Credentials validated successfully');
      return true;
    } catch (error: any) {
      logger.error({ 
        provider: 'openai',
        error: error.message,
        status: error.status 
      }, 'Credential validation failed');
      
      if (error.status === 401) {
        logger.error('Invalid OpenAI API key. Please check your OPENAI_API_KEY environment variable.');
      }
      
      return false;
    }
  }

  /**
   * Check if a model is supported
   */
  supportsModel(model: string): boolean {
    const normalizedModel = model.toLowerCase();
    
    // Check exact match
    if (this.metadata.capabilities.supportedModels.some(m => 
      m.toLowerCase() === normalizedModel
    )) {
      return true;
    }
    
    // Check pattern match for OpenAI models
    return /^(gpt|davinci|curie|babbage|ada|text-|code-|o1|o3)/i.test(normalizedModel);
  }

  /**
   * Get available models from API
   */
  async getAvailableModels(): Promise<string[]> {
    if (!this.client) {
      return this.metadata.capabilities.supportedModels;
    }

    try {
      const models = await this.client.models.list();
      const chatModels = models.data
        .filter(m => m.id.includes('gpt') || m.id.includes('o1') || m.id.includes('o3'))
        .map(m => m.id)
        .sort();
      
      return chatModels.length > 0 ? chatModels : this.metadata.capabilities.supportedModels;
    } catch (error) {
      logger.warn({ error }, 'Failed to fetch models from OpenAI API');
      return this.metadata.capabilities.supportedModels;
    }
  }

  /**
   * Perform chat completion
   */
  async chatCompletion(params: IChatCompletionParams): Promise<IChatCompletionResponse> {
    if (!this.client) {
      throw new Error('OpenAI provider not initialized');
    }

    try {
      const startTime = Date.now();
      
      const response = await this.client.chat.completions.create({
        model: params.model,
        messages: params.messages as OpenAI.Chat.ChatCompletionMessageParam[],
        temperature: params.temperature,
        max_tokens: params.maxTokens,
        top_p: params.topP,
        frequency_penalty: params.frequencyPenalty,
        presence_penalty: params.presencePenalty,
        stop: params.stop,
        tools: params.tools as OpenAI.Chat.ChatCompletionTool[],
        tool_choice: params.toolChoice as OpenAI.Chat.ChatCompletionToolChoiceOption,
        response_format: params.responseFormat as OpenAI.Chat.ChatCompletionResponseFormat,
        stream: false
      });

      const latency = Date.now() - startTime;
      
      // Update usage stats
      if (response.usage) {
        this.usageStats.tokensUsed += response.usage.total_tokens;
        this.usageStats.requestsCount++;
        this.usageStats.estimatedCost += this.estimateCost(
          response.usage.prompt_tokens,
          response.usage.completion_tokens,
          params.model
        );
      }

      logger.debug({ 
        provider: 'openai',
        model: params.model,
        latency,
        usage: response.usage 
      }, 'Chat completion successful');

      return {
        id: response.id,
        model: response.model,
        content: response.choices[0]?.message?.content || '',
        role: 'assistant',
        toolCalls: response.choices[0]?.message?.tool_calls?.map(tc => ({
          id: tc.id,
          type: 'function' as const,
          function: {
            name: tc.function.name,
            arguments: tc.function.arguments
          }
        })),
        usage: response.usage ? {
          promptTokens: response.usage.prompt_tokens,
          completionTokens: response.usage.completion_tokens,
          totalTokens: response.usage.total_tokens
        } : undefined,
        finishReason: this.mapFinishReason(response.choices[0]?.finish_reason)
      };
    } catch (error: any) {
      logger.error({ 
        provider: 'openai',
        model: params.model,
        error: error.message,
        status: error.status
      }, 'Chat completion failed');
      
      if (error.status === 429) {
        throw new Error('OpenAI API rate limit exceeded. Please wait and try again.');
      } else if (error.status === 400) {
        throw new Error(`Invalid request to OpenAI API: ${error.message}`);
      }
      
      throw error;
    }
  }

  /**
   * Stream chat completion
   */
  async *streamChatCompletion(params: IChatCompletionParams): AsyncIterableIterator<IStreamChunk> {
    if (!this.client) {
      throw new Error('OpenAI provider not initialized');
    }

    try {
      const stream = await this.client.chat.completions.create({
        model: params.model,
        messages: params.messages as OpenAI.Chat.ChatCompletionMessageParam[],
        temperature: params.temperature,
        max_tokens: params.maxTokens,
        top_p: params.topP,
        frequency_penalty: params.frequencyPenalty,
        presence_penalty: params.presencePenalty,
        stop: params.stop,
        tools: params.tools as OpenAI.Chat.ChatCompletionTool[],
        tool_choice: params.toolChoice as OpenAI.Chat.ChatCompletionToolChoiceOption,
        response_format: params.responseFormat as OpenAI.Chat.ChatCompletionResponseFormat,
        stream: true
      });

      let totalTokens = 0;
      
      for await (const chunk of stream) {
        if (params.signal?.aborted) {
          throw new Error('Stream aborted');
        }
        
        // Track tokens (approximate)
        if (chunk.choices[0]?.delta?.content) {
          totalTokens += Math.ceil(chunk.choices[0].delta.content.length / 4);
        }
        
        yield {
          delta: {
            content: chunk.choices[0]?.delta?.content,
            toolCalls: chunk.choices[0]?.delta?.tool_calls?.map((tc: any, index: number) => ({
              index,
              id: tc.id,
              type: tc.type,
              function: tc.function ? {
                name: tc.function.name,
                arguments: tc.function.arguments
              } : undefined
            }))
          },
          finishReason: chunk.choices[0]?.finish_reason
        };
      }
      
      // Update stats
      this.usageStats.requestsCount++;
      this.usageStats.tokensUsed += totalTokens;
      
    } catch (error: any) {
      logger.error({ 
        provider: 'openai',
        model: params.model,
        error: error.message 
      }, 'Stream chat completion failed');
      throw error;
    }
  }

  /**
   * Get usage statistics
   */
  async getUsageStats() {
    return { ...this.usageStats };
  }

  /**
   * Clean up resources
   */
  dispose(): void {
    this.client = null;
    this.config = null;
    logger.debug('OpenAI provider disposed');
  }

  /**
   * Map finish reason
   */
  private mapFinishReason(reason?: string): IChatCompletionResponse['finishReason'] {
    switch (reason) {
      case 'stop':
        return 'stop';
      case 'length':
        return 'length';
      case 'tool_calls':
      case 'function_call':
        return 'tool_calls';
      case 'content_filter':
        return 'content_filter';
      default:
        return undefined;
    }
  }

  /**
   * Estimate cost for OpenAI models
   */
  private estimateCost(promptTokens: number, completionTokens: number, model: string): number {
    // OpenAI pricing (as of 2024)
    const rates: Record<string, { input: number; output: number }> = {
      'gpt-4o': { input: 2.50 / 1000000, output: 10.00 / 1000000 },
      'gpt-4o-mini': { input: 0.15 / 1000000, output: 0.60 / 1000000 },
      'gpt-4-turbo': { input: 10.00 / 1000000, output: 30.00 / 1000000 },
      'gpt-4': { input: 30.00 / 1000000, output: 60.00 / 1000000 },
      'gpt-3.5-turbo': { input: 0.50 / 1000000, output: 1.50 / 1000000 },
      'o1-preview': { input: 15.00 / 1000000, output: 60.00 / 1000000 },
      'o1-mini': { input: 3.00 / 1000000, output: 12.00 / 1000000 }
    };
    
    const modelKey = Object.keys(rates).find(key => 
      model.toLowerCase().includes(key)
    );
    
    const rate = rates[modelKey || 'gpt-3.5-turbo'];
    return (promptTokens * rate.input) + (completionTokens * rate.output);
  }
}