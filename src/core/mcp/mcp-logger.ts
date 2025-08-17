import { EventEmitter } from 'events';
import { performance } from 'perf_hooks';
import { createComponentLogger } from '../tracing/enhanced-logger.js';
import { traced, getTraceManager } from '../tracing/trace-context.js';

/**
 * Comprehensive MCP (Model Context Protocol) logging system
 * Monitors tool execution flow, server health, and communication
 */

export interface MCPServerLog {
  serverId: string;
  serverName: string;
  command: string;
  args: string[];
  timestamp: number;
  status: 'starting' | 'running' | 'stopped' | 'error' | 'timeout';
  pid?: number;
  port?: number;
  startupTime?: number;
  lastHeartbeat?: number;
  error?: {
    type: string;
    message: string;
    code?: string;
    signal?: string;
    exitCode?: number;
  };
  metrics: {
    toolsDiscovered: number;
    requestsServed: number;
    errorsEncountered: number;
    averageResponseTime: number;
    memoryUsage?: number;
    cpuUsage?: number;
  };
}

export interface MCPToolExecutionLog {
  executionId: string;
  toolName: string;
  serverId: string;
  requestId?: string;
  traceId?: string;
  spanId?: string;
  startTime: number;
  endTime?: number;
  duration?: number;
  status: 'executing' | 'success' | 'error' | 'timeout' | 'cancelled';
  input: {
    parameters: Record<string, any>;
    parameterCount: number;
    inputSize: number;
  };
  output?: {
    result: any;
    outputSize: number;
    hasError: boolean;
  };
  performance: {
    executionTime: number;
    ioLatency: number;
    memoryDelta?: number;
    cpuDelta?: number;
  };
  error?: {
    type: string;
    message: string;
    stack?: string;
    retryable: boolean;
  };
  metadata: {
    toolCategory: 'filesystem' | 'memory' | 'network' | 'computation' | 'unknown';
    riskLevel: 'low' | 'medium' | 'high';
    requiresConfirmation: boolean;
    affectsSystemState: boolean;
  };
}

export interface MCPCommunicationLog {
  messageId: string;
  serverId: string;
  direction: 'send' | 'receive';
  messageType: 'request' | 'response' | 'notification' | 'error';
  method?: string;
  timestamp: number;
  latency?: number;
  messageSize: number;
  protocol: 'stdio' | 'http' | 'websocket';
  status: 'success' | 'error' | 'timeout';
  error?: {
    type: string;
    message: string;
    code?: number;
  };
}

export interface MCPHealthMetrics {
  serverId: string;
  timestamp: number;
  isHealthy: boolean;
  availability: number;
  responseTime: number;
  errorRate: number;
  lastError?: string;
  diagnostics: {
    processRunning: boolean;
    stdioResponsive: boolean;
    toolsAccessible: boolean;
    memoryUsage: number;
    cpuUsage: number;
    uptime: number;
  };
}

export class MCPLogger extends EventEmitter {
  private logger = createComponentLogger('mcp');
  private servers = new Map<string, MCPServerLog>();
  private activeExecutions = new Map<string, MCPToolExecutionLog>();
  private communicationLogs: MCPCommunicationLog[] = [];
  private healthHistory = new Map<string, MCPHealthMetrics[]>();
  
  // Performance tracking
  private systemMetrics = {
    totalToolExecutions: 0,
    successfulExecutions: 0,
    failedExecutions: 0,
    averageExecutionTime: 0,
    totalServers: 0,
    healthyServers: 0,
    totalCommunications: 0,
    communicationErrors: 0
  };
  
  // Anomaly detection
  private performanceBaselines = {
    maxExecutionTime: 30000, // 30 seconds
    maxResponseTime: 5000, // 5 seconds
    minAvailability: 0.95, // 95%
    maxErrorRate: 0.05 // 5%
  };
  
  constructor() {
    super();
    this.setupPeriodicHealthCheck();
    this.setupCommunicationLogCleanup();
  }
  
