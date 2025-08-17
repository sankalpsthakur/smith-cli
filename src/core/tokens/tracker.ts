import { EventEmitter } from 'events';

export interface TokenUsage {
  provider: string;
  model: string;
  tokens: number;
  cost: number;
  agent?: string;
  timestamp?: number;
}

export interface TokenMetrics {
  total: number;
  totalCost: number;
  byProvider: Record<string, {
    tokens: number;
    cost: number;
    models: Record<string, {
      tokens: number;
      cost: number;
    }>;
  }>;
  byAgent: Record<string, number>;
  session: {
    input: number;
    output: number;
    memory: number;
  };
}

export interface DetailedMetrics extends TokenMetrics {
  history: TokenUsage[];
  costByHour: Record<string, number>;
  averageTokensPerRequest: number;
  peakUsage: {
    tokens: number;
    timestamp: number;
  };
}

export class TokenTracker extends EventEmitter {
  private usage: TokenUsage[] = [];
  private metrics: TokenMetrics;
  private startTime: number;

  constructor() {
    super();
    this.startTime = Date.now();
    this.metrics = this.initializeMetrics();
  }

  private initializeMetrics(): TokenMetrics {
    return {
      total: 0,
      totalCost: 0,
      byProvider: {},
      byAgent: {},
      session: {
        input: 0,
        output: 0,
        memory: 0
      }
    };
  }

  addUsage(usage: TokenUsage): void {
    // Add timestamp if not provided
    if (!usage.timestamp) {
      usage.timestamp = Date.now();
    }

    // Store usage record
    this.usage.push(usage);

    // Update total metrics
    this.metrics.total += usage.tokens;
    this.metrics.totalCost += usage.cost;

    // Update provider metrics
    if (!this.metrics.byProvider[usage.provider]) {
      this.metrics.byProvider[usage.provider] = {
        tokens: 0,
        cost: 0,
        models: {}
      };
    }

    const providerMetrics = this.metrics.byProvider[usage.provider]!;
    providerMetrics.tokens += usage.tokens;
    providerMetrics.cost += usage.cost;

    // Update model metrics within provider
    if (!providerMetrics.models[usage.model]) {
      providerMetrics.models[usage.model] = {
        tokens: 0,
        cost: 0
      };
    }

    providerMetrics.models[usage.model]!.tokens += usage.tokens;
    providerMetrics.models[usage.model]!.cost += usage.cost;

    // Update agent metrics if specified
    if (usage.agent) {
      if (!this.metrics.byAgent[usage.agent]) {
        this.metrics.byAgent[usage.agent] = 0;
      }
      this.metrics.byAgent[usage.agent] += usage.tokens;
    }

    // Emit usage event
    this.emit('usage:added', usage);

    // Check for thresholds
    this.checkThresholds();
  }

  updateSessionMetrics(type: 'input' | 'output' | 'memory', tokens: number): void {
    this.metrics.session[type] += tokens;
    this.emit('session:updated', {
      type,
      tokens,
      total: this.metrics.session[type]
    });
  }

  private checkThresholds(): void {
    if (this.usage.length === 0) return;

    // Cost threshold warnings
    const costThresholds = [1, 5, 10, 25, 50, 100];
    const lastUsage = this.usage[this.usage.length - 1];
    for (const threshold of costThresholds) {
      if (this.metrics.totalCost >= threshold && 
          this.metrics.totalCost - lastUsage.cost < threshold) {
        this.emit('threshold:cost', {
          threshold,
          current: this.metrics.totalCost
        });
      }
    }

    // Token threshold warnings
    const tokenThresholds = [10000, 50000, 100000, 500000, 1000000];
    for (const threshold of tokenThresholds) {
      if (this.metrics.total >= threshold && 
          this.metrics.total - lastUsage.tokens < threshold) {
        this.emit('threshold:tokens', {
          threshold,
          current: this.metrics.total
        });
      }
    }
  }

  getMetrics(): TokenMetrics {
    return { ...this.metrics };
  }

  getDetailedMetrics(): DetailedMetrics {
    const hourlyUsage = this.calculateHourlyUsage();
    const avgTokens = this.usage.length > 0 
      ? this.metrics.total / this.usage.length 
      : 0;
    
    const peakUsage = this.usage.reduce((peak, current) => {
      if (current.tokens > peak.tokens) {
        return {
          tokens: current.tokens,
          timestamp: current.timestamp || 0
        };
      }
      return peak;
    }, { tokens: 0, timestamp: 0 });

    return {
      ...this.metrics,
      history: [...this.usage],
      costByHour: hourlyUsage,
      averageTokensPerRequest: avgTokens,
      peakUsage
    };
  }

  private calculateHourlyUsage(): Record<string, number> {
    const hourly: Record<string, number> = {};
    
    for (const usage of this.usage) {
      const hour = new Date(usage.timestamp || 0).toISOString().slice(0, 13);
      if (!hourly[hour]) {
        hourly[hour] = 0;
      }
      hourly[hour] += usage.cost;
    }
    
    return hourly;
  }

  getProviderBreakdown(provider: string): any {
    return this.metrics.byProvider[provider] || null;
  }

  getAgentBreakdown(agent: string): number {
    return this.metrics.byAgent[agent] || 0;
  }

  getCostByModel(): Record<string, number> {
    const costs: Record<string, number> = {};
    
    for (const [provider, data] of Object.entries(this.metrics.byProvider)) {
      for (const [model, modelData] of Object.entries(data.models)) {
        const key = `${provider}/${model}`;
        costs[key] = modelData.cost;
      }
    }
    
    return costs;
  }

  getUsageHistory(limit?: number): TokenUsage[] {
    if (limit) {
      return this.usage.slice(-limit);
    }
    return [...this.usage];
  }

