/**
 * Azure OpenAI Provider Implementation
 */

import OpenAI from 'openai';
import { createLogger } from '../../../util/logger.js';
import type {
  ILLMProvider,
  IProviderConfig,
  IProviderMetadata,
  IChatCompletionParams,
  IChatCompletionResponse,
  IStreamChunk
} from '../interfaces.js';

const logger = createLogger();

/**
 * Azure OpenAI Provider
 */
export class AzureOpenAIProvider implements ILLMProvider {
  private client: OpenAI | null = null;
  private config: IProviderConfig | null = null;
  private usageStats = {
    tokensUsed: 0,
    requestsCount: 0,
    estimatedCost: 0
  };

  readonly metadata: IProviderMetadata = {
    name: 'azure',
    displayName: 'Azure OpenAI',
    description: 'Azure OpenAI Service provider',
    website: 'https://azure.microsoft.com/services/cognitive-services/openai-service/',
    capabilities: {
      chat: true,
      streaming: true,
      functionCalling: true,
      vision: true,
      embeddings: true,
      maxContextTokens: 128000,
      maxOutputTokens: 16384,
      supportedModels: [
        'gpt-4o',
        'gpt-4',
        'gpt-4-32k',
        'gpt-35-turbo',
        'gpt-35-turbo-16k'
      ]
    }
  };

  /**
   * Initialize the provider
   */
  async initialize(config: IProviderConfig): Promise<void> {
    this.config = config;
    
    if (!config.baseURL) {
      throw new Error('Azure OpenAI requires AZURE_OPENAI_ENDPOINT to be set');
    }

    // Azure OpenAI uses a different URL format
    const apiVersion = '2024-02-01';
    const baseURL = config.baseURL.endsWith('/') 
      ? config.baseURL.slice(0, -1) 
      : config.baseURL;

    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL: `${baseURL}/openai`,
      defaultHeaders: {
        'api-key': config.apiKey
      },
      defaultQuery: {
        'api-version': apiVersion
      },
      maxRetries: config.maxRetries || 3,
      timeout: config.timeout || 60000
    });

    logger.info({ 
      provider: 'azure',
      endpoint: baseURL,
      apiVersion,
      models: this.metadata.capabilities.supportedModels 
    }, 'Azure OpenAI provider initialized');
  }

  /**
   * Validate credentials
   */
  async validateCredentials(): Promise<boolean> {
    if (!this.client || !this.config?.apiKey || !this.config?.baseURL) {
      logger.error('Azure OpenAI provider not properly configured');
      return false;
    }

    try {
      // Try a minimal completion with default deployment
      const response = await this.client.chat.completions.create({
        model: this.config.model || 'gpt-35-turbo',
        messages: [{ role: 'user', content: 'test' }],
        max_tokens: 1
      });
      
      logger.debug('Azure OpenAI credentials validated');
      return true;
    } catch (error: any) {
      logger.error({ 
        provider: 'azure',
        error: error.message,
        status: error.status 
      }, 'Azure credential validation failed');
      return false;
    }
  }

  /**
   * Check if a model is supported
   */
  supportsModel(model: string): boolean {
    // Azure uses deployment names, which can be custom
    // Accept any model starting with common prefixes
    return /^(gpt|azure|deployment)/i.test(model);
  }

  /**
   * Get available models
   */
  async getAvailableModels(): Promise<string[]> {
    // Azure doesn't provide a models list API
    // Return configured deployment name or defaults
    if (this.config?.model) {
      return [this.config.model];
    }
    return this.metadata.capabilities.supportedModels;
  }

  /**
   * Perform chat completion
   */
  async chatCompletion(params: IChatCompletionParams): Promise<IChatCompletionResponse> {
    if (!this.client) {
      throw new Error('Azure OpenAI provider not initialized');
    }

    try {
      const startTime = Date.now();
      
      // Azure uses deployment name instead of model name
      const deploymentName = this.mapModelToDeployment(params.model);
      
      const response = await this.client.chat.completions.create({
        model: deploymentName,
        messages: params.messages as any,
        temperature: params.temperature,
        max_tokens: params.maxTokens,
        top_p: params.topP,
        frequency_penalty: params.frequencyPenalty,
        presence_penalty: params.presencePenalty,
        stop: params.stop,
        tools: params.tools as any,
        tool_choice: params.toolChoice as any,
        response_format: params.responseFormat as any,
        stream: false
      });

      const latency = Date.now() - startTime;
      
      // Update usage stats
      if (response.usage) {
        this.usageStats.tokensUsed += response.usage.total_tokens;
        this.usageStats.requestsCount++;
      }

      logger.debug({ 
        provider: 'azure',
        deployment: deploymentName,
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
        provider: 'azure',
        model: params.model,
        error: error.message 
      }, 'Chat completion failed');
      throw error;
    }
  }

  /**
   * Stream chat completion
   */
  async *streamChatCompletion(params: IChatCompletionParams): AsyncIterableIterator<IStreamChunk> {
    if (!this.client) {
      throw new Error('Azure OpenAI provider not initialized');
    }

    try {
      const deploymentName = this.mapModelToDeployment(params.model);
      
      const stream = await this.client.chat.completions.create({
        model: deploymentName,
        messages: params.messages as any,
        temperature: params.temperature,
        max_tokens: params.maxTokens,
        stream: true
      });

      for await (const chunk of stream) {
        if (params.signal?.aborted) {
          throw new Error('Stream aborted');
        }
        
        yield {
          delta: {
            content: chunk.choices[0]?.delta?.content
          },
          finishReason: chunk.choices[0]?.finish_reason
        };
      }
      
      this.usageStats.requestsCount++;
      
    } catch (error: any) {
      logger.error({ 
        provider: 'azure',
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
    logger.debug('Azure OpenAI provider disposed');
  }

  /**
   * Map model name to Azure deployment name
   */
  private mapModelToDeployment(model: string): string {
    // If it looks like a deployment name, use as-is
    if (model.startsWith('deployment-') || model.startsWith('azure-')) {
      return model.replace(/^(deployment-|azure-)/, '');
    }
    
    // Map common model names to typical deployment names
    const mappings: Record<string, string> = {
      'gpt-4o': 'gpt-4o',
      'gpt-4': 'gpt-4',
      'gpt-3.5-turbo': 'gpt-35-turbo',
      'gpt-35-turbo': 'gpt-35-turbo'
    };
    
    return mappings[model.toLowerCase()] || model;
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
        return 'tool_calls';
      case 'content_filter':
        return 'content_filter';
      default:
        return undefined;
    }
  }
}