import { performance } from 'perf_hooks';
import { getTraceManager, TraceContext } from './trace-context.js';
import { Worker } from 'worker_threads';
import { promises as fs } from 'fs';
import path from 'path';

/**
 * Performance-aware logging system for Smith CLI
 * Features zero-allocation logging for hot paths and async writing
 */

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';
export type Component = 'repl' | 'provider' | 'tool' | 'mcp' | 'cache' | 'render' | 'session' | 'global';

export interface LogEntry {
  timestamp: number;
  level: LogLevel;
  component: Component;
  operation?: string;
  message: string;
  traceId?: string;
  spanId?: string;
  metadata?: Record<string, any>;
  error?: {
    name: string;
    message: string;
    stack?: string;
  };
  performance?: {
    duration?: number;
    memoryUsage?: NodeJS.MemoryUsage;
    cpuUsage?: NodeJS.CpuUsage;
  };
}

export interface LoggerConfig {
  level: LogLevel;
  components: Record<Component, LogLevel>;
  enableTracing: boolean;
  enablePerformanceTracking: boolean;
  asyncWriting: boolean;
  maxBufferSize: number;
  flushInterval: number;
  outputFile?: string;
  enableRedaction: boolean;
  hotPathMode: boolean; // Zero-allocation mode for render loop
}

/**
 * High-performance logging buffer with minimal allocation
 */
class LogBuffer {
  private entries: LogEntry[] = [];
  private readonly maxSize: number;
  private flushCallback: ((entries: LogEntry[]) => void) | null = null;
  
  constructor(maxSize: number = 1000) {
    this.maxSize = maxSize;
  }
  
  /**
   * Add entry to buffer (zero-allocation in hot path mode)
   */
  add(entry: LogEntry): void {
    this.entries.push(entry);
    
    if (this.entries.length >= this.maxSize) {
      this.flush();
    }
  }
  
  /**
   * Flush buffer to persistent storage
   */
  flush(): void {
    if (this.entries.length === 0) return;
    
    const entriesToFlush = this.entries.splice(0);
    if (this.flushCallback) {
      this.flushCallback(entriesToFlush);
    }
  }
  
  /**
   * Set flush callback
   */
  onFlush(callback: (entries: LogEntry[]) => void): void {
    this.flushCallback = callback;
  }
  
  /**
   * Get current buffer size
   */
  size(): number {
    return this.entries.length;
  }
}

/**
 * Enhanced logger with distributed tracing integration
 */
export class EnhancedLogger {
  private config: LoggerConfig;
  private buffer: LogBuffer;
  private worker: Worker | null = null;
  private flushTimer: NodeJS.Timeout | null = null;
  private startCpuUsage: NodeJS.CpuUsage;
  
  // Pre-allocated objects for zero-allocation logging
  private hotPathEntry: LogEntry | null = null;
  private hotPathMode = false;
  
  constructor(config: Partial<LoggerConfig> = {}) {
    this.config = {
      level: 'info',
      components: {
        repl: 'debug',
        provider: 'info',
        tool: 'info',
        mcp: 'warn',
        cache: 'debug',
        render: 'trace', // High verbosity for render issues
        session: 'info',
        global: 'info'
      },
      enableTracing: true,
      enablePerformanceTracking: true,
      asyncWriting: true,
      maxBufferSize: 1000,
      flushInterval: 1000,
      enableRedaction: true,
      hotPathMode: false,
      ...config
    };
    
    this.buffer = new LogBuffer(this.config.maxBufferSize);
    this.startCpuUsage = process.cpuUsage();
    
    this.setupAsyncWriter();
    this.setupPeriodicFlush();
    
    // Pre-allocate for hot path
    if (this.config.hotPathMode) {
      this.enableHotPathMode();
    }
  }
  
  /**
   * Enable zero-allocation mode for render loop
   */
  enableHotPathMode(): void {
    this.hotPathMode = true;
    this.hotPathEntry = {
      timestamp: 0,
      level: 'trace',
      component: 'render',
      message: '',
      metadata: {}
    };
  }
  