  /**
   * Log MCP server lifecycle events
   */
  logServerLifecycle(
    serverId: string,
    serverName: string,
    status: MCPServerLog['status'],
    metadata?: {
      command?: string;
      args?: string[];
      pid?: number;
      port?: number;
      startupTime?: number;
      error?: MCPServerLog['error'];
    }
  ): void {
    return traced('mcp_server_lifecycle', 'mcp', (spanId) => {
      const timestamp = performance.now();
      
      let serverLog = this.servers.get(serverId);
      if (!serverLog) {
        serverLog = {
          serverId,
          serverName,
          command: metadata?.command || '',
          args: metadata?.args || [],
          timestamp,
          status,
          metrics: {
            toolsDiscovered: 0,
            requestsServed: 0,
            errorsEncountered: 0,
            averageResponseTime: 0
          }
        };
        this.servers.set(serverId, serverLog);
      }
      
      // Update status and metadata
      serverLog.status = status;
      serverLog.timestamp = timestamp;
      
      if (metadata) {
        Object.assign(serverLog, metadata);
      }
      
      const trace = getTraceManager().getCurrentTrace();
      if (trace) {
        trace.addSpanMetadata(spanId, {
          serverId,
          serverName,
          status,
          command: serverLog.command,
          pid: serverLog.pid
        });
      }
      
      // Log based on status
      switch (status) {
        case 'starting':
          this.logger.info('MCP server starting', {
            serverId,
            serverName,
            command: serverLog.command,
            args: serverLog.args
          });
          break;
          
        case 'running':
          this.logger.info('MCP server running', {
            serverId,
            serverName,
            pid: serverLog.pid,
            startupTime: serverLog.startupTime
          });
          this.systemMetrics.totalServers++;
          this.systemMetrics.healthyServers++;
          break;
          
        case 'stopped':
          this.logger.info('MCP server stopped', {
            serverId,
            serverName,
            uptime: timestamp - serverLog.timestamp
          });
          this.systemMetrics.healthyServers = Math.max(0, this.systemMetrics.healthyServers - 1);
          break;
          
        case 'error':
          this.logger.error('MCP server error', {
            serverId,
            serverName,
            error: serverLog.error
          });
          this.systemMetrics.healthyServers = Math.max(0, this.systemMetrics.healthyServers - 1);
          break;
          
        case 'timeout':
          this.logger.warn('MCP server timeout', {
            serverId,
            serverName,
            lastHeartbeat: serverLog.lastHeartbeat
          });
          break;
      }
      
      this.emit('serverLifecycle', serverLog);
    });
  }
  
  /**
   * Log tool execution start
   */
  logToolExecutionStart(
    executionId: string,
    toolName: string,
    serverId: string,
    parameters: Record<string, any>,
    metadata: Partial<MCPToolExecutionLog['metadata']> = {}
  ): void {
    return traced('mcp_tool_execution_start', 'mcp', (spanId) => {
      const trace = getTraceManager().getCurrentTrace();
      const startTime = performance.now();
      
      const executionLog: MCPToolExecutionLog = {
        executionId,
        toolName,
        serverId,
        traceId: trace?.getTraceId(),
        spanId,
        startTime,
        status: 'executing',
        input: {
          parameters,
          parameterCount: Object.keys(parameters).length,
          inputSize: JSON.stringify(parameters).length
        },
        performance: {
          executionTime: 0,
          ioLatency: 0
        },
        metadata: {
          toolCategory: 'unknown',
          riskLevel: 'low',
          requiresConfirmation: false,
          affectsSystemState: false,
          ...metadata
        }
      };
      
      this.activeExecutions.set(executionId, executionLog);
      
      if (trace) {
        trace.addSpanMetadata(spanId, {
          toolName,
          serverId,
          parameterCount: executionLog.input.parameterCount,
          inputSize: executionLog.input.inputSize,
          metadata: executionLog.metadata
        });
      }
      
      this.logger.info('Tool execution started', {
        executionId,
        toolName,
        serverId,
        parameterCount: executionLog.input.parameterCount,
        inputSize: executionLog.input.inputSize,
        riskLevel: executionLog.metadata.riskLevel,
        traceId: trace?.getTraceId()
      });
      
      // Update server metrics
      const serverLog = this.servers.get(serverId);
      if (serverLog) {
        serverLog.metrics.requestsServed++;
      }
      
      this.systemMetrics.totalToolExecutions++;
    });
  }
  
