/**
 * Response Normalizer for Different LLM Providers
 * 
 * This module handles the normalization of responses from different providers
 * into a unified format for consistent handling across the application.
 * 
 * @module core/llm/response-normalizer
 */

import type {
  ChatCompletionResponse,
  StreamChunk,
  Message,
  MessageRole,
  TokenUsage,
  FinishReason,
  ProviderType,
  LLMError,
  AuthenticationError,
  RateLimitError,
  ModelNotFoundError,
  InvalidRequestError,
  NetworkError,
  ContentFilterError,
  ToolCall
} from './interfaces.js';
import { ToolTranslator } from './tool-translator.js';

/**
 * OpenAI response format
 */
interface OpenAIResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: string;
      content: string | null;
      tool_calls?: Array<{
        id: string;
        type: 'function';
        function: {
          name: string;
          arguments: string;
        };
      }>;
    };
    finish_reason: string;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  system_fingerprint?: string;
}

/**
 * OpenAI stream chunk format
 */
interface OpenAIStreamChunk {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: {
      role?: string;
      content?: string;
      tool_calls?: Array<{
        index: number;
        id?: string;
        type?: 'function';
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

/**
 * Anthropic response format
 */
interface AnthropicResponse {
  id: string;
  type: 'message';
  role: 'assistant';
  content: Array<{
    type: 'text' | 'tool_use';
    text?: string;
    id?: string;
    name?: string;
    input?: Record<string, unknown>;
  }>;
  model: string;
  stop_reason: string | null;
  stop_sequence: string | null;
  usage: {
    input_tokens: number;
    output_tokens: number;
  };
}

/**
 * Google (Gemini) response format
 */
interface GoogleResponse {
  candidates: Array<{
    content: {
      parts: Array<{
        text?: string;
        functionCall?: {
          name: string;
          args: Record<string, unknown>;
        };
      }>;
      role: string;
    };
    finishReason?: string;
    index: number;
    safetyRatings?: Array<{
      category: string;
      probability: string;
    }>;
  }>;
  promptFeedback?: {
    safetyRatings?: Array<{
      category: string;
      probability: string;
    }>;
  };
  usageMetadata?: {
    promptTokenCount: number;
    candidatesTokenCount: number;
    totalTokenCount: number;
  };
}

/**
 * Response normalizer class
 */
export class ResponseNormalizer {
  /**
   * Normalize a provider-specific response to unified format
   */
  static normalizeResponse(
    response: unknown,
    provider: ProviderType
  ): ChatCompletionResponse {
    switch (provider) {
      case 'openai':
      case 'azure':
        return this.normalizeOpenAIResponse(response as OpenAIResponse);
      
      case 'anthropic':
        return this.normalizeAnthropicResponse(response as AnthropicResponse);
      
      case 'google':
        return this.normalizeGoogleResponse(response as GoogleResponse);
      
      default:
        // For unknown providers, attempt basic normalization
        return this.normalizeGenericResponse(response);
    }
  }

  /**
   * Normalize streaming chunks
   */
  static normalizeStreamChunk(
    chunk: unknown,
    provider: ProviderType
  ): StreamChunk {
    switch (provider) {
      case 'openai':
      case 'azure':
        return this.normalizeOpenAIStreamChunk(chunk as OpenAIStreamChunk);
      
      case 'anthropic':
        return this.normalizeAnthropicStreamChunk(chunk);
      
      case 'google':
        return this.normalizeGoogleStreamChunk(chunk);
      
      default:
        return this.normalizeGenericStreamChunk(chunk);
    }
  }

  /**
   * Normalize error responses
   */
  static normalizeError(
    error: unknown,
    provider: ProviderType
  ): LLMError {
    // Handle different error formats
    if (error instanceof LLMError) {
      return error;
    }

    const errorObj = error as any;

    // OpenAI/Azure error format
    if (errorObj?.error) {
      return this.normalizeOpenAIError(errorObj.error, provider);
    }

    // Anthropic error format
    if (errorObj?.type === 'error') {
      return this.normalizeAnthropicError(errorObj, provider);
    }

    // Google error format
    if (errorObj?.error?.code) {
      return this.normalizeGoogleError(errorObj.error, provider);
    }

    // Generic error
    const message = errorObj?.message || String(error);
    return new LLMError(message, 'UNKNOWN_ERROR', provider, { originalError: error });
  }

  /**
   * Normalize OpenAI response
   */
  private static normalizeOpenAIResponse(
    response: OpenAIResponse
  ): ChatCompletionResponse {
    const choice = response.choices[0];
    const message: Message = {
      role: choice.message.role as MessageRole,
      content: choice.message.content || ''
    };

    // Handle tool calls
    if (choice.message.tool_calls) {
      const toolCalls = ToolTranslator.fromProviderToolCalls(
        choice.message.tool_calls,
        'openai'
      );
      message.content = {
        type: 'tool_call',
        toolCalls
      };
    }

    return {
      id: response.id,
      model: response.model,
      message,
      usage: response.usage ? {
        promptTokens: response.usage.prompt_tokens,
        completionTokens: response.usage.completion_tokens,
        totalTokens: response.usage.total_tokens
      } : undefined,
      finishReason: this.normalizeFinishReason(choice.finish_reason),
      systemFingerprint: response.system_fingerprint,
      created: new Date(response.created * 1000)
    };
  }

  /**
   * Normalize Anthropic response
   */
  private static normalizeAnthropicResponse(
    response: AnthropicResponse
  ): ChatCompletionResponse {
    // Combine text content and tool uses
    let content: string | Message['content'] = '';
    const toolCalls: ToolCall[] = [];

    for (const block of response.content) {
      if (block.type === 'text') {
        content = (content || '') + (block.text || '');
      } else if (block.type === 'tool_use' && block.id && block.name) {
        toolCalls.push({
          id: block.id,
          name: block.name,
          arguments: block.input || {},
          type: 'tool'
        });
      }
    }

    if (toolCalls.length > 0) {
      content = {
        type: 'tool_call',
        toolCalls
      };
    }

    const message: Message = {
      role: 'assistant',
      content
    };

    return {
      id: response.id,
      model: response.model,
      message,
      usage: {
        promptTokens: response.usage.input_tokens,
        completionTokens: response.usage.output_tokens,
        totalTokens: response.usage.input_tokens + response.usage.output_tokens
      },
      finishReason: this.normalizeAnthropicFinishReason(response.stop_reason),
      created: new Date()
    };
  }

  /**
   * Normalize Google response
   */
  private static normalizeGoogleResponse(
    response: GoogleResponse
  ): ChatCompletionResponse {
    const candidate = response.candidates[0];
    let content: string | Message['content'] = '';
    const toolCalls: ToolCall[] = [];

    for (const part of candidate.content.parts) {
      if (part.text) {
        content = (content || '') + part.text;
      } else if (part.functionCall) {
        toolCalls.push({
          id: `call_${toolCalls.length}_${part.functionCall.name}`,
          name: part.functionCall.name,
          arguments: part.functionCall.args,
          type: 'function'
        });
      }
    }

    if (toolCalls.length > 0) {
      content = {
        type: 'tool_call',
        toolCalls
      };
    }

    const message: Message = {
      role: candidate.content.role as MessageRole,
      content
    };

    return {
      id: `response_${Date.now()}`,
      model: 'gemini', // Google doesn't return model in response
      message,
      usage: response.usageMetadata ? {
        promptTokens: response.usageMetadata.promptTokenCount,
        completionTokens: response.usageMetadata.candidatesTokenCount,
        totalTokens: response.usageMetadata.totalTokenCount
      } : undefined,
      finishReason: this.normalizeGoogleFinishReason(candidate.finishReason),
      created: new Date()
    };
  }

  /**
   * Normalize generic response (fallback)
   */
  private static normalizeGenericResponse(response: any): ChatCompletionResponse {
    return {
      id: response.id || `response_${Date.now()}`,
      model: response.model || 'unknown',
      message: {
        role: 'assistant',
        content: response.content || response.text || ''
      },
      finishReason: 'stop',
      created: new Date()
    };
  }

  /**
   * Normalize OpenAI stream chunk
   */
  private static normalizeOpenAIStreamChunk(
    chunk: OpenAIStreamChunk
  ): StreamChunk {
    const choice = chunk.choices[0];
    const delta = choice.delta;

    let toolCalls: Partial<ToolCall>[] | undefined;
    if (delta.tool_calls) {
      toolCalls = delta.tool_calls.map(tc => ({
        id: tc.id,
        name: tc.function?.name,
        arguments: tc.function?.arguments ? 
          JSON.parse(tc.function.arguments) : undefined,
        type: 'function' as const
      }));
    }

    return {
      id: chunk.id,
      index: choice.index,
      delta: {
        role: delta.role as MessageRole | undefined,
        content: delta.content,
        toolCalls
      },
      finishReason: choice.finish_reason ? 
        this.normalizeFinishReason(choice.finish_reason) : undefined,
      usage: chunk.usage ? {
        promptTokens: chunk.usage.prompt_tokens,
        completionTokens: chunk.usage.completion_tokens,
        totalTokens: chunk.usage.total_tokens
      } : undefined
    };
  }

  /**
   * Normalize Anthropic stream chunk
   */
  private static normalizeAnthropicStreamChunk(chunk: any): StreamChunk {
    // Anthropic stream events have different types
    let delta: StreamChunk['delta'] = {};
    let finishReason: FinishReason | undefined;

    if (chunk.type === 'content_block_start') {
      if (chunk.content_block?.type === 'text') {
        delta.content = chunk.content_block.text || '';
      }
    } else if (chunk.type === 'content_block_delta') {
      if (chunk.delta?.type === 'text_delta') {
        delta.content = chunk.delta.text || '';
      }
    } else if (chunk.type === 'message_stop') {
      finishReason = 'stop';
    }

    return {
      id: chunk.message?.id || `chunk_${Date.now()}`,
      index: chunk.index || 0,
      delta,
      finishReason
    };
  }

  /**
   * Normalize Google stream chunk
   */
  private static normalizeGoogleStreamChunk(chunk: any): StreamChunk {
    // Google streaming format varies
    const candidate = chunk.candidates?.[0];
    if (!candidate) {
      return {
        id: `chunk_${Date.now()}`,
        index: 0,
        delta: {}
      };
    }

    let content = '';
    const toolCalls: Partial<ToolCall>[] = [];

    for (const part of candidate.content?.parts || []) {
      if (part.text) {
        content += part.text;
      } else if (part.functionCall) {
        toolCalls.push({
          name: part.functionCall.name,
          arguments: part.functionCall.args
        });
      }
    }

    return {
      id: `chunk_${Date.now()}`,
      index: candidate.index || 0,
      delta: {
        content: content || undefined,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined
      },
      finishReason: candidate.finishReason ? 
        this.normalizeGoogleFinishReason(candidate.finishReason) : undefined
    };
  }

  /**
   * Normalize generic stream chunk (fallback)
   */
  private static normalizeGenericStreamChunk(chunk: any): StreamChunk {
    return {
      id: chunk.id || `chunk_${Date.now()}`,
      index: chunk.index || 0,
      delta: {
        content: chunk.content || chunk.text || chunk.delta?.content
      }
    };
  }

  /**
   * Normalize finish reason from OpenAI format
   */
  private static normalizeFinishReason(reason: string | null | undefined): FinishReason {
    if (!reason) return 'stop';
    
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
        return 'stop';
    }
  }

  /**
   * Normalize finish reason from Anthropic format
   */
  private static normalizeAnthropicFinishReason(reason: string | null): FinishReason {
    if (!reason) return 'stop';
    
    switch (reason) {
      case 'end_turn':
      case 'stop_sequence':
        return 'stop';
      case 'max_tokens':
        return 'length';
      case 'tool_use':
        return 'tool_calls';
      default:
        return 'stop';
    }
  }

  /**
   * Normalize finish reason from Google format
   */
  private static normalizeGoogleFinishReason(reason?: string): FinishReason {
    if (!reason) return 'stop';
    
    switch (reason) {
      case 'STOP':
        return 'stop';
      case 'MAX_TOKENS':
        return 'length';
      case 'SAFETY':
      case 'RECITATION':
        return 'content_filter';
      default:
        return 'stop';
    }
  }

  /**
   * Normalize OpenAI error
   */
  private static normalizeOpenAIError(error: any, provider: ProviderType): LLMError {
    const code = error.code || error.type;
    const message = error.message || 'Unknown error';

    switch (code) {
      case 'invalid_api_key':
      case 'authentication_error':
        return new AuthenticationError(message, provider);
      
      case 'rate_limit_exceeded':
        const retryAfter = error.retry_after ? parseInt(error.retry_after) : undefined;
        return new RateLimitError(message, retryAfter, provider);
      
      case 'model_not_found':
        return new ModelNotFoundError(error.model || 'unknown', provider);
      
      case 'invalid_request_error':
        return new InvalidRequestError(message, provider, error);
      
      default:
        return new LLMError(message, code, provider, error);
    }
  }

  /**
   * Normalize Anthropic error
   */
  private static normalizeAnthropicError(error: any, provider: ProviderType): LLMError {
    const type = error.error?.type || error.type;
    const message = error.error?.message || error.message || 'Unknown error';

    switch (type) {
      case 'authentication_error':
        return new AuthenticationError(message, provider);
      
      case 'rate_limit_error':
        return new RateLimitError(message, undefined, provider);
      
      case 'not_found_error':
        return new ModelNotFoundError('unknown', provider);
      
      case 'invalid_request_error':
        return new InvalidRequestError(message, provider, error);
      
      default:
        return new LLMError(message, type, provider, error);
    }
  }

  /**
   * Normalize Google error
   */
  private static normalizeGoogleError(error: any, provider: ProviderType): LLMError {
    const code = error.code;
    const message = error.message || 'Unknown error';

    switch (code) {
      case 401:
      case 403:
        return new AuthenticationError(message, provider);
      
      case 429:
        return new RateLimitError(message, undefined, provider);
      
      case 404:
        return new ModelNotFoundError('unknown', provider);
      
      case 400:
        return new InvalidRequestError(message, provider, error);
      
      default:
        return new LLMError(message, `HTTP_${code}`, provider, error);
    }
  }
}