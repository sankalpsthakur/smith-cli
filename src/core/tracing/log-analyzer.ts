import { EventEmitter } from 'events';
import { performance } from 'perf_hooks';
import { promises as fs } from 'fs';
import { createComponentLogger, LogEntry, LogLevel, Component } from './enhanced-logger.js';
import { TraceContext, TraceSpan } from './trace-context.js';

/**
 * Advanced log analysis tools for Smith CLI
 * Provides correlation analysis, pattern detection, and performance insights
 */

export interface LogPattern {
  id: string;
  name: string;
  description: string;
  pattern: RegExp;
  severity: 'info' | 'warning' | 'error' | 'critical';
  category: 'performance' | 'error' | 'security' | 'behavior' | 'resource';
  matchCount: number;
  firstSeen: number;
  lastSeen: number;
  examples: LogEntry[];
}

export interface CorrelationResult {
  traceId: string;
  timeRange: {
    start: number;
    end: number;
    duration: number;
  };
  components: Component[];
  operations: string[];
  spans: TraceSpan[];
  issues: {
    errors: LogEntry[];
    warnings: LogEntry[];
    performance: LogEntry[];
  };
  metrics: {
    totalOperations: number;
    failedOperations: number;
    averageLatency: number;
    maxLatency: number;
    minLatency: number;
  };
  timeline: {
    timestamp: number;
    component: Component;
    operation: string;
    duration?: number;
    status: 'start' | 'end' | 'error';
  }[];
}

export interface PerformanceInsight {
  type: 'slow_operation' | 'memory_spike' | 'cpu_spike' | 'cache_miss' | 'provider_latency' | 'render_drop';
  severity: 'low' | 'medium' | 'high' | 'critical';
  title: string;
  description: string;
  impact: string;
  recommendation: string;
  evidence: {
    logEntries: LogEntry[];
    metrics: Record<string, number>;
    timeRange: { start: number; end: number };
  };
  confidence: number; // 0-1
}

export interface ErrorCluster {
  id: string;
  errorType: string;
  message: string;
  component: Component;
  count: number;
  firstOccurrence: number;
  lastOccurrence: number;
  frequency: number; // errors per minute
  similarErrors: LogEntry[];
  stackTrace?: string;
  resolution?: string;
}

export interface TrendAnalysis {
  metric: string;
  component: Component;
  timeWindow: number; // milliseconds
  trend: 'increasing' | 'decreasing' | 'stable' | 'volatile';
  changeRate: number; // percentage change
  dataPoints: Array<{
    timestamp: number;
    value: number;
  }>;
  forecast?: {
    nextValue: number;
    confidence: number;
  };
}

export class LogAnalyzer extends EventEmitter {
  private logger = createComponentLogger('global');
  private logEntries: LogEntry[] = [];
  private traces: Map<string, TraceContext> = new Map();
  private patterns: Map<string, LogPattern> = new Map();
  private errorClusters: Map<string, ErrorCluster> = new Map();
  
  // Analysis state
  private analysisRunning = false;
  private lastAnalysisTime = 0;
  private analysisInterval: NodeJS.Timeout | null = null;
  
  // Performance tracking
  private analysisMetrics = {
    totalAnalyses: 0,
    averageAnalysisTime: 0,
    patternsDetected: 0,
    correlationsFound: 0,
    insightsGenerated: 0
  };
  
  constructor() {
    super();
    this.initializeBuiltInPatterns();
  }
  
  /**
   * Start continuous log analysis
   */
  startAnalysis(intervalMs: number = 10000): void {
    if (this.analysisRunning) return;
    
    this.analysisRunning = true;
    this.analysisInterval = setInterval(() => {
      this.performAnalysis();
    }, intervalMs);
    
    this.logger.info('Log analysis started', {
      intervalMs,
      builtInPatterns: this.patterns.size
    });
  }
  