  /**
   * Log tool execution completion
   */
  logToolExecutionComplete(
    executionId: string,
    status: MCPToolExecutionLog['status'],
    result?: any,
    error?: Error
  ): void {
    const executionLog = this.activeExecutions.get(executionId);
    if (!executionLog) {
      this.logger.warn('No active execution found for completion', { executionId });
      return;
    }
    
    return traced('mcp_tool_execution_complete', 'mcp', (spanId) => {
      const endTime = performance.now();
      const duration = endTime - executionLog.startTime;
      
      executionLog.endTime = endTime;
      executionLog.duration = duration;
      executionLog.status = status;
      executionLog.performance.executionTime = duration;
      
      if (result !== undefined) {
        executionLog.output = {
          result,
          outputSize: JSON.stringify(result).length,
          hasError: false
        };
      }
      
      if (error) {
        executionLog.error = {
          type: error.constructor.name,
          message: error.message,
          stack: error.stack,
          retryable: this.isRetryableError(error)
        };
        
        if (executionLog.output) {
          executionLog.output.hasError = true;
        }
      }
      
      // Detect performance anomalies
      this.detectExecutionAnomalies(executionLog);
      
      const trace = getTraceManager().getCurrentTrace();
      if (trace) {
        trace.addSpanMetadata(spanId, {
          status,
          duration,
          outputSize: executionLog.output?.outputSize,
          error: executionLog.error
        });
        
        // Update trace metrics
        trace.updateMetrics({
          toolExecutionTime: duration
        });
      }
      
      // Update metrics
      if (status === 'success') {
        this.systemMetrics.successfulExecutions++;
      } else {
        this.systemMetrics.failedExecutions++;
        
        // Update server error count
        const serverLog = this.servers.get(executionLog.serverId);
        if (serverLog) {
          serverLog.metrics.errorsEncountered++;
        }
      }
      
      this.systemMetrics.averageExecutionTime = 
        (this.systemMetrics.averageExecutionTime * (this.systemMetrics.totalToolExecutions - 1) + duration) /
        this.systemMetrics.totalToolExecutions;
      
      // Log based on status
      if (status === 'success') {
        this.logger.info('Tool execution completed successfully', {
          executionId,
          toolName: executionLog.toolName,
          serverId: executionLog.serverId,
          duration,
          outputSize: executionLog.output?.outputSize
        });
      } else {
        this.logger.error('Tool execution failed', {
          executionId,
          toolName: executionLog.toolName,
          serverId: executionLog.serverId,
          duration,
          status,
          error: executionLog.error
        }, error);
      }
      
      this.emit('toolExecutionComplete', executionLog);
      
      // Cleanup
      this.activeExecutions.delete(executionId);
    });
  }
  
  /**
   * Log MCP communication
   */
  logCommunication(
    messageId: string,
    serverId: string,
    direction: MCPCommunicationLog['direction'],
    messageType: MCPCommunicationLog['messageType'],
    method: string | undefined,
    messageSize: number,
    protocol: MCPCommunicationLog['protocol'] = 'stdio',
    latency?: number,
    error?: Error
  ): void {
    const timestamp = performance.now();
    
    const commLog: MCPCommunicationLog = {
      messageId,
      serverId,
      direction,
      messageType,
      method,
      timestamp,
      latency,
      messageSize,
      protocol,
      status: error ? 'error' : 'success',
      error: error ? {
        type: error.constructor.name,
        message: error.message
      } : undefined
    };
    
    this.communicationLogs.push(commLog);
    this.systemMetrics.totalCommunications++;
    
    if (error) {
      this.systemMetrics.communicationErrors++;
    }
    
    this.logger.trace('MCP communication', {
      messageId,
      serverId,
      direction,
      messageType,
      method,
      messageSize,
      protocol,
      latency,
      error: commLog.error
    });
    
    // Detect communication anomalies
    if (latency && latency > this.performanceBaselines.maxResponseTime) {
      this.logger.warn('Slow MCP communication detected', {
        messageId,
        serverId,
        latency,
        baseline: this.performanceBaselines.maxResponseTime,
        messageType,
        method
      });
    }
    
    this.emit('communication', commLog);
  }
  
