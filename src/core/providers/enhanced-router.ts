import { EventEmitter } from 'events';
import OpenAI from 'openai';
import { CircuitBreaker } from '../resilience/circuit-breaker.js';
import { RetryManager } from '../resilience/retry-manager.js';
import { ToolManager } from '../tools/tool-manager.js';
import { ToolExecutor } from '../tools/tool-executor.js';
import { MCPClient } from '../mcp/mcp-client.js';

export interface ProviderConfig {
  name: string;
  type: 'openai' | 'anthropic' | 'gemini' | 'grok' | 'azure' | 'custom';
  apiKey?: string;
  endpoint?: string;
  models: string[];
  priority: number;
  rateLimit?: {
    requestsPerMinute: number;
    tokensPerMinute: number;
  };
  features?: {
    streaming?: boolean;
    functions?: boolean;
    vision?: boolean;
    embeddings?: boolean;
  };
  fallbackFor?: string[];
  healthCheck?: {
    enabled: boolean;
    interval: number;
    timeout: number;
  };
}

export interface RoutingStrategy {
  type: 'priority' | 'round-robin' | 'least-latency' | 'cost-optimized' | 'capability-based';
  fallbackEnabled: boolean;
  retryEnabled: boolean;
  circuitBreakerEnabled: boolean;
}

export interface RequestContext {
  messages: any[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  functions?: any[];
  requiresCapability?: string[];
}

export interface ProviderMetrics {
  requests: number;
  errors: number;
  totalLatency: number;
  averageLatency: number;
  tokensUsed: number;
  cost: number;
  lastError?: string;
  lastSuccess?: number;
  availability: number;
}

// OpenAI-compatible endpoints for all providers
const PROVIDER_CONFIGS = {
  openai: {
    baseURL: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    headers: {}
  },
  anthropic: {
    baseURL: 'https://api.anthropic.com/v1/',
    defaultModel: 'claude-3-5-sonnet-20241022',
    headers: { 
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'tools-2024-05-16'
    }
  },
  gemini: {
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    defaultModel: 'gemini-2.0-flash',
    headers: {}
  },
  grok: {
    baseURL: 'https://api.x.ai/v1',
    defaultModel: 'grok-2',
    headers: {}
  }
};

export class EnhancedProviderRouter extends EventEmitter {
  private providers: Map<string, ProviderConfig> = new Map();
  private clients: Map<string, any> = new Map();
  private circuitBreakers: Map<string, CircuitBreaker> = new Map();
  private retryManagers: Map<string, RetryManager> = new Map();
  private metrics: Map<string, ProviderMetrics> = new Map();
  private rateLimiters: Map<string, RateLimiter> = new Map();
  private strategy: RoutingStrategy;
  private currentRoundRobinIndex: number = 0;
  private healthCheckIntervals: Map<string, NodeJS.Timeout> = new Map();
  private toolManager?: ToolManager;
  private toolExecutor?: ToolExecutor;

  constructor(strategy: RoutingStrategy = {
    type: 'priority',
    fallbackEnabled: true,
    retryEnabled: true,
    circuitBreakerEnabled: true
  }) {
    super();
    this.strategy = strategy;
  }