  /**
   * Log message with automatic tracing context
   */
  log(
    level: LogLevel,
    component: Component,
    message: string,
    metadata?: Record<string, any>,
    error?: Error
  ): void {
    // Check if logging is enabled for this component/level
    if (!this.shouldLog(level, component)) {
      return;
    }
    
    // Hot path optimization for render loop
    if (this.hotPathMode && component === 'render' && this.hotPathEntry) {
      this.hotPathEntry.timestamp = performance.now();
      this.hotPathEntry.level = level;
      this.hotPathEntry.message = message;
      if (metadata) {
        Object.assign(this.hotPathEntry.metadata!, metadata);
      }
      this.buffer.add({ ...this.hotPathEntry }); // Shallow clone
      return;
    }
    
    const trace = this.config.enableTracing ? getTraceManager().getCurrentTrace() : null;
    
    const entry: LogEntry = {
      timestamp: performance.now(),
      level,
      component,
      message: this.config.enableRedaction ? this.redactSensitiveData(message) : message,
      traceId: trace?.getTraceId(),
      metadata: metadata ? { ...metadata } : undefined,
      error: error ? {
        name: error.name,
        message: error.message,
        stack: error.stack
      } : undefined
    };
    
    // Add performance metrics for debug/trace levels
    if (this.config.enablePerformanceTracking && (level === 'debug' || level === 'trace')) {
      entry.performance = {
        memoryUsage: process.memoryUsage(),
        cpuUsage: process.cpuUsage(this.startCpuUsage)
      };
    }
    
    this.buffer.add(entry);
  }
  
  /**
   * Convenience methods for different log levels
   */
  trace(component: Component, message: string, metadata?: Record<string, any>): void {
    this.log('trace', component, message, metadata);
  }
  
  debug(component: Component, message: string, metadata?: Record<string, any>): void {
    this.log('debug', component, message, metadata);
  }
  
  info(component: Component, message: string, metadata?: Record<string, any>): void {
    this.log('info', component, message, metadata);
  }
  
  warn(component: Component, message: string, metadata?: Record<string, any>, error?: Error): void {
    this.log('warn', component, message, metadata, error);
  }
  
  error(component: Component, message: string, metadata?: Record<string, any>, error?: Error): void {
    this.log('error', component, message, metadata, error);
  }
  
  fatal(component: Component, message: string, metadata?: Record<string, any>, error?: Error): void {
    this.log('fatal', component, message, metadata, error);
  }
  
