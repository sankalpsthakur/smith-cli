import OpenAI from 'openai';
import { OpenAIProviderOptions, createOpenAIClient } from './openai.js';
import { StreamManager, StreamConfig } from '../streaming/stream-manager.js';
import { TokenAccumulator, AccumulatedContent } from '../streaming/token-accumulator.js';

export interface StreamingParams {
  model: string;
  messages: OpenAI.Chat.ChatCompletionMessageParam[];
  temperature?: number;
  maxTokens?: number;
  tools?: OpenAI.Chat.ChatCompletionTool[];
  signal?: AbortSignal;
  onToken?: (token: string) => void;
  onFunctionProgress?: (progress: any) => void;
  onBackpressure?: (info: any) => void;
}

export interface StreamingResponse {
  content: AccumulatedContent;
  metrics: any;
}

export class OpenAIStreamingClient {
  private client: OpenAI;
  private streamManager: StreamManager;
  private activeAccumulators: Map<string, TokenAccumulator> = new Map();

  constructor(options: OpenAIProviderOptions) {
    this.client = createOpenAIClient(options);
    this.streamManager = new StreamManager(this.client);
    
    // Set up event forwarding
    this.setupEventHandlers();
  }

  private setupEventHandlers(): void {
    this.streamManager.on('stream:complete', (sessionId, metrics) => {
      console.log(`Stream ${sessionId} completed:`, metrics);
    });

    this.streamManager.on('stream:error', (sessionId, error) => {
      console.error(`Stream ${sessionId} error:`, error);
    });

    this.streamManager.on('stream:backpressure', (info) => {
      console.warn('Backpressure detected:', info);
    });
  }

  async streamCompletion(params: StreamingParams): Promise<AsyncIterableIterator<string>> {
    const streamConfig: StreamConfig = {
      bufferSize: 500,
      timeout: params.signal ? undefined : 120000, // 2 minutes default timeout
      abortSignal: params.signal,
      retryAttempts: 3,
    };

    const chatParams: OpenAI.Chat.ChatCompletionCreateParams = {
      model: params.model,
      messages: params.messages,
      temperature: params.temperature ?? 0.2,
      max_tokens: params.maxTokens,
      tools: params.tools,
    };

    const session = await this.streamManager.createStream(chatParams, streamConfig);
    const accumulator = new TokenAccumulator();
    
    // Store accumulator for potential later access
    this.activeAccumulators.set(session.sessionId, accumulator);

    // Set up accumulator event handlers
    if (params.onToken) {
      accumulator.on('token', params.onToken);
    }
    if (params.onFunctionProgress) {
      accumulator.on('function-progress', params.onFunctionProgress);
    }

    // Return async iterator
    return this.createAsyncIterator(session, accumulator);
  }

  private async *createAsyncIterator(
    session: any,
    accumulator: TokenAccumulator
  ): AsyncIterableIterator<string> {
    try {
      for await (const chunk of session.outputStream) {
        // Accumulate the chunk
        accumulator.accumulate(chunk);
        
        // Yield text content if available
        const delta = chunk.choices?.[0]?.delta?.content;
        if (delta) {
          yield delta;
        }
      }
    } finally {
      // Cleanup
      this.activeAccumulators.delete(session.sessionId);
    }
  }

  async streamWithAccumulation(params: StreamingParams): Promise<StreamingResponse> {
    const tokens: string[] = [];
    const accumulator = new TokenAccumulator();
    
    // Collect tokens while streaming
    const iterator = await this.streamCompletion({
      ...params,
      onToken: (token) => {
        tokens.push(token);
        params.onToken?.(token);
      },
    });

    // Process stream
    for await (const token of iterator) {
      // Token already collected via onToken callback
    }

    // Get final accumulated content
    const sessionId = Array.from(this.activeAccumulators.entries())
      .find(([_, acc]) => acc === accumulator)?.[0];
    
    const metrics = sessionId ? this.streamManager.getStreamMetrics(sessionId) : null;

    return {
      content: accumulator.getAccumulated(),
      metrics: metrics || { tokensReceived: tokens.length },
    };
  }

  async *streamWithFunctions(
    params: StreamingParams
  ): AsyncIterableIterator<string | { functionCall: any }> {
    const streamConfig: StreamConfig = {
      bufferSize: 500,
      timeout: 120000,
      abortSignal: params.signal,
    };

    const chatParams: OpenAI.Chat.ChatCompletionCreateParams = {
      model: params.model,
      messages: params.messages,
      temperature: params.temperature ?? 0.2,
      max_tokens: params.maxTokens,
      tools: params.tools,
    };

    const session = await this.streamManager.createStream(chatParams, streamConfig);
    const accumulator = new TokenAccumulator();

    // Track function calls
    const functionCalls: any[] = [];
    accumulator.on('function-complete', (call) => {
      functionCalls.push(call);
    });

    try {
      for await (const chunk of session.outputStream) {
        accumulator.accumulate(chunk);
        
        // Yield text content
        const delta = chunk.choices?.[0]?.delta?.content;
        if (delta) {
          yield delta;
        }

        // Check for completed function calls
        if (chunk.choices?.[0]?.finish_reason === 'tool_calls') {
          for (const call of functionCalls) {
            yield { functionCall: call };
          }
        }
      }
    } finally {
      this.activeAccumulators.delete(session.sessionId);
    }
  }

  // Backwards compatibility method
  async chatComplete(params: {
    model: string;
    messages: OpenAI.Chat.ChatCompletionMessageParam[];
    temperature?: number;
    dryRun?: boolean;
    dryRunFixture?: string;
  }): Promise<string> {
    if (params.dryRun) {
      if (params.dryRunFixture) return params.dryRunFixture;
      const lastUser = [...params.messages].reverse().find(m => m.role === 'user')?.content ?? '';
      return `MOCK_REPLY: ${typeof lastUser === 'string' ? lastUser.slice(0, 200) : 'complex content'}`;
    }

    // Use streaming but collect all tokens
    const response = await this.streamWithAccumulation({
      model: params.model,
      messages: params.messages,
      temperature: params.temperature,
    });

    return response.content.text;
  }

  async abort(sessionId: string): Promise<void> {
    await this.streamManager.abort(sessionId);
  }

  async abortAll(): Promise<void> {
    await this.streamManager.abortAll();
  }

  getActiveStreams(): string[] {
    return this.streamManager.getActiveStreams();
  }

  // Utility method for handling rate limits with backoff
  async withRetry<T>(
    operation: () => Promise<T>,
    maxAttempts: number = 3
  ): Promise<T> {
    let lastError: Error | undefined;
    
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await operation();
      } catch (error: any) {
        lastError = error;
        
        // Check if it's a rate limit error
        if (error.status === 429 || error.message?.includes('rate limit')) {
          const delay = Math.min(1000 * Math.pow(2, attempt), 30000);
          const jitter = Math.random() * 1000;
          
          console.log(`Rate limited, retrying in ${delay + jitter}ms (attempt ${attempt}/${maxAttempts})`);
          await new Promise(resolve => setTimeout(resolve, delay + jitter));
        } else {
          throw error;
        }
      }
    }
    
    throw lastError || new Error('Max retry attempts reached');
  }
}