import { Tiktoken, encoding_for_model } from 'tiktoken';
import { EventEmitter } from 'events';
import crypto from 'crypto';

export interface CompressionConfig {
  model?: string;
  maxTokens?: number;
  compressionThreshold?: number;
  preserveSystemPrompt?: boolean;
  preserveRecentMessages?: number;
  enableSummarization?: boolean;
  cacheDuration?: number;
}

export interface CompressionResult {
  original: Message[];
  compressed: Message[];
  tokensBefore: number;
  tokensAfter: number;
  compressionRatio: number;
  summary?: string;
  metadata: {
    droppedMessages: number;
    summarizedMessages: number;
    preservedMessages: number;
    compressionStrategy: string;
  };
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'function';
  content: string;
  name?: string;
  function_call?: any;
  timestamp?: number;
  tokens?: number;
  importance?: number;
}

export interface CompressionStrategy {
  name: string;
  compress(messages: Message[], config: CompressionConfig): Promise<Message[]>;
  estimateTokens(messages: Message[]): number;
}

export class ContextCompressor extends EventEmitter {
  private encoder: Tiktoken;
  private config: CompressionConfig;
  private cache: Map<string, CompressionResult> = new Map();
  private strategies: Map<string, CompressionStrategy> = new Map();

  constructor(config: CompressionConfig = {}) {
    super();
    this.config = {
      model: 'gpt-4',
      maxTokens: 8192,
      compressionThreshold: 0.7,
      preserveSystemPrompt: true,
      preserveRecentMessages: 5,
      enableSummarization: true,
      cacheDuration: 300000, // 5 minutes
      ...config
    };

    // Initialize tiktoken encoder
    this.encoder = encoding_for_model(this.config.model as any);

    // Register compression strategies
    this.registerDefaultStrategies();
  }

  private registerDefaultStrategies(): void {
    // Sliding window strategy
    this.strategies.set('sliding-window', {
      name: 'sliding-window',
      compress: this.slidingWindowCompress.bind(this),
      estimateTokens: this.countTokens.bind(this)
    });

    // Importance-based strategy
    this.strategies.set('importance', {
      name: 'importance',
      compress: this.importanceBasedCompress.bind(this),
      estimateTokens: this.countTokens.bind(this)
    });

    // Summarization strategy
    this.strategies.set('summarization', {
      name: 'summarization',
      compress: this.summarizationCompress.bind(this),
      estimateTokens: this.countTokens.bind(this)
    });

    // Hybrid strategy
    this.strategies.set('hybrid', {
      name: 'hybrid',
      compress: this.hybridCompress.bind(this),
      estimateTokens: this.countTokens.bind(this)
    });
  }

  // Main compression method
  async compress(messages: Message[]): Promise<CompressionResult> {
    const cacheKey = this.generateCacheKey(messages);
    const cached = this.getFromCache(cacheKey);
    
    if (cached) {
      this.emit('compression:cache-hit', { key: cacheKey });
      return cached;
    }

    const tokensBefore = this.countTokens(messages);
    const threshold = this.config.maxTokens! * this.config.compressionThreshold!;

    // Check if compression is needed
    if (tokensBefore <= threshold) {
      const result: CompressionResult = {
        original: messages,
        compressed: messages,
        tokensBefore,
        tokensAfter: tokensBefore,
        compressionRatio: 1.0,
        metadata: {
          droppedMessages: 0,
          summarizedMessages: 0,
          preservedMessages: messages.length,
          compressionStrategy: 'none'
        }
      };
      return result;
    }

    // Determine best strategy
    const strategy = await this.selectStrategy(messages);
    const compressed = await strategy.compress(messages, this.config);
    const tokensAfter = this.countTokens(compressed);

    const result: CompressionResult = {
      original: messages,
      compressed,
      tokensBefore,
      tokensAfter,
      compressionRatio: tokensAfter / tokensBefore,
      metadata: {
        droppedMessages: messages.length - compressed.length,
        summarizedMessages: 0,
        preservedMessages: compressed.length,
        compressionStrategy: strategy.name
      }
    };

    // Cache the result
    this.addToCache(cacheKey, result);

    this.emit('compression:complete', result);
    return result;
  }