  /**
   * Stop continuous analysis
   */
  stopAnalysis(): void {
    if (!this.analysisRunning) return;
    
    this.analysisRunning = false;
    if (this.analysisInterval) {
      clearInterval(this.analysisInterval);
      this.analysisInterval = null;
    }
    
    this.logger.info('Log analysis stopped', {
      finalMetrics: this.analysisMetrics
    });
  }
  
  /**
   * Add log entry for analysis
   */
  addLogEntry(entry: LogEntry): void {
    this.logEntries.push(entry);
    
    // Keep only recent entries to prevent memory issues
    const maxEntries = 10000;
    if (this.logEntries.length > maxEntries) {
      this.logEntries = this.logEntries.slice(-maxEntries);
    }
    
    // Real-time pattern matching for critical issues
    if (entry.level === 'error' || entry.level === 'fatal') {
      this.analyzeLogEntry(entry);
    }
  }
  
  /**
   * Add trace for correlation analysis
   */
  addTrace(trace: TraceContext): void {
    this.traces.set(trace.getTraceId(), trace);
    
    // Keep only recent traces
    const maxTraces = 1000;
    if (this.traces.size > maxTraces) {
      const oldestTraceId = Array.from(this.traces.keys())[0];
      this.traces.delete(oldestTraceId);
    }
  }
  
