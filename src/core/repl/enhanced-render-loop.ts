import { EventEmitter } from 'events';
import { performance } from 'perf_hooks';
import { createComponentLogger } from '../tracing/enhanced-logger.js';
import { traced, getTraceManager } from '../tracing/trace-context.js';
import { getRenderCache } from './render-cache.js';

/**
 * Enhanced render loop with comprehensive logging and tracing
 * Instruments frame timing, cache performance, and rendering pipeline
 */

export interface RenderFrame {
  timestamp: number;
  deltaTime: number;
  frameNumber: number;
  skipped: boolean;
}

export interface RenderStats {
  fps: number;
  frameTime: number;
  droppedFrames: number;
  totalFrames: number;
  cpuTime: number;
  cacheStats: any;
}

export interface RenderMetrics {
  frameProcessingTime: number;
  renderOperationTime: number;
  cacheHitRate: number;
  dirtyRegionCount: number;
  queuedOperations: number;
  memoryUsage: number;
  budgetUtilization: number;
}

export class EnhancedRenderLoop extends EventEmitter {
  private running = false;
  private frameNumber = 0;
  private lastFrameTime = 0;
  private targetFPS = 60;
  private frameInterval = 1000 / this.targetFPS;
  private frameTimer: NodeJS.Timeout | null = null;
  
  // Performance tracking
  private frameTimings: number[] = [];
  private droppedFrames = 0;
  private cpuTime = 0;
  
  // Dirty flag system
  private isDirty = false;
  private dirtyRegions = new Set<string>();
  
  // Frame budget management
  private frameBudget = 16; // milliseconds
  private renderQueue: Array<() => void> = [];
  
  // Logging and tracing
  private logger = createComponentLogger('render');
  private renderCache = getRenderCache();
  
  // Enhanced metrics tracking
  private metrics: RenderMetrics = {
    frameProcessingTime: 0,
    renderOperationTime: 0,
    cacheHitRate: 0,
    dirtyRegionCount: 0,
    queuedOperations: 0,
    memoryUsage: 0,
    budgetUtilization: 0
  };
  
  // Anomaly detection
  private performanceBaseline = {
    avgFrameTime: 16.67,
    avgCacheHitRate: 95,
    avgRenderTime: 5
  };
  
  constructor(targetFPS: number = 60) {
    super();
    this.targetFPS = targetFPS;
    this.frameInterval = 1000 / targetFPS;
    this.frameBudget = Math.floor(this.frameInterval * 0.95);
    
    this.logger.info('RenderLoop initialized', {
      targetFPS,
      frameInterval: this.frameInterval,
      frameBudget: this.frameBudget
    });
  }
  
  /**
   * Start the render loop with tracing
   */
  start(): void {
    if (this.running) {
      this.logger.warn('RenderLoop already running');
      return;
    }
    
    return this.logger.time('start', () => traced(
      'render_loop_start',
      'render',
      (spanId) => {
        this.running = true;
        this.lastFrameTime = performance.now();
        
        const trace = getTraceManager().getCurrentTrace();
        if (trace) {
          trace.addSpanMetadata(spanId, {
            targetFPS: this.targetFPS,
            frameInterval: this.frameInterval,
            frameBudget: this.frameBudget
          });
        }
        
        this.logger.info('RenderLoop started', {
          targetFPS: this.targetFPS,
          traceId: trace?.getTraceId()
        });
        
        this.scheduleNextFrame();
      }
    ));
  }
  
  /**
   * Stop the render loop with cleanup logging
   */
  stop(): void {
    return this.logger.time('stop', () => traced(
      'render_loop_stop',
      'render',
      (spanId) => {
        if (!this.running) {
          this.logger.warn('RenderLoop not running');
          return;
        }
        
        this.running = false;
        if (this.frameTimer) {
          clearTimeout(this.frameTimer);
          this.frameTimer = null;
        }
        
        const finalStats = this.getStats();
        const trace = getTraceManager().getCurrentTrace();
        
        if (trace) {
          trace.addSpanMetadata(spanId, {
            finalStats,
            totalFrames: this.frameNumber,
            totalDroppedFrames: this.droppedFrames
          });
        }
        
        this.logger.info('RenderLoop stopped', {
          finalStats,
          traceId: trace?.getTraceId()
        });
      }
    ));
  }
  