  // Sliding window compression
  private async slidingWindowCompress(
    messages: Message[],
    config: CompressionConfig
  ): Promise<Message[]> {
    const result: Message[] = [];
    const maxTokens = config.maxTokens!;
    const preserveRecent = config.preserveRecentMessages!;
    
    // Always preserve system prompt
    const systemMessages = messages.filter(m => m.role === 'system');
    result.push(...systemMessages);

    // Get recent messages to preserve
    const nonSystemMessages = messages.filter(m => m.role !== 'system');
    const recentMessages = nonSystemMessages.slice(-preserveRecent);
    
    // Calculate token budget
    let tokenBudget = maxTokens;
    tokenBudget -= this.countTokens(systemMessages);
    tokenBudget -= this.countTokens(recentMessages);

    // Add older messages that fit in budget
    const olderMessages = nonSystemMessages.slice(0, -preserveRecent);
    const windowStart = this.findWindowStart(olderMessages, tokenBudget);
    
    if (windowStart > 0) {
      // Add summary of dropped messages
      const droppedMessages = olderMessages.slice(0, windowStart);
      const summary = await this.createSummary(droppedMessages);
      if (summary) {
        result.push({
          role: 'assistant',
          content: `[Context Summary: ${summary}]`,
          timestamp: Date.now()
        });
      }
    }

    // Add messages within window
    result.push(...olderMessages.slice(windowStart));
    result.push(...recentMessages);

    return result;
  }

  // Importance-based compression
  private async importanceBasedCompress(
    messages: Message[],
    config: CompressionConfig
  ): Promise<Message[]> {
    // Calculate importance scores
    const scoredMessages = messages.map(msg => ({
      ...msg,
      importance: this.calculateImportance(msg, messages)
    }));

    // Sort by importance
    scoredMessages.sort((a, b) => (b.importance || 0) - (a.importance || 0));

    // Select messages within token budget
    const result: Message[] = [];
    let totalTokens = 0;
    const maxTokens = config.maxTokens!;

    for (const msg of scoredMessages) {
      const msgTokens = this.countTokens([msg]);
      if (totalTokens + msgTokens <= maxTokens) {
        result.push(msg);
        totalTokens += msgTokens;
      }
    }

    // Restore chronological order
    result.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

    return result;
  }

  // Summarization-based compression
  private async summarizationCompress(
    messages: Message[],
    config: CompressionConfig
  ): Promise<Message[]> {
    if (!config.enableSummarization) {
      return this.slidingWindowCompress(messages, config);
    }

    const result: Message[] = [];
    const maxTokens = config.maxTokens!;
    const preserveRecent = config.preserveRecentMessages!;

    // Preserve system messages
    const systemMessages = messages.filter(m => m.role === 'system');
    result.push(...systemMessages);

    // Preserve recent messages
    const nonSystemMessages = messages.filter(m => m.role !== 'system');
    const recentMessages = nonSystemMessages.slice(-preserveRecent);
    
    // Summarize older messages
    const olderMessages = nonSystemMessages.slice(0, -preserveRecent);
    if (olderMessages.length > 0) {
      const chunks = this.chunkMessages(olderMessages, 10);
      
      for (const chunk of chunks) {
        const summary = await this.createSummary(chunk);
        if (summary) {
          result.push({
            role: 'assistant',
            content: `[Summary of ${chunk.length} messages: ${summary}]`,
            timestamp: chunk[0].timestamp
          });
        }
      }
    }

    result.push(...recentMessages);

    // Ensure we're within token limit
    if (this.countTokens(result) > maxTokens) {
      return this.slidingWindowCompress(result, config);
    }

    return result;
  }

  // Hybrid compression strategy
  private async hybridCompress(
    messages: Message[],
    config: CompressionConfig
  ): Promise<Message[]> {
    const tokenCount = this.countTokens(messages);
    const maxTokens = config.maxTokens!;
    const compressionRatio = tokenCount / maxTokens;

    // Choose strategy based on compression ratio
    if (compressionRatio < 1.5) {
      // Minor compression needed - use sliding window
      return this.slidingWindowCompress(messages, config);
    } else if (compressionRatio < 2.5) {
      // Moderate compression - use importance-based
      return this.importanceBasedCompress(messages, config);
    } else {
      // Heavy compression needed - use summarization
      return this.summarizationCompress(messages, config);
    }
  }

