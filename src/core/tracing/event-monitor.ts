import { EventEmitter } from 'events';
import { performance } from 'perf_hooks';
import { createComponentLogger } from './enhanced-logger.js';
import { traced, getTraceManager } from './trace-context.js';

/**
 * Advanced event system monitoring for Smith CLI
 * Detects memory leaks, async coordination issues, and performance bottlenecks
 */

export interface EventListenerInfo {
  id: string;
  emitter: string;
  eventName: string;
  listenerFunction: string;
  registeredAt: number;
  callCount: number;
  lastCalled?: number;
  averageExecutionTime: number;
  totalExecutionTime: number;
  maxExecutionTime: number;
  minExecutionTime: number;
  errorCount: number;
  lastError?: {
    message: string;
    stack?: string;
    timestamp: number;
  };
  isAsync: boolean;
  memoryUsage?: number;
  source?: {
    file?: string;
    line?: number;
    column?: number;
  };
}

export interface AsyncOperationInfo {
  id: string;
  type: 'Promise' | 'setTimeout' | 'setInterval' | 'setImmediate' | 'EventEmitter' | 'Stream';
  startTime: number;
  endTime?: number;
  duration?: number;
  status: 'pending' | 'resolved' | 'rejected' | 'timeout' | 'cancelled';
  stackTrace?: string;
  memoryAllocated?: number;
  component: string;
  operation: string;
  error?: {
    type: string;
    message: string;
    stack?: string;
  };
}

export interface MemoryLeakIndicator {
  type: 'listener_leak' | 'promise_leak' | 'timer_leak' | 'reference_leak';
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  evidence: {
    count: number;
    growth: number;
    threshold: number;
    instances: string[];
  };
  timestamp: number;
  component?: string;
}

export interface EventCoordinationIssue {
  type: 'race_condition' | 'deadlock' | 'event_flood' | 'unhandled_event' | 'circular_dependency';
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  events: string[];
  components: string[];
  timestamp: number;
  stackTrace?: string;
}

export class EventSystemMonitor extends EventEmitter {
  private logger = createComponentLogger('global');
  private listeners = new Map<string, EventListenerInfo>();
  private asyncOperations = new Map<string, AsyncOperationInfo>();
  private emitterRegistry = new WeakMap<EventEmitter, string>();
  private componentListenerCounts = new Map<string, number>();
  private memoryLeakIndicators: MemoryLeakIndicator[] = [];
  private coordinationIssues: EventCoordinationIssue[] = [];
  
  // Monitoring state
  private monitoringActive = false;
  private checkInterval: NodeJS.Timeout | null = null;
  private lastMemoryCheck = 0;
  
  // Performance tracking
  private metrics = {
    totalListeners: 0,
    activeListeners: 0,
    totalAsyncOps: 0,
    pendingAsyncOps: 0,
    memoryLeaks: 0,
    coordinationIssues: 0,
    averageListenerExecutionTime: 0,
    maxConcurrentAsyncOps: 0
  };
  
  // Thresholds for leak detection
  private leakThresholds = {
    maxListenersPerEmitter: 50,
    maxListenersPerComponent: 100,
    maxPendingPromises: 1000,
    maxActiveTimers: 100,
    memoryGrowthThreshold: 50 * 1024 * 1024, // 50MB
    listenerGrowthRate: 10 // listeners per second
  };
  
  constructor() {
    super();
    this.setupGlobalEventMonitoring();
  }
  
  /**
   * Start monitoring the event system
   */
  startMonitoring(): void {
    if (this.monitoringActive) return;
    
    this.monitoringActive = true;
    this.lastMemoryCheck = performance.now();
    
    // Setup periodic checks
    this.checkInterval = setInterval(() => {
      this.performLeakDetection();
      this.detectCoordinationIssues();
      this.updateMetrics();
    }, 5000); // Every 5 seconds
    
    this.logger.info('Event system monitoring started', {
      thresholds: this.leakThresholds,
      checkInterval: 5000
    });
  }
  
  /**
   * Stop monitoring
   */
  stopMonitoring(): void {
    if (!this.monitoringActive) return;
    
    this.monitoringActive = false;
    
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }
    