  /**
   * Mark the UI as needing a redraw with logging
   */
  markDirty(region?: string): void {
    this.isDirty = true;
    if (region) {
      this.dirtyRegions.add(region);
    }
    
    this.metrics.dirtyRegionCount = this.dirtyRegions.size;
    
    this.logger.trace('UI marked dirty', {
      region,
      totalDirtyRegions: this.dirtyRegions.size,
      isDirty: this.isDirty
    });
  }
  
  /**
   * Queue a render operation with logging
   */
  queueRender(operation: () => void): void {
    this.renderQueue.push(operation);
    this.markDirty();
    
    this.metrics.queuedOperations = this.renderQueue.length;
    
    this.logger.trace('Render operation queued', {
      queueLength: this.renderQueue.length,
      operation: operation.name || 'anonymous'
    });
    
    // Warn if queue is getting too large
    if (this.renderQueue.length > 100) {
      this.logger.warn('Render queue is getting large', {
        queueLength: this.renderQueue.length,
        potentialMemoryLeak: true
      });
    }
  }
  
  /**
   * The main frame processing function with comprehensive logging
   */
  private processFrame(): void {
    if (!this.running) return;
    
    const frameStart = performance.now();
    const deltaTime = frameStart - this.lastFrameTime;
    
    return traced('process_frame', 'render', (spanId) => {
      // Skip frame if we're running behind
      const skipFrame = deltaTime > this.frameInterval * 2;
      if (skipFrame) {
        this.droppedFrames++;
        this.logger.warn('Frame dropped due to timing', {
          deltaTime,
          frameInterval: this.frameInterval,
          threshold: this.frameInterval * 2,
          frameNumber: this.frameNumber,
          totalDroppedFrames: this.droppedFrames
        });
      }
      
      const frame: RenderFrame = {
        timestamp: frameStart,
        deltaTime,
        frameNumber: this.frameNumber++,
        skipped: skipFrame
      };
      
      const trace = getTraceManager().getCurrentTrace();
      if (trace) {
        trace.addSpanMetadata(spanId, {
          frameNumber: frame.frameNumber,
          deltaTime: frame.deltaTime,
          skipped: frame.skipped,
          queueLength: this.renderQueue.length,
          dirtyRegions: Array.from(this.dirtyRegions)
        });
      }
      
      // Only render if dirty and not skipping
      if (this.isDirty && !skipFrame) {
        const renderStart = performance.now();
        this.render(frame);
        this.metrics.renderOperationTime = performance.now() - renderStart;
        
        this.logger.trace('Frame rendered', {
          frameNumber: frame.frameNumber,
          renderTime: this.metrics.renderOperationTime,
          dirtyRegions: Array.from(this.dirtyRegions)
        });
      }
      
      // Process queued operations within budget
      const budgetStart = performance.now();
      let operationsProcessed = 0;
      
      while (this.renderQueue.length > 0) {
        const budgetUsed = performance.now() - budgetStart;
        const budgetRemaining = this.frameBudget * 0.5 - budgetUsed;
        
        if (budgetRemaining <= 0) {
          this.logger.trace('Budget exhausted, deferring operations', {
            budgetUsed,
            budgetRemaining,
            operationsRemaining: this.renderQueue.length
          });
          break;
        }
        
        const operation = this.renderQueue.shift();
        if (operation) {
          try {
            const opStart = performance.now();
            operation();
            const opTime = performance.now() - opStart;
            operationsProcessed++;
            
            this.logger.trace('Render operation completed', {
              operationTime: opTime,
              operationsProcessed,
              operationsRemaining: this.renderQueue.length
            });
          } catch (error) {
            this.logger.error('Render operation failed', {
              operationsProcessed,
              operation: operation.name || 'anonymous'
            }, error instanceof Error ? error : new Error(String(error)));
            this.emit('error', error);
          }
        }
      }
      
      // Track performance metrics
      const frameEnd = performance.now();
      const frameTime = frameEnd - frameStart;
      this.cpuTime += frameTime;
      this.frameTimings.push(frameTime);
      
      // Update enhanced metrics
      this.metrics.frameProcessingTime = frameTime;
      this.metrics.cacheHitRate = this.renderCache.getStats().hitRate ? parseFloat(this.renderCache.getStats().hitRate.replace('%', '')) : 0;
      this.metrics.queuedOperations = this.renderQueue.length;
      this.metrics.memoryUsage = process.memoryUsage().heapUsed;
      this.metrics.budgetUtilization = (frameTime / this.frameBudget) * 100;
      
      // Keep only last 60 frame timings for rolling average
      if (this.frameTimings.length > 60) {
        this.frameTimings.shift();
      }
      
      // Detect performance anomalies
      this.detectAnomalies(frameTime);
      
      // Emit frame complete event
      this.emit('frameComplete', frame, frameTime, this.metrics);
      
      // Log detailed metrics every 60 frames (1 second at 60 FPS)
      if (this.frameNumber % 60 === 0) {
        this.logPerformanceMetrics();
      }
      
      // Schedule next frame
      this.lastFrameTime = frameStart;
      this.scheduleNextFrame();
    });
  }
  