  /**
   * Log server health metrics
   */
  logServerHealth(
    serverId: string,
    healthMetrics: Omit<MCPHealthMetrics, 'serverId' | 'timestamp'>
  ): void {
    const timestamp = performance.now();
    
    const healthLog: MCPHealthMetrics = {
      serverId,
      timestamp,
      ...healthMetrics
    };
    
    // Store health history
    if (!this.healthHistory.has(serverId)) {
      this.healthHistory.set(serverId, []);
    }
    
    const history = this.healthHistory.get(serverId)!;
    history.push(healthLog);
    
    // Keep only last 100 health checks
    if (history.length > 100) {
      history.shift();
    }
    
    this.logger.debug('MCP server health', {
      serverId,
      isHealthy: healthMetrics.isHealthy,
      availability: healthMetrics.availability,
      responseTime: healthMetrics.responseTime,
      errorRate: healthMetrics.errorRate,
      diagnostics: healthMetrics.diagnostics
    });
    
    // Detect health anomalies
    this.detectHealthAnomalies(healthLog);
    
    this.emit('serverHealth', healthLog);
  }
  
  /**
   * Detect execution anomalies
   */
  private detectExecutionAnomalies(executionLog: MCPToolExecutionLog): void {
    // Long execution time
    if (executionLog.duration && executionLog.duration > this.performanceBaselines.maxExecutionTime) {
      this.logger.warn('Long tool execution detected', {
        executionId: executionLog.executionId,
        toolName: executionLog.toolName,
        duration: executionLog.duration,
        baseline: this.performanceBaselines.maxExecutionTime,
        riskLevel: executionLog.metadata.riskLevel
      });
    }
    
    // High-risk tool execution
    if (executionLog.metadata.riskLevel === 'high' && executionLog.status === 'success') {
      this.logger.warn('High-risk tool execution completed', {
        executionId: executionLog.executionId,
        toolName: executionLog.toolName,
        affectsSystemState: executionLog.metadata.affectsSystemState,
        duration: executionLog.duration
      });
    }
    
    // Large output detection
    if (executionLog.output && executionLog.output.outputSize > 1000000) { // 1MB
      this.logger.warn('Large tool output detected', {
        executionId: executionLog.executionId,
        toolName: executionLog.toolName,
        outputSize: executionLog.output.outputSize,
        potentialMemoryIssue: true
      });
    }
  }
  
  /**
   * Detect health anomalies
   */
  private detectHealthAnomalies(healthLog: MCPHealthMetrics): void {
    // Low availability
    if (healthLog.availability < this.performanceBaselines.minAvailability) {
      this.logger.error('Low MCP server availability', {
        serverId: healthLog.serverId,
        availability: healthLog.availability,
        baseline: this.performanceBaselines.minAvailability,
        lastError: healthLog.lastError
      });
    }
    
    // High error rate
    if (healthLog.errorRate > this.performanceBaselines.maxErrorRate) {
      this.logger.error('High MCP server error rate', {
        serverId: healthLog.serverId,
        errorRate: healthLog.errorRate,
        baseline: this.performanceBaselines.maxErrorRate,
        diagnostics: healthLog.diagnostics
      });
    }
    
    // Server unresponsive
    if (!healthLog.diagnostics.stdioResponsive || !healthLog.diagnostics.processRunning) {
      this.logger.error('MCP server unresponsive', {
        serverId: healthLog.serverId,
        processRunning: healthLog.diagnostics.processRunning,
        stdioResponsive: healthLog.diagnostics.stdioResponsive,
        uptime: healthLog.diagnostics.uptime
      });
    }
  }
  
  /**
   * Check if error is retryable
   */
  private isRetryableError(error: Error): boolean {
    const retryablePatterns = [
      /timeout/i,
      /network/i,
      /connection/i,
      /temporary/i,
      /busy/i
    ];
    
    return retryablePatterns.some(pattern => 
      pattern.test(error.message) || pattern.test(error.name)
    );
  }
  
