/**
 * Google AI (Gemini) Provider Implementation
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
 * Google/Gemini Provider using OpenAI-compatible endpoint
 */
export class GoogleProvider implements ILLMProvider {
  private client: OpenAI | null = null;
  private config: IProviderConfig | null = null;
  private usageStats = {
    tokensUsed: 0,
    requestsCount: 0,
    estimatedCost: 0
  };

  readonly metadata: IProviderMetadata = {
    name: 'google',
    displayName: 'Google AI (Gemini)',
    description: 'Google AI provider supporting Gemini models',
    website: 'https://ai.google.dev',
    capabilities: {
      chat: true,
      streaming: true,
      functionCalling: true,
      vision: true,
      embeddings: true,
      maxContextTokens: 2097152, // 2M context for Gemini 2.0
      maxOutputTokens: 8192,
      supportedModels: [
        'gemini-2.0-flash-exp',
        'gemini-2.0-flash',
        'gemini-1.5-pro',
        'gemini-1.5-pro-latest',
        'gemini-1.5-flash',
        'gemini-1.5-flash-latest',
        'gemini-1.5-flash-8b',
        'gemini-1.0-pro',
        'gemini-pro',
        'gemini-pro-vision'
      ]
    }
  };

  /**
   * Initialize the provider
   */
  async initialize(config: IProviderConfig): Promise<void> {
    this.config = config;
    
    // Google uses OpenAI-compatible endpoint
    const baseURL = config.baseURL || 'https://generativelanguage.googleapis.com/v1beta/openai/';
    
    // The OpenAI client will automatically add "Authorization: Bearer {apiKey}"
    // which is what Google's OpenAI-compatible endpoint expects
    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL,
      maxRetries: config.maxRetries || 3,
      timeout: config.timeout || 60000
    });

    logger.info({ 
      provider: 'google',
      baseURL,
      models: this.metadata.capabilities.supportedModels 
    }, 'Google provider initialized');
  }

  /**
   * Validate credentials by making a test request
   */
  async validateCredentials(): Promise<boolean> {
    if (!this.client) {
      logger.error('Google provider not initialized');
      return false;
    }

    try {
      // Try to list models or make a minimal completion
      const response = await this.client.chat.completions.create({
        model: 'gemini-2.0-flash',
        messages: [{ role: 'user', content: 'Hi' }],
        max_tokens: 5,
        temperature: 0
      });
      
      logger.debug({ provider: 'google' }, 'Credentials validated successfully');
      return true;
    } catch (error: any) {
      logger.error({ 
        provider: 'google',
        error: error.message,
        status: error.status 
      }, 'Credential validation failed');
      
      // Check for specific error codes
      if (error.status === 401 || error.status === 403) {
        logger.error('Invalid Google API key. Please check your GOOGLE_API_KEY environment variable.');
      }
      
      return false;
    }
  }

  /**
   * Check if a model is supported
   */
  supportsModel(model: string): boolean {
    // Normalize model name
    const normalizedModel = model.toLowerCase().replace('models/', '');
    
    // Check exact match
    if (this.metadata.capabilities.supportedModels.some(m => 
      m.toLowerCase() === normalizedModel
    )) {
      return true;
    }
    
    // Check pattern match for gemini models
    return /^(gemini|palm|bard)/i.test(normalizedModel);
  }

  /**
   * Get available models (attempts to fetch from API)
   */
  async getAvailableModels(): Promise<string[]> {
    try {
      // Note: OpenAI-compatible endpoint might not support model listing
      // Return predefined list for now
      return this.metadata.capabilities.supportedModels;
    } catch (error) {
      logger.warn({ error }, 'Failed to fetch models from Google API');
      return this.metadata.capabilities.supportedModels;
    }
  }

  /**
   * Perform chat completion
   */
  async chatCompletion(params: IChatCompletionParams): Promise<IChatCompletionResponse> {
    if (!this.client) {
      throw new Error('Google provider not initialized');
    }

    try {
      // Convert messages to OpenAI format
      const messages = this.convertMessages(params.messages);
      
      // Convert tools if provided
      const tools = params.tools ? this.convertTools(params.tools) : undefined;
      
      const startTime = Date.now();
      
      const response = await this.client.chat.completions.create({
        model: this.normalizeModelName(params.model),
        messages: messages as any,
        temperature: params.temperature ?? 0.7,
        max_tokens: params.maxTokens,
        top_p: params.topP,
        frequency_penalty: params.frequencyPenalty,
        presence_penalty: params.presencePenalty,
        stop: params.stop,
        tools: tools as any,
        tool_choice: params.toolChoice as any,
        response_format: params.responseFormat as any,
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
        provider: 'google',
        model: params.model,
        latency,
        usage: response.usage 
      }, 'Chat completion successful');

      // Convert response to our format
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
        provider: 'google',
        model: params.model,
        error: error.message,
        status: error.status
      }, 'Chat completion failed');
      
      // Enhance error message
      if (error.status === 429) {
        throw new Error('Google API rate limit exceeded. Please wait and try again.');
      } else if (error.status === 400) {
        throw new Error(`Invalid request to Google API: ${error.message}`);
      }
      
      throw error;
    }
  }

  /**
   * Stream chat completion
   */
  async *streamChatCompletion(params: IChatCompletionParams): AsyncIterableIterator<IStreamChunk> {
    if (!this.client) {
      throw new Error('Google provider not initialized');
    }

    try {
      const messages = this.convertMessages(params.messages);
      const tools = params.tools ? this.convertTools(params.tools) : undefined;
      
      const stream = await this.client.chat.completions.create({
        model: this.normalizeModelName(params.model),
        messages: messages as any,
        temperature: params.temperature ?? 0.7,
        max_tokens: params.maxTokens,
        top_p: params.topP,
        frequency_penalty: params.frequencyPenalty,
        presence_penalty: params.presencePenalty,
        stop: params.stop,
        tools: tools as any,
        tool_choice: params.toolChoice as any,
        response_format: params.responseFormat as any,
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
        provider: 'google',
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
    logger.debug('Google provider disposed');
  }

  /**
   * Convert messages to OpenAI format
   */
  private convertMessages(messages: ChatMessage[]): Array<any> {
    return messages.map(msg => {
      // Handle system, user, assistant, tool messages
      if (msg.role === 'tool') {
        return {
          role: 'tool',
          content: msg.content,
          tool_call_id: msg.name || 'tool_response'
        };
      }
      
      return {
        role: msg.role,
        content: msg.content,
        name: msg.name
      };
    });
  }

  /**
   * Convert tools to OpenAI format
   */
  private convertTools(tools: IToolDefinition[]): Array<any> {
    return tools.map(tool => ({
      type: tool.type,
      function: {
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters
      }
    }));
  }

  /**
   * Normalize model name for Google API
   */
  private normalizeModelName(model: string): string {
    // Remove 'models/' prefix if present
    let normalized = model.replace(/^models\//i, '');
    
    // Map common aliases
    const aliases: Record<string, string> = {
      'gemini-pro': 'gemini-1.0-pro',
      'gemini-flash': 'gemini-1.5-flash',
      'gemini-2-flash': 'gemini-2.0-flash',
      'gemini-2': 'gemini-2.0-flash'
    };
    
    return aliases[normalized.toLowerCase()] || normalized;
  }

  /**
   * Map finish reason to our format
   */
  private mapFinishReason(reason?: string): IChatCompletionResponse['finishReason'] {
    switch (reason) {
      case 'stop':
        return 'stop';
      case 'length':
      case 'max_tokens':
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
   * Estimate cost for Google/Gemini models
   */
  private estimateCost(promptTokens: number, completionTokens: number, model: string): number {
    // Gemini pricing (approximate as of 2024)
    // These are example rates - actual rates may vary
    const rates: Record<string, { input: number; output: number }> = {
      'gemini-2.0-flash': { input: 0.075 / 1000000, output: 0.30 / 1000000 },
      'gemini-1.5-flash': { input: 0.075 / 1000000, output: 0.30 / 1000000 },
      'gemini-1.5-pro': { input: 1.25 / 1000000, output: 5.00 / 1000000 },
      'gemini-1.0-pro': { input: 0.50 / 1000000, output: 1.50 / 1000000 }
    };
    
    const modelKey = Object.keys(rates).find(key => 
      model.toLowerCase().includes(key.replace('gemini-', ''))
    );
    
    const rate = rates[modelKey || 'gemini-1.5-flash'];
    return (promptTokens * rate.input) + (completionTokens * rate.output);
  }
}