  // Register a provider
  async registerProvider(config: ProviderConfig): Promise<void> {
    this.providers.set(config.name, config);
    
    // Initialize client
    const client = await this.createClient(config);
    this.clients.set(config.name, client);

    // Initialize circuit breaker
    if (this.strategy.circuitBreakerEnabled) {
      const circuitBreaker = new CircuitBreaker({
        failureThreshold: 5,
        resetTimeout: 30000,
        timeout: config.healthCheck?.timeout || 10000
      });
      this.circuitBreakers.set(config.name, circuitBreaker);
    }

    // Initialize retry manager
    if (this.strategy.retryEnabled) {
      const retryManager = new RetryManager({
        maxAttempts: 3,
        initialDelay: 1000,
        maxDelay: 10000,
        useCircuitBreaker: this.strategy.circuitBreakerEnabled
      });
      this.retryManagers.set(config.name, retryManager);
    }

    // Initialize rate limiter
    if (config.rateLimit) {
      const rateLimiter = new RateLimiter(config.rateLimit);
      this.rateLimiters.set(config.name, rateLimiter);
    }

    // Initialize metrics
    this.metrics.set(config.name, {
      requests: 0,
      errors: 0,
      totalLatency: 0,
      averageLatency: 0,
      tokensUsed: 0,
      cost: 0,
      availability: 1.0
    });

    // Start health checks
    if (config.healthCheck?.enabled) {
      this.startHealthCheck(config.name);
    }

    this.emit('provider:registered', { name: config.name });
  }

  // Set MCP client for tool support
  setMCPClient(mcpClient: MCPClient): void {
    this.toolManager = new ToolManager(mcpClient);
    this.toolExecutor = new ToolExecutor(mcpClient);
    this.emit('tools:connected', { toolCount: mcpClient.getAllTools().length });
  }

  private async createClient(config: ProviderConfig): Promise<any> {
    const providerConfig = PROVIDER_CONFIGS[config.type as keyof typeof PROVIDER_CONFIGS];
    
    if (!providerConfig && config.type !== 'azure' && config.type !== 'custom') {
      throw new Error(`Unsupported provider type: ${config.type}`);
    }

    switch (config.type) {
      case 'openai':
      case 'anthropic':
      case 'gemini':
      case 'grok':
        // All use OpenAI SDK with different endpoints
        return new OpenAI({
          apiKey: config.apiKey || process.env[`${config.type.toUpperCase()}_API_KEY`],
          baseURL: config.endpoint || providerConfig!.baseURL,
          defaultHeaders: providerConfig!.headers
        });

      case 'azure':
        return new OpenAI({
          apiKey: config.apiKey || process.env.AZURE_OPENAI_API_KEY,
          baseURL: config.endpoint,
          defaultHeaders: {
            'api-key': config.apiKey || process.env.AZURE_OPENAI_API_KEY
          }
        });

      case 'custom':
        return {
          endpoint: config.endpoint,
          apiKey: config.apiKey
        };

      default:
        throw new Error(`Unsupported provider type: ${config.type}`);
    }
  }

  // Route request to appropriate provider
  async route(context: RequestContext): Promise<any> {
    const provider = await this.selectProvider(context);
    
    if (!provider) {
      const availableProviders = await this.getAvailableProviders(context);
      const registeredProviders = Array.from(this.providers.keys());
      throw new Error(`No provider configured. Set API keys in environment variables.`);
    }

    return this.executeWithProvider(provider, context);
  }

  private async selectProvider(context: RequestContext): Promise<string | null> {
    const availableProviders = await this.getAvailableProviders(context);
    
    if (availableProviders.length === 0) {
      return null;
    }
    
    let selected: string | null = null;
    
    switch (this.strategy.type) {
      case 'priority':
        selected = this.selectByPriority(availableProviders);
        break;
      
      case 'round-robin':
        selected = this.selectRoundRobin(availableProviders);
        break;
      
      case 'least-latency':
        selected = this.selectByLatency(availableProviders);
        break;
      
      case 'cost-optimized':
        selected = this.selectByCost(availableProviders, context);
        break;
      
      case 'capability-based':
        selected = this.selectByCapability(availableProviders, context);
        break;
      
      default:
        selected = availableProviders[0];
        break;
    }
    
    return selected;
  }