  /**
   * Perform comprehensive analysis
   */
  async performAnalysis(): Promise<void> {
    const startTime = performance.now();
    
    try {
      // Pattern detection
      await this.detectPatterns();
      
      // Correlation analysis
      await this.performCorrelationAnalysis();
      
      // Performance insights
      await this.generatePerformanceInsights();
      
      // Error clustering
      await this.clusterErrors();
      
      // Trend analysis
      await this.analyzeTrends();
      
      // Update metrics
      const analysisTime = performance.now() - startTime;
      this.analysisMetrics.totalAnalyses++;
      this.analysisMetrics.averageAnalysisTime = 
        (this.analysisMetrics.averageAnalysisTime * (this.analysisMetrics.totalAnalyses - 1) + analysisTime) /
        this.analysisMetrics.totalAnalyses;
      
      this.lastAnalysisTime = performance.now();
      
      this.logger.debug('Log analysis completed', {
        analysisTime,
        entriesAnalyzed: this.logEntries.length,
        tracesAnalyzed: this.traces.size,
        patternsFound: this.patterns.size,
        errorClusters: this.errorClusters.size
      });
      
      this.emit('analysisComplete', {
        analysisTime,
        metrics: this.analysisMetrics
      });
      
    } catch (error) {
      this.logger.error('Analysis failed', {
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
  
  /**
   * Analyze single log entry
   */
  private analyzeLogEntry(entry: LogEntry): void {
    // Check against all patterns
    for (const pattern of this.patterns.values()) {
      if (pattern.pattern.test(entry.message)) {
        pattern.matchCount++;
        pattern.lastSeen = entry.timestamp;
        pattern.examples.push(entry);
        
        // Keep only recent examples
        if (pattern.examples.length > 10) {
          pattern.examples = pattern.examples.slice(-10);
        }
        
        this.emit('patternMatch', pattern, entry);
        
        // Emit alert for critical patterns
        if (pattern.severity === 'critical') {
          this.emit('criticalPattern', pattern, entry);
        }
      }
    }
  }
  
  /**
   * Detect patterns in log data
   */
  private async detectPatterns(): Promise<void> {
    const recentEntries = this.getRecentEntries(300000); // Last 5 minutes
    
    for (const entry of recentEntries) {
      this.analyzeLogEntry(entry);
    }
    
    this.analysisMetrics.patternsDetected = this.patterns.size;
  }
  
  /**
   * Perform correlation analysis across traces
   */
  private async performCorrelationAnalysis(): Promise<void> {
    const correlations: CorrelationResult[] = [];
    
    for (const trace of this.traces.values()) {
      const spans = trace.getAllSpans();
      if (spans.length === 0) continue;
      
      const traceEntries = this.logEntries.filter(entry => entry.traceId === trace.getTraceId());
      
      const correlation: CorrelationResult = {
        traceId: trace.getTraceId(),
        timeRange: {
          start: Math.min(...spans.map(s => s.startTime)),
          end: Math.max(...spans.map(s => s.endTime || s.startTime)),
          duration: 0
        },
        components: [...new Set(spans.map(s => s.component))],
        operations: [...new Set(spans.map(s => s.operation))],
        spans,
        issues: {
          errors: traceEntries.filter(e => e.level === 'error'),
          warnings: traceEntries.filter(e => e.level === 'warn'),
          performance: traceEntries.filter(e => e.metadata?.duration && e.metadata.duration > 1000)
        },
        metrics: {
          totalOperations: spans.length,
          failedOperations: spans.filter(s => s.status === 'error').length,
          averageLatency: 0,
          maxLatency: 0,
          minLatency: 0
        },
        timeline: []
      };
      
      correlation.timeRange.duration = correlation.timeRange.end - correlation.timeRange.start;
      
      // Calculate latency metrics
      const durations = spans.filter(s => s.duration).map(s => s.duration!);
      if (durations.length > 0) {
        correlation.metrics.averageLatency = durations.reduce((a, b) => a + b, 0) / durations.length;
        correlation.metrics.maxLatency = Math.max(...durations);
        correlation.metrics.minLatency = Math.min(...durations);
      }
      
      // Build timeline
      spans.forEach(span => {
        correlation.timeline.push(
          {
            timestamp: span.startTime,
            component: span.component,
            operation: span.operation,
            status: 'start'
          },
          {
            timestamp: span.endTime || span.startTime,
            component: span.component,
            operation: span.operation,
            duration: span.duration,
            status: span.status === 'error' ? 'error' : 'end'
          }
        );
      });
      
      correlation.timeline.sort((a, b) => a.timestamp - b.timestamp);
      correlations.push(correlation);
      
      // Emit correlation if it has issues
      if (correlation.issues.errors.length > 0 || correlation.metrics.failedOperations > 0) {
        this.emit('correlationFound', correlation);
      }
    }
    
    this.analysisMetrics.correlationsFound = correlations.length;
  }
  
  /**
   * Generate performance insights
   */
  private async generatePerformanceInsights(): Promise<void> {
    const insights: PerformanceInsight[] = [];
    const recentEntries = this.getRecentEntries(600000); // Last 10 minutes
    
    // Detect slow operations
    const slowOperations = recentEntries.filter(entry => 
      entry.metadata?.duration && entry.metadata.duration > 5000
    );
    
    if (slowOperations.length > 0) {
      insights.push({
        type: 'slow_operation',
        severity: slowOperations.length > 10 ? 'high' : 'medium',
        title: `${slowOperations.length} slow operations detected`,
        description: `Operations taking longer than 5 seconds have been detected across ${[...new Set(slowOperations.map(e => e.component))].length} components`,
        impact: 'User experience degradation and potential timeout issues',
        recommendation: 'Review operation implementation and consider optimization or timeout handling',
        evidence: {
          logEntries: slowOperations.slice(0, 5),
          metrics: {
            count: slowOperations.length,
            averageDuration: slowOperations.reduce((sum, e) => sum + (e.metadata?.duration || 0), 0) / slowOperations.length,
            maxDuration: Math.max(...slowOperations.map(e => e.metadata?.duration || 0))
          },
          timeRange: {
            start: Math.min(...slowOperations.map(e => e.timestamp)),
            end: Math.max(...slowOperations.map(e => e.timestamp))
          }
        },
        confidence: 0.9
      });
    }
    
    // Detect provider latency issues
    const providerErrors = recentEntries.filter(entry =>
      entry.component === 'provider' && entry.level === 'error'
    );
    
    if (providerErrors.length > 5) {
      insights.push({
        type: 'provider_latency',
        severity: 'high',
        title: `High provider error rate detected`,
        description: `${providerErrors.length} provider errors in the last 10 minutes`,
        impact: 'AI responses may be delayed or unavailable',
        recommendation: 'Check provider status and consider fallback routing',
        evidence: {
          logEntries: providerErrors.slice(0, 5),
          metrics: {
            errorCount: providerErrors.length,
            errorRate: providerErrors.length / recentEntries.length
          },
          timeRange: {
            start: Math.min(...providerErrors.map(e => e.timestamp)),
            end: Math.max(...providerErrors.map(e => e.timestamp))
          }
        },
        confidence: 0.85
      });
    }
    
    // Detect render performance issues
    const renderIssues = recentEntries.filter(entry =>
      entry.component === 'render' && 
      (entry.message.includes('dropped') || entry.message.includes('slow'))
    );
    
    if (renderIssues.length > 0) {
      insights.push({
        type: 'render_drop',
        severity: 'medium',
        title: 'Render performance issues detected',
        description: `${renderIssues.length} render performance issues detected`,
        impact: 'UI may appear laggy or unresponsive',
        recommendation: 'Check render loop optimization and cache efficiency',
        evidence: {
          logEntries: renderIssues.slice(0, 5),
          metrics: {
            issueCount: renderIssues.length
          },
          timeRange: {
            start: Math.min(...renderIssues.map(e => e.timestamp)),
            end: Math.max(...renderIssues.map(e => e.timestamp))
          }
        },
        confidence: 0.75
      });
    }
    
    // Emit insights
    insights.forEach(insight => {
      this.emit('performanceInsight', insight);
    });
    
    this.analysisMetrics.insightsGenerated += insights.length;
  }
  
  /**
   * Cluster similar errors
   */
  private async clusterErrors(): Promise<void> {
    const errorEntries = this.logEntries.filter(entry => entry.level === 'error');
    
    // Group by error type and message similarity
    const errorGroups = new Map<string, LogEntry[]>();
    
    errorEntries.forEach(entry => {
      const errorKey = this.generateErrorKey(entry);
      if (!errorGroups.has(errorKey)) {
        errorGroups.set(errorKey, []);
      }
      errorGroups.get(errorKey)!.push(entry);
    });
    
    // Create clusters
    errorGroups.forEach((entries, errorKey) => {
      if (entries.length < 2) return; // Skip single errors
      
      const firstEntry = entries[0];
      const lastEntry = entries[entries.length - 1];
      const timeSpan = lastEntry.timestamp - firstEntry.timestamp;
      
      const cluster: ErrorCluster = {
        id: errorKey,
        errorType: firstEntry.error?.type || 'Unknown',
        message: firstEntry.message,
        component: firstEntry.component,
        count: entries.length,
        firstOccurrence: firstEntry.timestamp,
        lastOccurrence: lastEntry.timestamp,
        frequency: timeSpan > 0 ? (entries.length / (timeSpan / 60000)) : 0, // per minute
        similarErrors: entries.slice(0, 5), // Keep first 5 examples
        stackTrace: firstEntry.error?.stack
      };
      
      this.errorClusters.set(errorKey, cluster);
      
      // Emit cluster if frequency is high
      if (cluster.frequency > 1) { // More than 1 error per minute
        this.emit('errorCluster', cluster);
      }
    });
  }
  
  /**
   * Analyze trends in metrics
   */
  private async analyzeTrends(): Promise<void> {
    const timeWindow = 600000; // 10 minutes
    const recentEntries = this.getRecentEntries(timeWindow);
    
    // Group entries by component and time buckets
    const timeBuckets = 12; // 10 minutes / 12 = 50 second buckets
    const bucketSize = timeWindow / timeBuckets;
    
    const componentMetrics = new Map<Component, number[]>();
    
    // Initialize buckets
    Object.values(['repl', 'provider', 'tool', 'mcp', 'cache', 'render', 'session', 'global'] as Component[]).forEach(component => {
      componentMetrics.set(component, new Array(timeBuckets).fill(0));
    });
    
    // Fill buckets with entry counts
    recentEntries.forEach(entry => {
      const timeSinceStart = entry.timestamp - (performance.now() - timeWindow);
      const bucketIndex = Math.floor(timeSinceStart / bucketSize);
      
      if (bucketIndex >= 0 && bucketIndex < timeBuckets) {
        const buckets = componentMetrics.get(entry.component);
        if (buckets) {
          buckets[bucketIndex]++;
        }
      }
    });
    
    // Analyze trends
    componentMetrics.forEach((buckets, component) => {
      const trend = this.calculateTrend(buckets);
      
      if (Math.abs(trend.changeRate) > 50) { // Significant change
        this.emit('trendDetected', {
          metric: 'activity',
          component,
          timeWindow,
          trend: trend.trend,
          changeRate: trend.changeRate,
          dataPoints: buckets.map((value, index) => ({
            timestamp: performance.now() - timeWindow + (index * bucketSize),
            value
          }))
        } as TrendAnalysis);
      }
    });
  }
  
  /**
   * Calculate trend from data points
   */
  private calculateTrend(dataPoints: number[]): {
    trend: TrendAnalysis['trend'];
    changeRate: number;
  } {
    if (dataPoints.length < 2) {
      return { trend: 'stable', changeRate: 0 };
    }
    
    const firstHalf = dataPoints.slice(0, Math.floor(dataPoints.length / 2));
    const secondHalf = dataPoints.slice(Math.floor(dataPoints.length / 2));
    
    const firstAvg = firstHalf.reduce((a, b) => a + b, 0) / firstHalf.length;
    const secondAvg = secondHalf.reduce((a, b) => a + b, 0) / secondHalf.length;
    
    const changeRate = firstAvg > 0 ? ((secondAvg - firstAvg) / firstAvg) * 100 : 0;
    
    // Calculate volatility
    const variance = dataPoints.reduce((sum, value, index, array) => {
      const avg = array.reduce((a, b) => a + b, 0) / array.length;
      return sum + Math.pow(value - avg, 2);
    }, 0) / dataPoints.length;
    
    const stdDev = Math.sqrt(variance);
    const volatility = stdDev / (dataPoints.reduce((a, b) => a + b, 0) / dataPoints.length);
    
    if (volatility > 0.5) {
      return { trend: 'volatile', changeRate };
    } else if (changeRate > 10) {
      return { trend: 'increasing', changeRate };
    } else if (changeRate < -10) {
      return { trend: 'decreasing', changeRate };
    } else {
      return { trend: 'stable', changeRate };
    }
  }
  
  /**
   * Initialize built-in patterns
   */
  private initializeBuiltInPatterns(): void {
    const builtInPatterns: Omit<LogPattern, 'matchCount' | 'firstSeen' | 'lastSeen' | 'examples'>[] = [
      {
        id: 'memory_leak',
        name: 'Memory Leak Indicator',
        description: 'Detects potential memory leaks',
        pattern: /memory|leak|heap|allocation|gc/i,
        severity: 'critical',
        category: 'resource'
      },
      {
        id: 'auth_failure',
        name: 'Authentication Failure',
        description: 'Detects authentication and authorization failures',
        pattern: /auth|unauthorized|forbidden|invalid.*key|permission/i,
        severity: 'error',
        category: 'security'
      },
      {
        id: 'network_timeout',
        name: 'Network Timeout',
        description: 'Detects network timeouts and connectivity issues',
        pattern: /timeout|connection.*refused|network.*error|ECONNRESET/i,
        severity: 'warning',
        category: 'performance'
      },
      {
        id: 'rate_limit',
        name: 'Rate Limiting',
        description: 'Detects rate limiting events',
        pattern: /rate.*limit|too.*many.*requests|quota.*exceeded/i,
        severity: 'warning',
        category: 'behavior'
      },
      {
        id: 'provider_error',
        name: 'Provider Error',
        description: 'Detects AI provider errors',
        pattern: /provider.*error|api.*error|model.*unavailable|service.*unavailable/i,
        severity: 'error',
        category: 'error'
      },
      {
        id: 'tool_execution_failure',
        name: 'Tool Execution Failure',
        description: 'Detects tool execution failures',
        pattern: /tool.*failed|execution.*error|mcp.*error|server.*unavailable/i,
        severity: 'error',
        category: 'error'
      },
      {
        id: 'render_performance',
        name: 'Render Performance Issue',
        description: 'Detects render performance problems',
        pattern: /dropped.*frame|slow.*render|cache.*miss|render.*error/i,
        severity: 'warning',
        category: 'performance'
      }
    ];
    
    builtInPatterns.forEach(patternData => {
      const pattern: LogPattern = {
        ...patternData,
        matchCount: 0,
        firstSeen: 0,
        lastSeen: 0,
        examples: []
      };
      this.patterns.set(pattern.id, pattern);
    });
  }
  
  /**
   * Utility methods
   */
  private getRecentEntries(timeWindowMs: number): LogEntry[] {
    const cutoff = performance.now() - timeWindowMs;
    return this.logEntries.filter(entry => entry.timestamp > cutoff);
  }
  
  private generateErrorKey(entry: LogEntry): string {
    const errorType = entry.error?.type || 'Unknown';
    const messageHash = this.hashString(entry.message.substring(0, 100));
    return `${entry.component}:${errorType}:${messageHash}`;
  }
  
  private hashString(str: string): string {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    return hash.toString(36);
  }
  
  /**
   * Export analysis results
   */
  async exportAnalysisReport(outputPath: string): Promise<void> {
    const report = {
      generatedAt: new Date().toISOString(),
      timeRange: {
        start: Math.min(...this.logEntries.map(e => e.timestamp)),
        end: Math.max(...this.logEntries.map(e => e.timestamp))
      },
      summary: {
        totalLogEntries: this.logEntries.length,
        totalTraces: this.traces.size,
        patternsDetected: this.patterns.size,
        errorClusters: this.errorClusters.size,
        analysisMetrics: this.analysisMetrics
      },
      patterns: Array.from(this.patterns.values()),
      errorClusters: Array.from(this.errorClusters.values()),
      recentInsights: [] // Would collect recent insights
    };
    
    await fs.writeFile(outputPath, JSON.stringify(report, null, 2));
    
    this.logger.info('Analysis report exported', {
      outputPath,
      reportSize: JSON.stringify(report).length
    });
  }
  
  /**
   * Get analysis statistics
   */
  getAnalysisStatistics(): {
    metrics: typeof this.analysisMetrics;
    patterns: LogPattern[];
    errorClusters: ErrorCluster[];
    dataVolume: {
      logEntries: number;
      traces: number;
      timeRange: { start: number; end: number };
    };
  } {
    return {
      metrics: { ...this.analysisMetrics },
      patterns: Array.from(this.patterns.values()),
      errorClusters: Array.from(this.errorClusters.values()),
      dataVolume: {
        logEntries: this.logEntries.length,
        traces: this.traces.size,
        timeRange: this.logEntries.length > 0 ? {
          start: Math.min(...this.logEntries.map(e => e.timestamp)),
          end: Math.max(...this.logEntries.map(e => e.timestamp))
        } : { start: 0, end: 0 }
      }
    };
  }
}

// Singleton instance
let logAnalyzerInstance: LogAnalyzer | null = null;

export function getLogAnalyzer(): LogAnalyzer {
  if (!logAnalyzerInstance) {
    logAnalyzerInstance = new LogAnalyzer();
  }
  return logAnalyzerInstance;
}

export function resetLogAnalyzer(): void {
  if (logAnalyzerInstance) {
    logAnalyzerInstance.stopAnalysis();
    logAnalyzerInstance.removeAllListeners();
  }
  logAnalyzerInstance = null;
}