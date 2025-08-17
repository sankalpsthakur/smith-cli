import { EventEmitter } from 'events';
import { performance } from 'perf_hooks';
import { createComponentLogger } from '../tracing/enhanced-logger.js';
import { traced, getTraceManager } from '../tracing/trace-context.js';

/**
 * Enhanced logging wrapper for EnhancedProviderRouter
 * Provides comprehensive instrumentation for all provider operations
 */

export interface ProviderRequestLog {
  requestId: string;
  traceId?: string;
  spanId?: string;
  provider: string;
  model: string;
  operation: 'chat' | 'completion' | 'streaming' | 'tool_execution';
  startTime: number;
  endTime?: number;
  duration?: number;
  status: 'success' | 'error' | 'timeout' | 'rate_limited' | 'circuit_breaker';
  requestSize: {
    messageCount: number;
    estimatedTokens: number;
    hasTools: boolean;
    toolCount?: number;
  };
  responseSize?: {
    totalTokens?: number;
    promptTokens?: number;
    completionTokens?: number;
    actualBytes?: number;
  };
  performance: {
    latency: number;
    timeToFirstByte?: number;
    streamingLatency?: number;
    providerLatency?: number;
    networkLatency?: number;
  };
  error?: {
    type: string;
    message: string;
    code?: string;
    retryable: boolean;
    retryCount?: number;
  };
  metadata: {
    temperature?: number;
    maxTokens?: number;
    stream: boolean;
    rateLimitRemaining?: number;
    circuitBreakerState?: string;
    fallbackUsed?: boolean;
    routingReason?: string;
  };
}

export interface ProviderHealthLog {
  provider: string;
  timestamp: number;
  status: 'healthy' | 'unhealthy' | 'degraded';
  metrics: {
    availability: number;
    averageLatency: number;
    errorRate: number;
    requestCount: number;
  };
  circuitBreakerState?: 'closed' | 'open' | 'half-open';
  lastError?: string;
}

export interface ProviderStreamingLog {
  requestId: string;
  provider: string;
  chunkNumber: number;
  timestamp: number;
  chunkSize: number;
  cumulativeSize: number;
  latencyFromPrevious: number;
  totalLatency: number;
  isComplete: boolean;
  error?: string;
}

export class ProviderRouterLogger extends EventEmitter {
  private logger = createComponentLogger('provider');
  private activeRequests = new Map<string, ProviderRequestLog>();
  private streamingLogs = new Map<string, ProviderStreamingLog[]>();
  
  // Performance tracking
  private requestMetrics = {
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    averageLatency: 0,
    cumulativeLatency: 0
  };
  
  // Anomaly detection baselines
  private performanceBaselines = {
    averageLatency: 2000, // 2 seconds
    maxAcceptableLatency: 10000, // 10 seconds
    maxErrorRate: 0.05, // 5%
    minSuccessRate: 0.95 // 95%
  };
  
  constructor() {
    super();
    this.setupPeriodicHealthLogging();
  }
  
  /**
   * Log the start of a provider request
   */
  logRequestStart(
    requestId: string,
    provider: string,
    model: string,
    operation: ProviderRequestLog['operation'],
    context: {
      messageCount: number;
      estimatedTokens: number;
      hasTools: boolean;
      toolCount?: number;
      stream: boolean;
      temperature?: number;
      maxTokens?: number;
    }
  ): void {
    return traced('provider_request_start', 'provider', (spanId) => {
      const trace = getTraceManager().getCurrentTrace();
      
      const requestLog: ProviderRequestLog = {
        requestId,
        traceId: trace?.getTraceId(),
        spanId,
        provider,
        model,
        operation,
        startTime: performance.now(),
        status: 'success', // Will be updated
        requestSize: {
          messageCount: context.messageCount,
          estimatedTokens: context.estimatedTokens,
          hasTools: context.hasTools,
          toolCount: context.toolCount
        },
        performance: {
          latency: 0 // Will be calculated
        },
        metadata: {
          temperature: context.temperature,
          maxTokens: context.maxTokens,
          stream: context.stream
        }
      };
      
      this.activeRequests.set(requestId, requestLog);
      
      if (trace) {
        trace.addSpanMetadata(spanId, {
          provider,
          model,
          operation,
          requestSize: requestLog.requestSize,
          metadata: requestLog.metadata
        });
      }
      
      this.logger.info('Provider request started', {
        requestId,
        provider,
        model,
        operation,
        estimatedTokens: context.estimatedTokens,
        hasTools: context.hasTools,
        stream: context.stream,
        traceId: trace?.getTraceId()
      });
    });
  }
  