  private async getAvailableProviders(context: RequestContext): Promise<string[]> {
    const available: string[] = [];

    for (const [name, config] of this.providers) {
      // Check if provider is healthy
      const circuitBreaker = this.circuitBreakers.get(name);
      if (circuitBreaker && circuitBreaker.isOpen()) {
        continue;
      }

      // Check rate limits
      const rateLimiter = this.rateLimiters.get(name);
      if (rateLimiter && !rateLimiter.canMakeRequest()) {
        continue;
      }

      // Check capabilities
      if (context.requiresCapability) {
        const hasAllCapabilities = context.requiresCapability.every(cap => 
          config.features?.[cap as keyof typeof config.features]
        );
        if (!hasAllCapabilities) {
          continue;
        }
      }

      // Check model availability
      if (context.model && !config.models.includes(context.model)) {
        continue;
      }

      available.push(name);
    }

    return available;
  }

  private selectByPriority(providers: string[]): string {
    return providers.sort((a, b) => {
      const configA = this.providers.get(a)!;
      const configB = this.providers.get(b)!;
      return configA.priority - configB.priority;
    })[0];
  }

  private selectRoundRobin(providers: string[]): string {
    const index = this.currentRoundRobinIndex % providers.length;
    this.currentRoundRobinIndex++;
    return providers[index];
  }

  private selectByLatency(providers: string[]): string {
    return providers.sort((a, b) => {
      const metricsA = this.metrics.get(a)!;
      const metricsB = this.metrics.get(b)!;
      return metricsA.averageLatency - metricsB.averageLatency;
    })[0];
  }

  private selectByCost(providers: string[], context: RequestContext): string {
    // Estimate cost based on token usage
    const estimatedTokens = this.estimateTokens(context);
    
    return providers.sort((a, b) => {
      const costA = this.estimateCost(a, estimatedTokens);
      const costB = this.estimateCost(b, estimatedTokens);
      return costA - costB;
    })[0];
  }

  private selectByCapability(providers: string[], context: RequestContext): string {
    // Score providers based on capability match
    const scores = providers.map(name => {
      const config = this.providers.get(name)!;
      let score = 0;
      
      if (context.stream && config.features?.streaming) score += 10;
      if (context.functions && config.features?.functions) score += 10;
      
      // Add availability score
      const metrics = this.metrics.get(name)!;
      score += metrics.availability * 5;
      
      return { name, score };
    });

    scores.sort((a, b) => b.score - a.score);
    return scores[0].name;
  }

  private async executeWithProvider(
    providerName: string,
    context: RequestContext
  ): Promise<any> {
    const startTime = Date.now();
    const config = this.providers.get(providerName)!;
    const client = this.clients.get(providerName)!;
    const metrics = this.metrics.get(providerName)!;

    try {
      // Update metrics
      metrics.requests++;

      // Check rate limit
      const rateLimiter = this.rateLimiters.get(providerName);
      if (rateLimiter) {
        await rateLimiter.waitForSlot();
      }

      // Execute with retry and circuit breaker
      let result: any;
      
      if (this.strategy.retryEnabled) {
        const retryManager = this.retryManagers.get(providerName)!;
        const retryResult = await retryManager.execute(async () => {
          return this.callProvider(client, config, context);
        });
        result = retryResult.result;
      } else {
        result = await this.callProvider(client, config, context);
      }

      // Update success metrics
      const latency = Date.now() - startTime;
      metrics.totalLatency += latency;
      metrics.averageLatency = metrics.totalLatency / metrics.requests;
      metrics.lastSuccess = Date.now();
      metrics.availability = (metrics.requests - metrics.errors) / metrics.requests;

      // Update token usage
      if (result.usage) {
        metrics.tokensUsed += result.usage.total_tokens || 0;
        metrics.cost += this.estimateCost(providerName, result.usage.total_tokens || 0);
      }

      this.emit('request:success', {
        provider: providerName,
        latency,
        tokens: result.usage?.total_tokens
      });

      return result;

    } catch (error: any) {
      // Update error metrics
      metrics.errors++;
      metrics.lastError = error.message;
      metrics.availability = (metrics.requests - metrics.errors) / metrics.requests;

      this.emit('request:error', {
        provider: providerName,
        error: error.message
      });

      // Try fallback if enabled
      if (this.strategy.fallbackEnabled) {
        return this.executeWithFallback(providerName, context, error);
      }

      throw error;
    }
  }