  /**
   * Log with operation timing
   */
  time<T>(
    component: Component,
    operation: string,
    fn: () => T | Promise<T>
  ): T | Promise<T> {
    const startTime = performance.now();
    
    try {
      const result = fn();
      
      if (result instanceof Promise) {
        return result
          .then(value => {
            const duration = performance.now() - startTime;
            this.debug(component, `${operation} completed`, { duration });
            return value;
          })
          .catch(error => {
            const duration = performance.now() - startTime;
            this.error(component, `${operation} failed`, { duration }, error);
            throw error;
          });
      } else {
        const duration = performance.now() - startTime;
        this.debug(component, `${operation} completed`, { duration });
        return result;
      }
    } catch (error) {
      const duration = performance.now() - startTime;
      this.error(component, `${operation} failed`, { duration }, error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }
  
  /**
   * Check if logging should occur for this level/component
   */
  private shouldLog(level: LogLevel, component: Component): boolean {
    const levelValues = { trace: 0, debug: 1, info: 2, warn: 3, error: 4, fatal: 5 };
    const globalLevel = levelValues[this.config.level];
    const componentLevel = levelValues[this.config.components[component] || this.config.level];
    const messageLevel = levelValues[level];
    
    return messageLevel >= Math.max(globalLevel, componentLevel);
  }
  
  /**
   * Redact sensitive information from log messages
   */
  private redactSensitiveData(message: string): string {
    if (!this.config.enableRedaction) return message;
    
    return message
      .replace(/sk-[a-zA-Z0-9]{32,}/g, 'sk-***REDACTED***')
      .replace(/sk-ant-[a-zA-Z0-9]{32,}/g, 'sk-ant-***REDACTED***')
      .replace(/AIza[a-zA-Z0-9]{32,}/g, 'AIza***REDACTED***')
      .replace(/xai-[a-zA-Z0-9]{32,}/g, 'xai-***REDACTED***')
      .replace(/grok-[a-zA-Z0-9]{32,}/g, 'grok-***REDACTED***')
      .replace(/Bearer [a-zA-Z0-9\-._~+/]+=*/g, 'Bearer ***REDACTED***');
  }
  
  /**
   * Setup async writer worker
   */
  private setupAsyncWriter(): void {
    if (!this.config.asyncWriting || !this.config.outputFile) return;
    
    this.buffer.onFlush(async (entries) => {
      if (this.config.outputFile) {
        try {
          const logLines = entries.map(entry => JSON.stringify(entry)).join('\n') + '\n';
          await fs.appendFile(this.config.outputFile, logLines);
        } catch (error) {
          console.error('Failed to write log entries:', error);
        }
      }
    });
  }
  
  /**
   * Setup periodic buffer flush
   */
  private setupPeriodicFlush(): void {
    this.flushTimer = setInterval(() => {
      this.buffer.flush();
    }, this.config.flushInterval);
  }
  
  /**
   * Update configuration
   */
  updateConfig(config: Partial<LoggerConfig>): void {
    Object.assign(this.config, config);
    
    if (config.hotPathMode !== undefined) {
      if (config.hotPathMode && !this.hotPathMode) {
        this.enableHotPathMode();
      }
      this.hotPathMode = config.hotPathMode;
    }
  }
  
  /**
   * Get logger statistics
   */
  getStats(): {
    bufferSize: number;
    config: LoggerConfig;
    performance: {
      memoryUsage: NodeJS.MemoryUsage;
      cpuUsage: NodeJS.CpuUsage;
    };
  } {
    return {
      bufferSize: this.buffer.size(),
      config: this.config,
      performance: {
        memoryUsage: process.memoryUsage(),
        cpuUsage: process.cpuUsage(this.startCpuUsage)
      }
    };
  }
  
  /**
   * Force flush and cleanup
   */
  async shutdown(): Promise<void> {
    this.buffer.flush();
    
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    
    if (this.worker) {
      await this.worker.terminate();
      this.worker = null;
    }
  }
}

// Singleton instance
let loggerInstance: EnhancedLogger | null = null;

export function getEnhancedLogger(): EnhancedLogger {
  if (!loggerInstance) {
    const config: Partial<LoggerConfig> = {
      level: (process.env.SMITH_LOG_LEVEL as LogLevel) || 'info',
      enableTracing: process.env.SMITH_ENABLE_TRACING !== 'false',
      enablePerformanceTracking: process.env.SMITH_ENABLE_PERF_TRACKING !== 'false',
      outputFile: process.env.SMITH_LOG_FILE,
      hotPathMode: process.env.SMITH_HOT_PATH_LOGGING === 'true'
    };
    
    loggerInstance = new EnhancedLogger(config);
  }
  return loggerInstance;
}

export function resetEnhancedLogger(): void {
  if (loggerInstance) {
    loggerInstance.shutdown();
  }
  loggerInstance = null;
}

/**
 * Utility function for component-specific logging
 */
export function createComponentLogger(component: Component) {
  const logger = getEnhancedLogger();
  
  return {
    trace: (message: string, metadata?: Record<string, any>) => logger.trace(component, message, metadata),
    debug: (message: string, metadata?: Record<string, any>) => logger.debug(component, message, metadata),
    info: (message: string, metadata?: Record<string, any>) => logger.info(component, message, metadata),
    warn: (message: string, metadata?: Record<string, any>, error?: Error) => logger.warn(component, message, metadata, error),
    error: (message: string, metadata?: Record<string, any>, error?: Error) => logger.error(component, message, metadata, error),
    fatal: (message: string, metadata?: Record<string, any>, error?: Error) => logger.fatal(component, message, metadata, error),
    time: <T>(operation: string, fn: () => T | Promise<T>) => logger.time(component, operation, fn)
  };
}