  getSessionDuration(): number {
    return Date.now() - this.startTime;
  }

  getAverageResponseTime(): number {
    if (this.usage.length < 2) return 0;
    
    let totalTime = 0;
    let count = 0;
    
    for (let i = 1; i < this.usage.length; i++) {
      const timeDiff = (this.usage[i].timestamp || 0) - (this.usage[i - 1].timestamp || 0);
      if (timeDiff > 0 && timeDiff < 300000) { // Ignore gaps > 5 minutes
        totalTime += timeDiff;
        count++;
      }
    }
    
    return count > 0 ? totalTime / count : 0;
  }

  getProviderDistribution(): Record<string, number> {
    const distribution: Record<string, number> = {};
    
    for (const [provider, data] of Object.entries(this.metrics.byProvider)) {
      distribution[provider] = (data.tokens / this.metrics.total) * 100;
    }
    
    return distribution;
  }

  getAgentDistribution(): Record<string, number> {
    const totalAgentTokens = Object.values(this.metrics.byAgent)
      .reduce((sum, tokens) => sum + tokens, 0);
    
    const distribution: Record<string, number> = {};
    
    for (const [agent, tokens] of Object.entries(this.metrics.byAgent)) {
      distribution[agent] = (tokens / totalAgentTokens) * 100;
    }
    
    return distribution;
  }

  exportMetrics(): string {
    const detailed = this.getDetailedMetrics();
    return JSON.stringify(detailed, null, 2);
  }

  importMetrics(data: string): void {
    try {
      const imported = JSON.parse(data);
      
      // Merge with existing metrics
      if (imported.history) {
        for (const usage of imported.history) {
          this.addUsage(usage);
        }
      }
      
      this.emit('metrics:imported', {
        count: imported.history?.length || 0
      });
    } catch (error) {
      throw new Error(`Failed to import metrics: ${error}`);
    }
  }

  reset(): void {
    this.usage = [];
    this.metrics = this.initializeMetrics();
    this.startTime = Date.now();
    this.emit('metrics:reset');
  }

  // Cost calculation helpers
  static calculateCost(provider: string, model: string, tokens: number): number {
    const rates = TokenTracker.getPricingRates();
    const key = `${provider}/${model}`;
    const rate = rates[key] || rates[provider] || 0.01;
    return (tokens / 1000) * rate;
  }

  static getPricingRates(): Record<string, number> {
    return {
      // Per 1K tokens
      'openai/gpt-4': 0.03,
      'openai/gpt-4-turbo': 0.01,
      'openai/gpt-3.5-turbo': 0.002,
      'anthropic/claude-3-opus': 0.025,
      'anthropic/claude-3-sonnet': 0.015,
      'anthropic/claude-3-haiku': 0.005,
      'gemini/gemini-pro': 0.001,
      'gemini/gemini-pro-vision': 0.002,
      'azure/gpt-4': 0.03,
      'azure/gpt-35-turbo': 0.002,
      
      // Fallback rates by provider
      'openai': 0.01,
      'anthropic': 0.015,
      'gemini': 0.001,
      'azure': 0.01
    };
  }

  // Reporting methods
  generateReport(): string {
    const metrics = this.getDetailedMetrics();
    const duration = this.getSessionDuration();
    const hours = duration / (1000 * 60 * 60);
    
    let report = '=== Token Usage Report ===\n\n';
    
    // Summary
    report += 'Summary:\n';
    report += `  Total Tokens: ${metrics.total.toLocaleString()}\n`;
    report += `  Total Cost: $${metrics.totalCost.toFixed(4)}\n`;
    report += `  Duration: ${hours.toFixed(2)} hours\n`;
    report += `  Avg Tokens/Request: ${Math.round(metrics.averageTokensPerRequest)}\n`;
    report += `  Peak Usage: ${metrics.peakUsage.tokens.toLocaleString()} tokens\n\n`;
    
    // Provider Breakdown
    report += 'By Provider:\n';
    for (const [provider, data] of Object.entries(metrics.byProvider)) {
      const percentage = ((data.tokens / metrics.total) * 100).toFixed(1);
      report += `  ${provider}: ${data.tokens.toLocaleString()} tokens (${percentage}%) - $${data.cost.toFixed(4)}\n`;
      
      for (const [model, modelData] of Object.entries(data.models)) {
        report += `    ${model}: ${modelData.tokens.toLocaleString()} - $${modelData.cost.toFixed(4)}\n`;
      }
    }
    report += '\n';
    
    // Agent Breakdown
    if (Object.keys(metrics.byAgent).length > 0) {
      report += 'By Agent:\n';
      for (const [agent, tokens] of Object.entries(metrics.byAgent)) {
        const percentage = ((tokens / metrics.total) * 100).toFixed(1);
        report += `  ${agent}: ${tokens.toLocaleString()} tokens (${percentage}%)\n`;
      }
      report += '\n';
    }
    
    // Session Metrics
    report += 'Session Metrics:\n';
    report += `  Input Tokens: ${metrics.session.input.toLocaleString()}\n`;
    report += `  Output Tokens: ${metrics.session.output.toLocaleString()}\n`;
    report += `  Memory Tokens: ${metrics.session.memory.toLocaleString()}\n`;
    
    return report;
  }
}

// Singleton instance for global tracking
let globalTracker: TokenTracker | null = null;

export function getGlobalTokenTracker(): TokenTracker {
  if (!globalTracker) {
    globalTracker = new TokenTracker();
  }
  return globalTracker;
}

export function resetGlobalTokenTracker(): void {
  if (globalTracker) {
    globalTracker.reset();
  }
}