    this.logger.info('Event system monitoring stopped', {
      finalMetrics: this.metrics,
      totalLeaksDetected: this.memoryLeakIndicators.length,
      totalCoordinationIssues: this.coordinationIssues.length
    });
  }
  
  /**
   * Register an EventEmitter for monitoring
   */
  registerEmitter(emitter: EventEmitter, name: string, component: string): void {
    this.emitterRegistry.set(emitter, name);
    
    // Wrap the original addListener/on methods
    this.wrapEmitterMethods(emitter, name, component);
    
    this.logger.debug('EventEmitter registered', {
      name,
      component,
      currentListenerCount: emitter.listenerCount('')
    });
  }
  
  /**
   * Monitor async operation
   */
  monitorAsyncOperation(
    id: string,
    type: AsyncOperationInfo['type'],
    component: string,
    operation: string,
    stackTrace?: string
  ): void {
    const asyncOp: AsyncOperationInfo = {
      id,
      type,
      startTime: performance.now(),
      status: 'pending',
      stackTrace,
      component,
      operation
    };
    
    this.asyncOperations.set(id, asyncOp);
    this.metrics.totalAsyncOps++;
    this.metrics.pendingAsyncOps++;
    
    // Update max concurrent operations
    this.metrics.maxConcurrentAsyncOps = Math.max(
      this.metrics.maxConcurrentAsyncOps,
      this.metrics.pendingAsyncOps
    );
    
    this.logger.trace('Async operation started', {
      id,
      type,
      component,
      operation,
      pendingOps: this.metrics.pendingAsyncOps
    });
  }
  
  /**
   * Complete async operation monitoring
   */
  completeAsyncOperation(
    id: string,
    status: AsyncOperationInfo['status'],
    error?: Error
  ): void {
    const asyncOp = this.asyncOperations.get(id);
    if (!asyncOp) return;
    
    asyncOp.endTime = performance.now();
    asyncOp.duration = asyncOp.endTime - asyncOp.startTime;
    asyncOp.status = status;
    
    if (error) {
      asyncOp.error = {
        type: error.constructor.name,
        message: error.message,
        stack: error.stack
      };
    }
    
    this.metrics.pendingAsyncOps = Math.max(0, this.metrics.pendingAsyncOps - 1);
    
    this.logger.trace('Async operation completed', {
      id,
      status,
      duration: asyncOp.duration,
      component: asyncOp.component,
      operation: asyncOp.operation,
      pendingOps: this.metrics.pendingAsyncOps
    });
    
    // Detect long-running operations
    if (asyncOp.duration && asyncOp.duration > 30000) { // 30 seconds
      this.logger.warn('Long-running async operation detected', {
        id,
        type: asyncOp.type,
        component: asyncOp.component,
        operation: asyncOp.operation,
        duration: asyncOp.duration,
        stackTrace: asyncOp.stackTrace
      });
    }
    
    // Cleanup completed operations after a delay
    setTimeout(() => {
      this.asyncOperations.delete(id);
    }, 60000); // Keep for 1 minute for analysis
  }
  
  /**
   * Wrap EventEmitter methods to monitor listener registration
   */
  private wrapEmitterMethods(emitter: EventEmitter, name: string, component: string): void {
    const originalOn = emitter.on.bind(emitter);
    const originalAddListener = emitter.addListener.bind(emitter);
    const originalRemoveListener = emitter.removeListener.bind(emitter);
    const originalRemoveAllListeners = emitter.removeAllListeners.bind(emitter);
    
    // Wrap on/addListener
    const wrapAddListener = (method: typeof originalOn) => {
      return (event: string | symbol, listener: (...args: any[]) => void) => {
        const listenerId = this.generateListenerId(name, event.toString(), listener);
        
        // Create listener info
        const listenerInfo: EventListenerInfo = {
          id: listenerId,
          emitter: name,
          eventName: event.toString(),
          listenerFunction: listener.name || 'anonymous',
          registeredAt: performance.now(),
          callCount: 0,
          averageExecutionTime: 0,
          totalExecutionTime: 0,
          maxExecutionTime: 0,
          minExecutionTime: Infinity,
          errorCount: 0,
          isAsync: this.isAsyncFunction(listener)
        };
        
        this.listeners.set(listenerId, listenerInfo);
        this.metrics.totalListeners++;
        this.metrics.activeListeners++;
        
        // Update component counter
        const componentCount = this.componentListenerCounts.get(component) || 0;
        this.componentListenerCounts.set(component, componentCount + 1);
        
        // Wrap the listener to monitor execution
        const wrappedListener = this.wrapListener(listenerInfo, listener);
        
        this.logger.trace('Event listener registered', {
          listenerId,
          emitter: name,
          component,
          event: event.toString(),
          function: listenerInfo.listenerFunction,
          isAsync: listenerInfo.isAsync,
          totalListeners: this.metrics.activeListeners
        });
        
        return method(event, wrappedListener);
      };
    };
    
    // Wrap removeListener
    const wrapRemoveListener = (method: typeof originalRemoveListener) => {
      return (event: string | symbol, listener: (...args: any[]) => void) => {
        // Find and remove listener info
        for (const [id, info] of this.listeners.entries()) {
          if (info.emitter === name && info.eventName === event.toString()) {
            this.listeners.delete(id);
            this.metrics.activeListeners = Math.max(0, this.metrics.activeListeners - 1);
            
            const componentCount = this.componentListenerCounts.get(component) || 0;
            this.componentListenerCounts.set(component, Math.max(0, componentCount - 1));
            
            this.logger.trace('Event listener removed', {
              listenerId: id,
              emitter: name,
              event: event.toString(),
              callCount: info.callCount,
              totalExecutionTime: info.totalExecutionTime
            });
            break;
          }
        }
        
        return method(event, listener);
      };
    };
    
    // Replace methods
    emitter.on = wrapAddListener(originalOn);
    emitter.addListener = wrapAddListener(originalAddListener);
    emitter.removeListener = wrapRemoveListener(originalRemoveListener);
    
    // Wrap removeAllListeners
    emitter.removeAllListeners = (event?: string | symbol) => {
      if (event) {
        // Remove specific event listeners
        for (const [id, info] of this.listeners.entries()) {
          if (info.emitter === name && info.eventName === event.toString()) {
            this.listeners.delete(id);
            this.metrics.activeListeners = Math.max(0, this.metrics.activeListeners - 1);
          }
        }
      } else {
        // Remove all listeners for this emitter
        for (const [id, info] of this.listeners.entries()) {
          if (info.emitter === name) {
            this.listeners.delete(id);
            this.metrics.activeListeners = Math.max(0, this.metrics.activeListeners - 1);
          }
        }
      }
      
      return originalRemoveAllListeners(event);
    };
  }
  
  /**
   * Wrap listener function to monitor execution
   */
  private wrapListener(
    listenerInfo: EventListenerInfo,
    originalListener: (...args: any[]) => void
  ): (...args: any[]) => void {
    return (...args: any[]) => {
      const startTime = performance.now();
      listenerInfo.callCount++;
      listenerInfo.lastCalled = startTime;
      
      try {
        const result = originalListener.apply(this, args);
        
        // Handle async listeners
        if (result instanceof Promise) {
          return result
            .then(value => {
              this.recordListenerExecution(listenerInfo, startTime, false);
              return value;
            })
            .catch(error => {
              this.recordListenerExecution(listenerInfo, startTime, true, error);
              throw error;
            });
        } else {
          this.recordListenerExecution(listenerInfo, startTime, false);
          return result;
        }
      } catch (error) {
        this.recordListenerExecution(listenerInfo, startTime, true, error);
        throw error;
      }
    };
  }
  
  /**
   * Record listener execution metrics
   */
  private recordListenerExecution(
    listenerInfo: EventListenerInfo,
    startTime: number,
    hasError: boolean,
    error?: any
  ): void {
    const duration = performance.now() - startTime;
    
    listenerInfo.totalExecutionTime += duration;
    listenerInfo.averageExecutionTime = listenerInfo.totalExecutionTime / listenerInfo.callCount;
    listenerInfo.maxExecutionTime = Math.max(listenerInfo.maxExecutionTime, duration);
    listenerInfo.minExecutionTime = Math.min(listenerInfo.minExecutionTime, duration);
    
    if (hasError) {
      listenerInfo.errorCount++;
      listenerInfo.lastError = {
        message: error?.message || 'Unknown error',
        stack: error?.stack,
        timestamp: performance.now()
      };
      
      this.logger.warn('Event listener error', {
        listenerId: listenerInfo.id,
        emitter: listenerInfo.emitter,
        event: listenerInfo.eventName,
        error: listenerInfo.lastError,
        duration
      });
    }
    
    // Detect slow listeners
    if (duration > 100) { // 100ms threshold
      this.logger.warn('Slow event listener detected', {
        listenerId: listenerInfo.id,
        emitter: listenerInfo.emitter,
        event: listenerInfo.eventName,
        function: listenerInfo.listenerFunction,
        duration,
        averageTime: listenerInfo.averageExecutionTime
      });
    }
  }
  
  /**
   * Perform memory leak detection
   */
  private performLeakDetection(): void {
    const now = performance.now();
    const memoryUsage = process.memoryUsage();
    
    // Check for listener leaks
    this.detectListenerLeaks();
    
    // Check for async operation leaks
    this.detectAsyncLeaks();
    
    // Check for memory growth
    this.detectMemoryGrowth(memoryUsage);
    
    this.lastMemoryCheck = now;
  }
  
  /**
   * Detect listener leaks
   */
  private detectListenerLeaks(): void {
    // Check listener count per component
    for (const [component, count] of this.componentListenerCounts.entries()) {
      if (count > this.leakThresholds.maxListenersPerComponent) {
        const leak: MemoryLeakIndicator = {
          type: 'listener_leak',
          severity: count > this.leakThresholds.maxListenersPerComponent * 2 ? 'critical' : 'high',
          description: `Component ${component} has ${count} listeners, exceeding threshold of ${this.leakThresholds.maxListenersPerComponent}`,
          evidence: {
            count,
            growth: count - this.leakThresholds.maxListenersPerComponent,
            threshold: this.leakThresholds.maxListenersPerComponent,
            instances: Array.from(this.listeners.values())
              .filter(l => l.emitter.includes(component))
              .map(l => `${l.emitter}:${l.eventName}`)
          },
          timestamp: performance.now(),
          component
        };
        
        this.memoryLeakIndicators.push(leak);
        this.metrics.memoryLeaks++;
        
        this.logger.error('Listener leak detected', leak);
        this.emit('memoryLeak', leak);
      }
    }
  }
  
  /**
   * Detect async operation leaks
   */
  private detectAsyncLeaks(): void {
    const pendingPromises = Array.from(this.asyncOperations.values())
      .filter(op => op.status === 'pending' && op.type === 'Promise');
    
    if (pendingPromises.length > this.leakThresholds.maxPendingPromises) {
      const leak: MemoryLeakIndicator = {
        type: 'promise_leak',
        severity: pendingPromises.length > this.leakThresholds.maxPendingPromises * 2 ? 'critical' : 'high',
        description: `${pendingPromises.length} pending promises detected, exceeding threshold of ${this.leakThresholds.maxPendingPromises}`,
        evidence: {
          count: pendingPromises.length,
          growth: pendingPromises.length - this.leakThresholds.maxPendingPromises,
          threshold: this.leakThresholds.maxPendingPromises,
          instances: pendingPromises.map(p => `${p.component}:${p.operation}`)
        },
        timestamp: performance.now()
      };
      
      this.memoryLeakIndicators.push(leak);
      this.metrics.memoryLeaks++;
      
      this.logger.error('Promise leak detected', leak);
      this.emit('memoryLeak', leak);
    }
  }
  
  /**
   * Detect memory growth issues
   */
  private detectMemoryGrowth(currentMemory: NodeJS.MemoryUsage): void {
    // This would need baseline memory measurements to be effective
    // For now, just log current memory usage
    this.logger.debug('Memory usage', {
      heapUsed: currentMemory.heapUsed,
      heapTotal: currentMemory.heapTotal,
      external: currentMemory.external,
      rss: currentMemory.rss
    });
  }
  
  /**
   * Detect coordination issues
   */
  private detectCoordinationIssues(): void {
    // Check for event flooding
    this.detectEventFlooding();
    
    // Check for unhandled events
    this.detectUnhandledEvents();
  }
  
  /**
   * Detect event flooding
   */
  private detectEventFlooding(): void {
    const highFrequencyListeners = Array.from(this.listeners.values())
      .filter(l => {
        const timeSinceRegistration = performance.now() - l.registeredAt;
        const callRate = l.callCount / (timeSinceRegistration / 1000);
        return callRate > 100; // More than 100 calls per second
      });
    
    if (highFrequencyListeners.length > 0) {
      const issue: EventCoordinationIssue = {
        type: 'event_flood',
        severity: 'high',
        description: `${highFrequencyListeners.length} listeners experiencing high event frequency`,
        events: highFrequencyListeners.map(l => `${l.emitter}:${l.eventName}`),
        components: [...new Set(highFrequencyListeners.map(l => l.emitter))],
        timestamp: performance.now()
      };
      
      this.coordinationIssues.push(issue);
      this.metrics.coordinationIssues++;
      
      this.logger.warn('Event flooding detected', issue);
      this.emit('coordinationIssue', issue);
    }
  }
  
  /**
   * Detect unhandled events
   */
  private detectUnhandledEvents(): void {
    // This would require hooking into EventEmitter's emit method
    // For now, we'll monitor error events specifically
    process.on('uncaughtException', (error) => {
      this.logger.error('Uncaught exception detected', {
        error: error.message,
        stack: error.stack,
        activeListeners: this.metrics.activeListeners,
        pendingAsyncOps: this.metrics.pendingAsyncOps
      });
    });
    
    process.on('unhandledRejection', (reason) => {
      this.logger.error('Unhandled promise rejection detected', {
        reason: reason instanceof Error ? reason.message : String(reason),
        stack: reason instanceof Error ? reason.stack : undefined,
        activeListeners: this.metrics.activeListeners,
        pendingAsyncOps: this.metrics.pendingAsyncOps
      });
    });
  }
  
  /**
   * Setup global event monitoring
   */
  private setupGlobalEventMonitoring(): void {
    // Monitor process events
    this.registerEmitter(process as any, 'process', 'global');
    
    // Monitor global error events
    process.on('warning', (warning) => {
      this.logger.warn('Process warning', {
        name: warning.name,
        message: warning.message,
        stack: warning.stack
      });
    });
  }
  
  /**
   * Update metrics
   */
  private updateMetrics(): void {
    this.metrics.activeListeners = this.listeners.size;
    this.metrics.pendingAsyncOps = Array.from(this.asyncOperations.values())
      .filter(op => op.status === 'pending').length;
    
    const avgExecutionTime = Array.from(this.listeners.values())
      .filter(l => l.callCount > 0)
      .reduce((sum, l) => sum + l.averageExecutionTime, 0) / this.listeners.size;
    
    this.metrics.averageListenerExecutionTime = avgExecutionTime || 0;
  }
  
  /**
   * Utility functions
   */
  private generateListenerId(emitter: string, event: string, listener: Function): string {
    return `${emitter}:${event}:${listener.name || 'anon'}:${Date.now()}`;
  }
  
  private isAsyncFunction(fn: Function): boolean {
    return fn.constructor.name === 'AsyncFunction' || 
           fn.toString().includes('async ') || 
           fn.toString().includes('await ');
  }
  
  /**
   * Get monitoring statistics
   */
  getStatistics(): {
    metrics: typeof this.metrics;
    listeners: EventListenerInfo[];
    asyncOperations: AsyncOperationInfo[];
    memoryLeaks: MemoryLeakIndicator[];
    coordinationIssues: EventCoordinationIssue[];
  } {
    return {
      metrics: { ...this.metrics },
      listeners: Array.from(this.listeners.values()),
      asyncOperations: Array.from(this.asyncOperations.values()),
      memoryLeaks: [...this.memoryLeakIndicators],
      coordinationIssues: [...this.coordinationIssues]
    };
  }
  
  /**
   * Reset monitoring data
   */
  reset(): void {
    this.listeners.clear();
    this.asyncOperations.clear();
    this.componentListenerCounts.clear();
    this.memoryLeakIndicators = [];
    this.coordinationIssues = [];
    
    this.metrics = {
      totalListeners: 0,
      activeListeners: 0,
      totalAsyncOps: 0,
      pendingAsyncOps: 0,
      memoryLeaks: 0,
      coordinationIssues: 0,
      averageListenerExecutionTime: 0,
      maxConcurrentAsyncOps: 0
    };
    
    this.logger.info('Event system monitor reset');
  }
}

// Singleton instance
let eventMonitorInstance: EventSystemMonitor | null = null;

export function getEventSystemMonitor(): EventSystemMonitor {
  if (!eventMonitorInstance) {
    eventMonitorInstance = new EventSystemMonitor();
  }
  return eventMonitorInstance;
}

export function resetEventSystemMonitor(): void {
  if (eventMonitorInstance) {
    eventMonitorInstance.stopMonitoring();
    eventMonitorInstance.removeAllListeners();
  }
  eventMonitorInstance = null;
}