import { randomUUID } from 'crypto';
import { performance } from 'perf_hooks';

/**
 * Distributed tracing context for Smith CLI
 * Tracks requests across all components with correlation IDs
 */

export interface TraceSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  operation: string;
  component: 'repl' | 'provider' | 'tool' | 'mcp' | 'cache' | 'render' | 'session';
  startTime: number;
  endTime?: number;
  duration?: number;
  metadata: Record<string, any>;
  tags: Record<string, string>;
  status: 'success' | 'error' | 'timeout' | 'cancelled';
  error?: Error;
}

export interface TraceMetrics {
  cacheHitRate: number;
  renderFPS: number;
  providerLatency: number;
  toolExecutionTime: number;
  memoryUsage: number;
  eventQueueDepth: number;
}

export class TraceContext {
  private readonly traceId: string;
  private readonly spans = new Map<string, TraceSpan>();
  private activeSpans = new Set<string>();
  
  // Performance tracking
  private metrics: Partial<TraceMetrics> = {};
  
  constructor(traceId?: string) {
    this.traceId = traceId || randomUUID();
  }
  
  /**
   * Start a new span
   */
  startSpan(
    operation: string,
    component: TraceSpan['component'],
    parentSpanId?: string,
    metadata: Record<string, any> = {}
  ): string {
    const spanId = randomUUID();
    const span: TraceSpan = {
      traceId: this.traceId,
      spanId,
      parentSpanId,
      operation,
      component,
      startTime: performance.now(),
      metadata,
      tags: {},
      status: 'success'
    };
    
    this.spans.set(spanId, span);
    this.activeSpans.add(spanId);
    
    return spanId;
  }
  
  /**
   * End a span
   */
  endSpan(spanId: string, status: TraceSpan['status'] = 'success', error?: Error): void {
    const span = this.spans.get(spanId);
    if (!span) return;
    
    span.endTime = performance.now();
    span.duration = span.endTime - span.startTime;
    span.status = status;
    span.error = error;
    
    this.activeSpans.delete(spanId);
  }
  
  /**
   * Add metadata to a span
   */
  addSpanMetadata(spanId: string, metadata: Record<string, any>): void {
    const span = this.spans.get(spanId);
    if (span) {
      Object.assign(span.metadata, metadata);
    }
  }
  
  /**
   * Add tags to a span
   */
  addSpanTags(spanId: string, tags: Record<string, string>): void {
    const span = this.spans.get(spanId);
    if (span) {
      Object.assign(span.tags, tags);
    }
  }
  
  /**
   * Update metrics
   */
  updateMetrics(metrics: Partial<TraceMetrics>): void {
    Object.assign(this.metrics, metrics);
  }
  
  /**
   * Get current trace ID
   */
  getTraceId(): string {
    return this.traceId;
  }
  
  /**
   * Get a specific span
   */
  getSpan(spanId: string): TraceSpan | undefined {
    return this.spans.get(spanId);
  }
  
  /**
   * Get all spans for this trace
   */
  getAllSpans(): TraceSpan[] {
    return Array.from(this.spans.values());
  }
  
  /**
   * Get active spans
   */
  getActiveSpans(): TraceSpan[] {
    return Array.from(this.activeSpans).map(id => this.spans.get(id)!).filter(Boolean);
  }
  
  /**
   * Get trace summary
   */
  getSummary(): {
    traceId: string;
    totalDuration: number;
    spanCount: number;
    errorCount: number;
    componentBreakdown: Record<string, number>;
    metrics: Partial<TraceMetrics>;
  } {
    const spans = this.getAllSpans();
    const completedSpans = spans.filter(s => s.endTime);
    
    const totalDuration = completedSpans.length > 0
      ? Math.max(...completedSpans.map(s => s.endTime!)) - Math.min(...completedSpans.map(s => s.startTime))
      : 0;
    
    const errorCount = spans.filter(s => s.status === 'error').length;
    
    const componentBreakdown = spans.reduce((acc, span) => {
      acc[span.component] = (acc[span.component] || 0) + (span.duration || 0);
      return acc;
    }, {} as Record<string, number>);
    
    return {
      traceId: this.traceId,
      totalDuration,
      spanCount: spans.length,
      errorCount,
      componentBreakdown,
      metrics: this.metrics
    };
  }
  
  /**
   * Export trace for analysis
   */
  export(): {
    traceId: string;
    spans: TraceSpan[];
    summary: ReturnType<TraceContext['getSummary']>;
  } {
    return {
      traceId: this.traceId,
      spans: this.getAllSpans(),
      summary: this.getSummary()
    };
  }
}

/**
 * Global trace manager for correlation across the application
 */
class TraceManager {
  private traces = new Map<string, TraceContext>();
  private activeTrace: TraceContext | null = null;
  
  /**
   * Start a new trace
   */
  startTrace(traceId?: string): TraceContext {
    const trace = new TraceContext(traceId);
    this.traces.set(trace.getTraceId(), trace);
    this.activeTrace = trace;
    return trace;
  }
  
  /**
   * Get current active trace
   */
  getCurrentTrace(): TraceContext | null {
    return this.activeTrace;
  }
  
  /**
   * Get trace by ID
   */
  getTrace(traceId: string): TraceContext | undefined {
    return this.traces.get(traceId);
  }
  
  /**
   * End current trace
   */
  endTrace(): void {
    this.activeTrace = null;
  }
  
  /**
   * Get all traces
   */
  getAllTraces(): TraceContext[] {
    return Array.from(this.traces.values());
  }
  
  /**
   * Cleanup old traces
   */
  cleanup(maxTraces: number = 100): void {
    if (this.traces.size <= maxTraces) return;
    
    const traces = Array.from(this.traces.entries());
    traces.sort((a, b) => {
      const aLastSpan = Math.max(...a[1].getAllSpans().map(s => s.endTime || s.startTime));
      const bLastSpan = Math.max(...b[1].getAllSpans().map(s => s.endTime || s.startTime));
      return aLastSpan - bLastSpan;
    });
    
    const toRemove = traces.slice(0, traces.length - maxTraces);
    toRemove.forEach(([traceId]) => this.traces.delete(traceId));
  }
}

// Singleton instance
let traceManager: TraceManager | null = null;

export function getTraceManager(): TraceManager {
  if (!traceManager) {
    traceManager = new TraceManager();
  }
  return traceManager;
}

/**
 * Utility function to create a traced operation
 */
export function traced<T>(
  operation: string,
  component: TraceSpan['component'],
  fn: (spanId: string) => Promise<T> | T,
  metadata: Record<string, any> = {}
): Promise<T> {
  const manager = getTraceManager();
  const trace = manager.getCurrentTrace();
  
  if (!trace) {
    // If no active trace, just execute the function
    return Promise.resolve(fn(''));
  }
  
  const spanId = trace.startSpan(operation, component, undefined, metadata);
  
  try {
    const result = fn(spanId);
    
    if (result instanceof Promise) {
      return result
        .then(value => {
          trace.endSpan(spanId, 'success');
          return value;
        })
        .catch(error => {
          trace.endSpan(spanId, 'error', error);
          throw error;
        });
    } else {
      trace.endSpan(spanId, 'success');
      return Promise.resolve(result);
    }
  } catch (error) {
    trace.endSpan(spanId, 'error', error instanceof Error ? error : new Error(String(error)));
    return Promise.reject(error);
  }
}