  /**
   * Log provider request completion
   */
  logRequestComplete(
    requestId: string,
    status: ProviderRequestLog['status'],
    responseData?: {
      totalTokens?: number;
      promptTokens?: number;
      completionTokens?: number;
      actualBytes?: number;
    },
    error?: Error,
    metadata?: Partial<ProviderRequestLog['metadata']>
  ): void {
    const requestLog = this.activeRequests.get(requestId);
    if (!requestLog) {
      this.logger.warn('No active request found for completion', { requestId });
      return;
    }
    
    return traced('provider_request_complete', 'provider', (spanId) => {
      const endTime = performance.now();
      const duration = endTime - requestLog.startTime;
      
      requestLog.endTime = endTime;
      requestLog.duration = duration;
      requestLog.status = status;
      requestLog.performance.latency = duration;
      
      if (responseData) {
        requestLog.responseSize = responseData;
      }
      
      if (error) {
        requestLog.error = {
          type: error.constructor.name,
          message: error.message,
          retryable: this.isRetryableError(error)
        };
      }
      
      if (metadata) {
        Object.assign(requestLog.metadata, metadata);
      }
      
      // Update metrics
      this.updateRequestMetrics(requestLog);
      
      // Detect anomalies
      this.detectRequestAnomalies(requestLog);
      
      const trace = getTraceManager().getCurrentTrace();
      if (trace) {
        trace.addSpanMetadata(spanId, {
          status,
          duration,
          responseSize: requestLog.responseSize,
          error: requestLog.error
        });
        
        // Update trace metrics
        trace.updateMetrics({
          providerLatency: duration
        });
      }
      
      // Log based on status
      if (status === 'success') {
        this.logger.info('Provider request completed successfully', {
          requestId,
          provider: requestLog.provider,
          model: requestLog.model,
          duration,
          tokensUsed: responseData?.totalTokens,
          operation: requestLog.operation
        });
      } else {
        this.logger.error('Provider request failed', {
          requestId,
          provider: requestLog.provider,
          model: requestLog.model,
          duration,
          status,
          error: requestLog.error,
          operation: requestLog.operation
        }, error);
      }
      
      // Emit completion event
      this.emit('requestComplete', requestLog);
      
      // Cleanup
      this.activeRequests.delete(requestId);
    });
  }
  
  /**
   * Log streaming chunk
   */
  logStreamingChunk(
    requestId: string,
    provider: string,
    chunkNumber: number,
    chunkSize: number,
    isComplete: boolean = false,
    error?: string
  ): void {
    const now = performance.now();
    const requestLog = this.activeRequests.get(requestId);
    
    if (!this.streamingLogs.has(requestId)) {
      this.streamingLogs.set(requestId, []);
    }
    
    const chunks = this.streamingLogs.get(requestId)!;
    const previousChunk = chunks[chunks.length - 1];
    const cumulativeSize = (previousChunk?.cumulativeSize || 0) + chunkSize;
    const latencyFromPrevious = previousChunk ? now - previousChunk.timestamp : 0;
    const totalLatency = requestLog ? now - requestLog.startTime : 0;
    
    const streamLog: ProviderStreamingLog = {
      requestId,
      provider,
      chunkNumber,
      timestamp: now,
      chunkSize,
      cumulativeSize,
      latencyFromPrevious,
      totalLatency,
      isComplete,
      error
    };
    
    chunks.push(streamLog);
    
    this.logger.trace('Streaming chunk received', {
      requestId,
      provider,
      chunkNumber,
      chunkSize,
      cumulativeSize,
      latencyFromPrevious,
      totalLatency,
      isComplete,
      error
    });
    
    // Detect streaming anomalies
    if (latencyFromPrevious > 1000) { // 1 second between chunks
      this.logger.warn('Slow streaming chunk detected', {
        requestId,
        provider,
        chunkNumber,
        latencyFromPrevious,
        expectedLatency: '< 1000ms'
      });
    }
    
    // Update request metadata if complete
    if (isComplete && requestLog) {
      requestLog.performance.streamingLatency = totalLatency;
      requestLog.performance.timeToFirstByte = chunks[0]?.totalLatency;
      
      if (error) {
        requestLog.status = 'error';
        requestLog.error = {
          type: 'StreamingError',
          message: error,
          retryable: false
        };
      }
    }
    
    // Cleanup completed streams
    if (isComplete) {
      this.streamingLogs.delete(requestId);
    }
  }
  