  /**
   * Setup periodic health check logging
   */
  private setupPeriodicHealthCheck(): void {
    setInterval(() => {
      this.logSystemMetrics();
    }, 30000); // Every 30 seconds
  }
  
  /**
   * Setup communication log cleanup
   */
  private setupCommunicationLogCleanup(): void {
    setInterval(() => {
      // Keep only last 1000 communication logs
      if (this.communicationLogs.length > 1000) {
        this.communicationLogs.splice(0, this.communicationLogs.length - 1000);
      }
    }, 60000); // Every minute
  }
  
  /**
   * Log system-wide MCP metrics
   */
  private logSystemMetrics(): void {
    const executionSuccessRate = this.systemMetrics.totalToolExecutions > 0
      ? this.systemMetrics.successfulExecutions / this.systemMetrics.totalToolExecutions
      : 0;
    
    const communicationErrorRate = this.systemMetrics.totalCommunications > 0
      ? this.systemMetrics.communicationErrors / this.systemMetrics.totalCommunications
      : 0;
    
    const serverHealthRate = this.systemMetrics.totalServers > 0
      ? this.systemMetrics.healthyServers / this.systemMetrics.totalServers
      : 0;
    
    this.logger.info('MCP system metrics', {
      totalServers: this.systemMetrics.totalServers,
      healthyServers: this.systemMetrics.healthyServers,
      serverHealthRate,
      totalToolExecutions: this.systemMetrics.totalToolExecutions,
      successfulExecutions: this.systemMetrics.successfulExecutions,
      failedExecutions: this.systemMetrics.failedExecutions,
      executionSuccessRate,
      averageExecutionTime: this.systemMetrics.averageExecutionTime,
      totalCommunications: this.systemMetrics.totalCommunications,
      communicationErrors: this.systemMetrics.communicationErrors,
      communicationErrorRate,
      activeExecutions: this.activeExecutions.size
    });
    
    // Update trace metrics
    const trace = getTraceManager().getCurrentTrace();
    if (trace) {
      trace.updateMetrics({
        toolExecutionTime: this.systemMetrics.averageExecutionTime
      });
    }
  }
  
  /**
   * Get server information
   */
  getServerInfo(serverId: string): MCPServerLog | undefined {
    return this.servers.get(serverId);
  }
  
  /**
   * Get all servers
   */
  getAllServers(): MCPServerLog[] {
    return Array.from(this.servers.values());
  }
  
  /**
   * Get active executions
   */
  getActiveExecutions(): MCPToolExecutionLog[] {
    return Array.from(this.activeExecutions.values());
  }
  
  /**
   * Get server health history
   */
  getServerHealthHistory(serverId: string): MCPHealthMetrics[] {
    return this.healthHistory.get(serverId) || [];
  }
  
  /**
   * Get system metrics
   */
  getSystemMetrics(): typeof this.systemMetrics & {
    executionSuccessRate: number;
    communicationErrorRate: number;
    serverHealthRate: number;
  } {
    const executionSuccessRate = this.systemMetrics.totalToolExecutions > 0
      ? this.systemMetrics.successfulExecutions / this.systemMetrics.totalToolExecutions
      : 0;
    
    const communicationErrorRate = this.systemMetrics.totalCommunications > 0
      ? this.systemMetrics.communicationErrors / this.systemMetrics.totalCommunications
      : 0;
    
    const serverHealthRate = this.systemMetrics.totalServers > 0
      ? this.systemMetrics.healthyServers / this.systemMetrics.totalServers
      : 0;
    
    return {
      ...this.systemMetrics,
      executionSuccessRate,
      communicationErrorRate,
      serverHealthRate
    };
  }
}

// Singleton instance
let mcpLoggerInstance: MCPLogger | null = null;

export function getMCPLogger(): MCPLogger {
  if (!mcpLoggerInstance) {
    mcpLoggerInstance = new MCPLogger();
  }
  return mcpLoggerInstance;
}

export function resetMCPLogger(): void {
  if (mcpLoggerInstance) {
    mcpLoggerInstance.removeAllListeners();
  }
  mcpLoggerInstance = null;
}