  /**
   * Perform the actual render with error handling and logging
   */
  private render(frame: RenderFrame): void {
    return traced('render_frame', 'render', (spanId) => {
      try {
        const renderStart = performance.now();
        
        // Emit render event for subscribers
        this.emit('render', frame, this.dirtyRegions);
        
        const renderTime = performance.now() - renderStart;
        
        const trace = getTraceManager().getCurrentTrace();
        if (trace) {
          trace.addSpanMetadata(spanId, {
            frameNumber: frame.frameNumber,
            renderTime,
            dirtyRegionCount: this.dirtyRegions.size,
            dirtyRegions: Array.from(this.dirtyRegions)
          });
        }
        
        // Clear dirty flags
        this.isDirty = false;
        this.dirtyRegions.clear();
        this.metrics.dirtyRegionCount = 0;
        
        this.logger.trace('Render frame completed', {
          frameNumber: frame.frameNumber,
          renderTime,
          cacheStats: this.renderCache.getStats()
        });
      } catch (error) {
        this.logger.error('Render frame failed', {
          frameNumber: frame.frameNumber,
          dirtyRegions: Array.from(this.dirtyRegions)
        }, error instanceof Error ? error : new Error(String(error)));
        this.emit('renderError', error);
      }
    });
  }
  
  /**
   * Detect performance anomalies and log warnings
   */
  private detectAnomalies(frameTime: number): void {
    const avgFrameTime = this.frameTimings.length > 0
      ? this.frameTimings.reduce((a, b) => a + b, 0) / this.frameTimings.length
      : frameTime;
    
    // Frame time anomalies
    if (frameTime > this.performanceBaseline.avgFrameTime * 2) {
      this.logger.warn('Slow frame detected', {
        frameTime,
        baseline: this.performanceBaseline.avgFrameTime,
        frameNumber: this.frameNumber,
        metrics: this.metrics
      });
    }
    
    // Cache performance anomalies
    if (this.metrics.cacheHitRate < this.performanceBaseline.avgCacheHitRate * 0.8) {
      this.logger.warn('Cache performance degraded', {
        currentHitRate: this.metrics.cacheHitRate,
        baseline: this.performanceBaseline.avgCacheHitRate,
        cacheStats: this.renderCache.getStats()
      });
    }
    
    // Budget utilization anomalies
    if (this.metrics.budgetUtilization > 90) {
      this.logger.warn('Frame budget nearly exhausted', {
        budgetUtilization: this.metrics.budgetUtilization,
        frameTime,
        budget: this.frameBudget,
        queuedOperations: this.metrics.queuedOperations
      });
    }
  }
  
  /**
   * Log comprehensive performance metrics
   */
  private logPerformanceMetrics(): void {
    const stats = this.getStats();
    
    this.logger.debug('Performance metrics', {
      stats,
      metrics: this.metrics,
      cacheStats: this.renderCache.getStats(),
      memoryUsage: process.memoryUsage(),
      uptime: process.uptime()
    });
    
    // Update trace metrics
    const trace = getTraceManager().getCurrentTrace();
    if (trace) {
      trace.updateMetrics({
        renderFPS: stats.fps,
        cacheHitRate: this.metrics.cacheHitRate,
        memoryUsage: this.metrics.memoryUsage
      });
    }
  }
  