  /**
   * Log provider health status
   */
  logProviderHealth(
    provider: string,
    status: ProviderHealthLog['status'],
    metrics: ProviderHealthLog['metrics'],
    circuitBreakerState?: string,
    lastError?: string
  ): void {
    const healthLog: ProviderHealthLog = {
      provider,
      timestamp: performance.now(),
      status,
      metrics,
      circuitBreakerState: circuitBreakerState as any,
      lastError
    };
    
    this.logger.debug('Provider health status', {
      provider,
      status,
      availability: metrics.availability,
      averageLatency: metrics.averageLatency,
      errorRate: metrics.errorRate,
      circuitBreakerState,
      lastError
    });
    
    // Emit health status event
    this.emit('healthStatus', healthLog);
    
    // Detect health anomalies
    this.detectHealthAnomalies(healthLog);
  }
  
  /**
   * Log routing decision
   */
  logRoutingDecision(
    requestId: string,
    selectedProvider: string,
    availableProviders: string[],
    routingReason: string,
    strategy: string,
    fallbackUsed: boolean = false
  ): void {
    this.logger.debug('Provider routing decision', {
      requestId,
      selectedProvider,
      availableProviders,
      routingReason,
      strategy,
      fallbackUsed,
      availableCount: availableProviders.length
    });
    
    // Update request metadata
    const requestLog = this.activeRequests.get(requestId);
    if (requestLog) {
      requestLog.metadata.routingReason = routingReason;
      requestLog.metadata.fallbackUsed = fallbackUsed;
    }
  }
  
  /**
   * Log rate limiting event
   */
  logRateLimit(
    provider: string,
    requestId: string,
    waitTime: number,
    tokensRequested: number,
    remaining: { requests: number; tokens: number }
  ): void {
    this.logger.warn('Request rate limited', {
      provider,
      requestId,
      waitTime,
      tokensRequested,
      remainingRequests: remaining.requests,
      remainingTokens: remaining.tokens
    });
    
    // Update request metadata
    const requestLog = this.activeRequests.get(requestId);
    if (requestLog) {
      requestLog.metadata.rateLimitRemaining = remaining.requests;
    }
  }
  
  /**
   * Log circuit breaker state change
   */
  logCircuitBreakerStateChange(
    provider: string,
    oldState: string,
    newState: string,
    reason?: string
  ): void {
    this.logger.warn('Circuit breaker state changed', {
      provider,
      oldState,
      newState,
      reason,
      timestamp: performance.now()
    });
    
    this.emit('circuitBreakerStateChange', {
      provider,
      oldState,
      newState,
      reason,
      timestamp: performance.now()
    });
  }
  
  /**
   * Update request metrics
   */
  private updateRequestMetrics(requestLog: ProviderRequestLog): void {
    this.requestMetrics.totalRequests++;
    this.requestMetrics.cumulativeLatency += requestLog.performance.latency;
    this.requestMetrics.averageLatency = this.requestMetrics.cumulativeLatency / this.requestMetrics.totalRequests;
    
    if (requestLog.status === 'success') {
      this.requestMetrics.successfulRequests++;
    } else {
      this.requestMetrics.failedRequests++;
    }
  }
  
  /**
   * Detect request anomalies
   */
  private detectRequestAnomalies(requestLog: ProviderRequestLog): void {
    // High latency detection
    if (requestLog.performance.latency > this.performanceBaselines.maxAcceptableLatency) {
      this.logger.warn('High latency request detected', {
        requestId: requestLog.requestId,
        provider: requestLog.provider,
        latency: requestLog.performance.latency,
        baseline: this.performanceBaselines.maxAcceptableLatency,
        model: requestLog.model,
        operation: requestLog.operation
      });
    }
    
    // Tool execution timeout detection
    if (requestLog.requestSize.hasTools && requestLog.performance.latency > 30000) {
      this.logger.warn('Tool execution timeout detected', {
        requestId: requestLog.requestId,
        provider: requestLog.provider,
        latency: requestLog.performance.latency,
        toolCount: requestLog.requestSize.toolCount,
        operation: requestLog.operation
      });
    }
    
    // Token usage anomaly detection
    if (requestLog.responseSize?.totalTokens) {
      const tokensPerSecond = requestLog.responseSize.totalTokens / (requestLog.performance.latency / 1000);
      if (tokensPerSecond < 10) { // Less than 10 tokens per second
        this.logger.warn('Slow token generation detected', {
          requestId: requestLog.requestId,
          provider: requestLog.provider,
          tokensPerSecond,
          totalTokens: requestLog.responseSize.totalTokens,
          latency: requestLog.performance.latency
        });
      }
    }
  }
  