  private async callProvider(
    client: any,
    config: ProviderConfig,
    context: RequestContext
  ): Promise<any> {
    // Get tools if available
    const tools = this.toolManager?.getOpenAITools() || [];
    
    // Determine if we should use streaming
    const lastMessage = context.messages[context.messages.length - 1];
    const promptText = lastMessage?.content || '';
    const shouldStream = context.stream && 
      (!this.toolManager || !this.toolManager.needsTools(promptText));
    
    // Get default model for provider
    const providerConfig = PROVIDER_CONFIGS[config.type as keyof typeof PROVIDER_CONFIGS];
    const defaultModel = providerConfig?.defaultModel || config.models[0];
    
    const request: any = {
      model: context.model || defaultModel,
      messages: context.messages,
      temperature: context.temperature
    };
    
    // Add tools if available and not streaming
    if (tools.length > 0 && !shouldStream) {
      request.tools = tools;
      request.tool_choice = 'auto';
    }
    
    switch (config.type) {
      case 'openai':
      case 'anthropic':
      case 'gemini':
      case 'grok':
      case 'azure':
        // All use OpenAI SDK format
        if (shouldStream) {
          return client.chat.completions.create({
            ...request,
            stream: true
          });
        } else {
          const response = await client.chat.completions.create(request);
          
          // Check for tool calls
          if (this.toolExecutor) {
            const toolCalls = this.toolExecutor.parseToolCalls(response, config.type);
            
            if (toolCalls.length > 0) {
              // Execute tools
              const toolResults = await this.toolExecutor.executeTools(toolCalls);
              
              // Continue conversation with tool results
              const updatedMessages = [
                ...context.messages,
                response.choices[0].message,
                ...toolResults
              ];
              
              // Get final response after tool execution
              const finalResponse = await client.chat.completions.create({
                model: request.model,
                messages: updatedMessages,
                stream: context.stream // Can stream final response
              });
              
              // Attach tool execution info
              (finalResponse as any)._toolsExecuted = this.toolExecutor.getToolNames(toolCalls);
              return finalResponse;
            }
          }
          
          return response;
        }

      case 'custom':
        // Custom provider implementation
        return this.callCustomProvider(client, context);

      default:
        throw new Error(`Unsupported provider type: ${config.type}`);
    }
  }