  /**
   * Schedule the next frame with timing precision
   */
  private scheduleNextFrame(): void {
    if (!this.running) return;
    
    const now = performance.now();
    const nextFrameTime = this.lastFrameTime + this.frameInterval;
    const delay = Math.max(0, nextFrameTime - now);
    
    this.logger.trace('Scheduling next frame', {
      now,
      nextFrameTime,
      delay,
      frameInterval: this.frameInterval
    });
    
    // Use setImmediate for 0 delay, setTimeout otherwise
    if (delay === 0) {
      setImmediate(() => this.processFrame());
    } else {
      this.frameTimer = setTimeout(() => this.processFrame(), delay);
    }
  }
  
  /**
   * Get current performance statistics with enhanced metrics
   */
  getStats(): RenderStats {
    const avgFrameTime = this.frameTimings.length > 0
      ? this.frameTimings.reduce((a, b) => a + b, 0) / this.frameTimings.length
      : 0;
    
    const fps = avgFrameTime > 0 ? Math.min(1000 / avgFrameTime, this.targetFPS) : 0;
    
    return {
      fps: Math.round(fps),
      frameTime: avgFrameTime,
      droppedFrames: this.droppedFrames,
      totalFrames: this.frameNumber,
      cpuTime: this.cpuTime,
      cacheStats: this.renderCache.getStats()
    };
  }
  
  /**
   * Get enhanced metrics
   */
  getMetrics(): RenderMetrics {
    return { ...this.metrics };
  }
  
  /**
   * Reset performance counters with logging
   */
  resetStats(): void {
    const oldStats = this.getStats();
    
    this.frameTimings = [];
    this.droppedFrames = 0;
    this.cpuTime = 0;
    this.frameNumber = 0;
    
    this.logger.info('Performance stats reset', {
      oldStats,
      timestamp: performance.now()
    });
  }
  
  /**
   * Adjust target FPS dynamically based on performance with logging
   */
  adaptiveFPS(): void {
    const stats = this.getStats();
    const oldFPS = this.targetFPS;
    
    // If dropping too many frames, reduce FPS
    if (stats.droppedFrames > stats.totalFrames * 0.1) {
      this.targetFPS = Math.max(30, this.targetFPS - 10);
      this.frameInterval = 1000 / this.targetFPS;
      this.frameBudget = Math.floor(this.frameInterval * 0.95);
      
      this.logger.warn('FPS reduced due to dropped frames', {
        oldFPS,
        newFPS: this.targetFPS,
        droppedFrameRatio: stats.droppedFrames / stats.totalFrames,
        stats
      });
      
      this.emit('fpsAdjusted', this.targetFPS);
    }
    // If performing well, try to increase FPS
    else if (stats.droppedFrames === 0 && stats.frameTime < this.frameBudget * 0.5) {
      this.targetFPS = Math.min(60, this.targetFPS + 10);
      this.frameInterval = 1000 / this.targetFPS;
      this.frameBudget = Math.floor(this.frameInterval * 0.95);
      
      this.logger.info('FPS increased due to good performance', {
        oldFPS,
        newFPS: this.targetFPS,
        avgFrameTime: stats.frameTime,
        budget: this.frameBudget,
        stats
      });
      
      this.emit('fpsAdjusted', this.targetFPS);
    }
  }
}

// Singleton instance
let enhancedLoopInstance: EnhancedRenderLoop | null = null;

export function getEnhancedRenderLoop(): EnhancedRenderLoop {
  if (!enhancedLoopInstance) {
    enhancedLoopInstance = new EnhancedRenderLoop();
    
    // Auto-adjust FPS every 5 seconds with logging
    setInterval(() => {
      if (enhancedLoopInstance?.getStats().totalFrames > 0) {
        enhancedLoopInstance.adaptiveFPS();
      }
    }, 5000);
  }
  return enhancedLoopInstance;
}

export function resetEnhancedRenderLoop(): void {
  if (enhancedLoopInstance) {
    enhancedLoopInstance.stop();
  }
  enhancedLoopInstance = null;
}