  /**
   * Detect health anomalies
   */
  private detectHealthAnomalies(healthLog: ProviderHealthLog): void {
    // High error rate detection
    if (healthLog.metrics.errorRate > this.performanceBaselines.maxErrorRate) {
      this.logger.error('High error rate detected', {
        provider: healthLog.provider,
        errorRate: healthLog.metrics.errorRate,
        baseline: this.performanceBaselines.maxErrorRate,
        requestCount: healthLog.metrics.requestCount
      });
    }
    
    // Low availability detection
    if (healthLog.metrics.availability < this.performanceBaselines.minSuccessRate) {
      this.logger.error('Low availability detected', {
        provider: healthLog.provider,
        availability: healthLog.metrics.availability,
        baseline: this.performanceBaselines.minSuccessRate,
        status: healthLog.status
      });
    }
    
    // Circuit breaker open detection
    if (healthLog.circuitBreakerState === 'open') {
      this.logger.error('Circuit breaker opened', {
        provider: healthLog.provider,
        lastError: healthLog.lastError,
        metrics: healthLog.metrics
      });
    }
  }
  
  /**
   * Check if error is retryable
   */
  private isRetryableError(error: Error): boolean {
    const retryablePatterns = [
      /rate limit/i,
      /timeout/i,
      /network/i,
      /connection/i,
      /502/,
      /503/,
      /504/
    ];
    
    return retryablePatterns.some(pattern => 
      pattern.test(error.message) || pattern.test(error.name)
    );
  }
  
  /**
   * Setup periodic health logging
   */
  private setupPeriodicHealthLogging(): void {
    setInterval(() => {
      this.logSystemMetrics();
    }, 30000); // Every 30 seconds
  }
  
  /**
   * Log system-wide metrics
   */
  private logSystemMetrics(): void {
    const errorRate = this.requestMetrics.totalRequests > 0
      ? this.requestMetrics.failedRequests / this.requestMetrics.totalRequests
      : 0;
    
    const successRate = this.requestMetrics.totalRequests > 0
      ? this.requestMetrics.successfulRequests / this.requestMetrics.totalRequests
      : 0;
    
    this.logger.info('System metrics summary', {
      totalRequests: this.requestMetrics.totalRequests,
      successfulRequests: this.requestMetrics.successfulRequests,
      failedRequests: this.requestMetrics.failedRequests,
      averageLatency: this.requestMetrics.averageLatency,
      errorRate,
      successRate,
      activeRequests: this.activeRequests.size,
      activeStreams: this.streamingLogs.size
    });
    
    // Update trace metrics
    const trace = getTraceManager().getCurrentTrace();
    if (trace) {
      trace.updateMetrics({
        providerLatency: this.requestMetrics.averageLatency
      });
    }
  }
  
  /**
   * Get current metrics
   */
  getMetrics(): typeof this.requestMetrics & {
    activeRequests: number;
    activeStreams: number;
    errorRate: number;
    successRate: number;
  } {
    const errorRate = this.requestMetrics.totalRequests > 0
      ? this.requestMetrics.failedRequests / this.requestMetrics.totalRequests
      : 0;
    
    const successRate = this.requestMetrics.totalRequests > 0
      ? this.requestMetrics.successfulRequests / this.requestMetrics.totalRequests
      : 0;
    
    return {
      ...this.requestMetrics,
      activeRequests: this.activeRequests.size,
      activeStreams: this.streamingLogs.size,
      errorRate,
      successRate
    };
  }
  
  /**
   * Reset metrics
   */
  resetMetrics(): void {
    this.requestMetrics = {
      totalRequests: 0,
      successfulRequests: 0,
      failedRequests: 0,
      averageLatency: 0,
      cumulativeLatency: 0
    };
    
    this.logger.info('Metrics reset');
  }
}

// Singleton instance
let routerLoggerInstance: ProviderRouterLogger | null = null;

export function getProviderRouterLogger(): ProviderRouterLogger {
  if (!routerLoggerInstance) {
    routerLoggerInstance = new ProviderRouterLogger();
  }
  return routerLoggerInstance;
}

export function resetProviderRouterLogger(): void {
  if (routerLoggerInstance) {
    routerLoggerInstance.removeAllListeners();
  }
  routerLoggerInstance = null;
}