  private async callCustomProvider(client: any, context: RequestContext): Promise<any> {
    const response = await fetch(client.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${client.apiKey}`
      },
      body: JSON.stringify(context)
    });

    if (!response.ok) {
      throw new Error(`Custom provider error: ${response.statusText}`);
    }

    return response.json();
  }

  private async executeWithFallback(
    failedProvider: string,
    context: RequestContext,
    error: Error
  ): Promise<any> {
    const config = this.providers.get(failedProvider)!;
    
    if (!config.fallbackFor || config.fallbackFor.length === 0) {
      throw error;
    }

    for (const fallbackName of config.fallbackFor) {
      try {
        this.emit('fallback:attempt', {
          from: failedProvider,
          to: fallbackName,
          reason: error.message
        });

        return await this.executeWithProvider(fallbackName, context);
      } catch (fallbackError) {
        continue;
      }
    }

    throw new Error(`All fallback providers failed. Original error: ${error.message}`);
  }

  // Health check implementation
  private startHealthCheck(providerName: string): void {
    const config = this.providers.get(providerName)!;
    const interval = config.healthCheck?.interval || 60000;

    const timer = setInterval(async () => {
      try {
        await this.performHealthCheck(providerName);
      } catch (error) {
        this.emit('health:check-failed', {
          provider: providerName,
          error
        });
      }
    }, interval);

    this.healthCheckIntervals.set(providerName, timer);
  }

  private async performHealthCheck(providerName: string): Promise<void> {
    const client = this.clients.get(providerName)!;
    const config = this.providers.get(providerName)!;
    
    try {
      // Simple health check request
      await this.callProvider(client, config, {
        messages: [{ role: 'user', content: 'test' }],
        maxTokens: 1
      });

      this.emit('health:check-success', { provider: providerName });
    } catch (error) {
      throw error;
    }
  }

  // Utility methods
  private estimateTokens(context: RequestContext): number {
    // Simple estimation based on message length
    let tokens = 0;
    for (const message of context.messages) {
      tokens += Math.ceil(message.content.length / 4);
    }
    return tokens;
  }

  private estimateCost(providerName: string, tokens: number): number {
    // Cost per 1K tokens (example rates)
    const costs: Record<string, number> = {
      'openai-gpt4': 0.03,
      'openai-gpt35': 0.002,
      'anthropic-claude': 0.025,
      'gemini-pro': 0.001
    };

    const config = this.providers.get(providerName)!;
    const rate = costs[`${config.type}-${config.models[0]}`] || 0.01;
    
    return (tokens / 1000) * rate;
  }

  // Public API
  getMetrics(providerName?: string): Map<string, ProviderMetrics> | ProviderMetrics | undefined {
    if (providerName) {
      return this.metrics.get(providerName);
    }
    return new Map(this.metrics);
  }

  getProviders(): string[] {
    return Array.from(this.providers.keys());
  }

  getAvailability(providerName: string): number {
    const metrics = this.metrics.get(providerName);
    return metrics?.availability || 0;
  }

  resetMetrics(providerName?: string): void {
    if (providerName) {
      this.metrics.set(providerName, {
        requests: 0,
        errors: 0,
        totalLatency: 0,
        averageLatency: 0,
        tokensUsed: 0,
        cost: 0,
        availability: 1.0
      });
    } else {
      for (const name of this.providers.keys()) {
        this.resetMetrics(name);
      }
    }
  }

  // Cleanup
  destroy(): void {
    for (const timer of this.healthCheckIntervals.values()) {
      clearInterval(timer);
    }
    this.healthCheckIntervals.clear();
    
    for (const circuitBreaker of this.circuitBreakers.values()) {
      circuitBreaker.destroy();
    }
    
    for (const retryManager of this.retryManagers.values()) {
      retryManager.destroy();
    }
    
    this.removeAllListeners();
  }
}

// Rate limiter implementation
class RateLimiter {
  private config: { requestsPerMinute: number; tokensPerMinute: number };
  private requestTimestamps: number[] = [];
  private tokenTimestamps: Array<{ time: number; tokens: number }> = [];

  constructor(config: { requestsPerMinute: number; tokensPerMinute: number }) {
    this.config = config;
  }

  canMakeRequest(tokens: number = 0): boolean {
    const now = Date.now();
    const oneMinuteAgo = now - 60000;

    // Clean old timestamps
    this.requestTimestamps = this.requestTimestamps.filter(t => t > oneMinuteAgo);
    this.tokenTimestamps = this.tokenTimestamps.filter(t => t.time > oneMinuteAgo);

    // Check request limit
    if (this.requestTimestamps.length >= this.config.requestsPerMinute) {
      return false;
    }

    // Check token limit
    const totalTokens = this.tokenTimestamps.reduce((sum, t) => sum + t.tokens, 0);
    if (totalTokens + tokens > this.config.tokensPerMinute) {
      return false;
    }

    return true;
  }

  async waitForSlot(tokens: number = 0): Promise<void> {
    while (!this.canMakeRequest(tokens)) {
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    // Record request
    const now = Date.now();
    this.requestTimestamps.push(now);
    if (tokens > 0) {
      this.tokenTimestamps.push({ time: now, tokens });
    }
  }
}