  // Helper methods
  private countTokens(messages: Message[]): number {
    let total = 0;
    for (const msg of messages) {
      if (msg.tokens) {
        total += msg.tokens;
      } else {
        const tokens = this.encoder.encode(msg.content).length;
        msg.tokens = tokens;
        total += tokens;
      }
    }
    return total;
  }

  private calculateImportance(message: Message, allMessages: Message[]): number {
    let score = 0;

    // System messages are most important
    if (message.role === 'system') {
      score += 100;
    }

    // Recent messages are more important
    const index = allMessages.indexOf(message);
    const recencyScore = (index / allMessages.length) * 50;
    score += recencyScore;

    // Messages with function calls are important
    if (message.function_call) {
      score += 30;
    }

    // User messages are important
    if (message.role === 'user') {
      score += 20;
    }

    // Long messages might contain more context
    const lengthScore = Math.min(message.content.length / 100, 20);
    score += lengthScore;

    // Messages with keywords are important
    const keywords = ['error', 'important', 'critical', 'todo', 'fix', 'bug'];
    const hasKeyword = keywords.some(kw => 
      message.content.toLowerCase().includes(kw)
    );
    if (hasKeyword) {
      score += 25;
    }

    return score;
  }

  private findWindowStart(messages: Message[], tokenBudget: number): number {
    let currentTokens = 0;
    
    for (let i = messages.length - 1; i >= 0; i--) {
      const msgTokens = this.countTokens([messages[i]]);
      if (currentTokens + msgTokens > tokenBudget) {
        return i + 1;
      }
      currentTokens += msgTokens;
    }
    
    return 0;
  }

  private chunkMessages(messages: Message[], chunkSize: number): Message[][] {
    const chunks: Message[][] = [];
    for (let i = 0; i < messages.length; i += chunkSize) {
      chunks.push(messages.slice(i, i + chunkSize));
    }
    return chunks;
  }

  private async createSummary(messages: Message[]): Promise<string | null> {
    if (messages.length === 0) return null;

    // Simple summary for now - can be enhanced with LLM
    const userMessages = messages.filter(m => m.role === 'user').length;
    const assistantMessages = messages.filter(m => m.role === 'assistant').length;
    const functionCalls = messages.filter(m => m.function_call).length;

    return `${userMessages} user messages, ${assistantMessages} assistant responses, ${functionCalls} function calls`;
  }

  private async selectStrategy(messages: Message[]): Promise<CompressionStrategy> {
    // Analyze messages to select best strategy
    const tokenCount = this.countTokens(messages);
    const maxTokens = this.config.maxTokens!;
    const compressionRatio = tokenCount / maxTokens;

    // Default to hybrid strategy
    return this.strategies.get('hybrid')!;
  }

  // Cache management
  private generateCacheKey(messages: Message[]): string {
    const content = messages.map(m => `${m.role}:${m.content}`).join('|');
    return crypto.createHash('md5').update(content).digest('hex');
  }

  private getFromCache(key: string): CompressionResult | null {
    const cached = this.cache.get(key);
    if (!cached) return null;

    const age = Date.now() - (cached.metadata as any).cachedAt;
    if (age > this.config.cacheDuration!) {
      this.cache.delete(key);
      return null;
    }

    return cached;
  }

  private addToCache(key: string, result: CompressionResult): void {
    (result.metadata as any).cachedAt = Date.now();
    this.cache.set(key, result);

    // Limit cache size
    if (this.cache.size > 100) {
      const oldestKey = this.cache.keys().next().value;
      this.cache.delete(oldestKey);
    }
  }

  // Public API
  registerStrategy(name: string, strategy: CompressionStrategy): void {
    this.strategies.set(name, strategy);
  }

  getStrategies(): string[] {
    return Array.from(this.strategies.keys());
  }

  clearCache(): void {
    this.cache.clear();
  }

  // Cleanup
  destroy(): void {
    this.encoder.free();
    this.cache.clear();
    this.removeAllListeners();
  }
}