import { EventEmitter } from 'events';
import { performance } from 'perf_hooks';

/**
 * Game loop-style render engine for smooth 60 FPS terminal UI
 * Based on requestAnimationFrame pattern adapted for terminals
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
}

export class RenderLoop extends EventEmitter {
  private running = false;
  private frameNumber = 0;
  private lastFrameTime = 0;
  private targetFPS = 60;
  private frameInterval = 1000 / this.targetFPS; // ~16.67ms per frame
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
  
  constructor(targetFPS: number = 60) {
    super();
    this.targetFPS = targetFPS;
    this.frameInterval = 1000 / targetFPS;
    this.frameBudget = Math.floor(this.frameInterval * 0.95); // 95% of frame time
  }
  
  /**
   * Start the render loop
   */
  start(): void {
    if (this.running) return;
    
    this.running = true;
    this.lastFrameTime = performance.now();
    this.scheduleNextFrame();
  }
  
  /**
   * Stop the render loop
   */
  stop(): void {
    this.running = false;
    if (this.frameTimer) {
      clearTimeout(this.frameTimer);
      this.frameTimer = null;
    }
  }
  
  /**
   * Mark the UI as needing a redraw
   */
  markDirty(region?: string): void {
    this.isDirty = true;
    if (region) {
      this.dirtyRegions.add(region);
    }
  }
  
  /**
   * Queue a render operation for the next frame
   */
  queueRender(operation: () => void): void {
    this.renderQueue.push(operation);
    this.markDirty();
  }
  
  /**
   * The main frame processing function
   */
  private processFrame(): void {
    if (!this.running) return;
    
    const frameStart = performance.now();
    const deltaTime = frameStart - this.lastFrameTime;
    
    // Skip frame if we're running behind
    const skipFrame = deltaTime > this.frameInterval * 2;
    if (skipFrame) {
      this.droppedFrames++;
    }
    
    const frame: RenderFrame = {
      timestamp: frameStart,
      deltaTime,
      frameNumber: this.frameNumber++,
      skipped: skipFrame
    };
    
    // Only render if dirty and not skipping
    if (this.isDirty && !skipFrame) {
      this.render(frame);
    }
    
    // Process queued operations within budget
    const budgetStart = performance.now();
    while (this.renderQueue.length > 0 && 
           performance.now() - budgetStart < this.frameBudget * 0.5) {
      const operation = this.renderQueue.shift();
      if (operation) {
        try {
          operation();
        } catch (error) {
          this.emit('error', error);
        }
      }
    }
    
    // Track performance
    const frameEnd = performance.now();
    const frameTime = frameEnd - frameStart;
    this.cpuTime += frameTime;
    this.frameTimings.push(frameTime);
    
    // Keep only last 60 frame timings
    if (this.frameTimings.length > 60) {
      this.frameTimings.shift();
    }
    
    // Emit frame complete event
    this.emit('frameComplete', frame, frameTime);
    
    // Schedule next frame
    this.lastFrameTime = frameStart;
    this.scheduleNextFrame();
  }
  
  /**
   * Perform the actual render
   */
  private render(frame: RenderFrame): void {
    try {
      // Emit render event for subscribers
      this.emit('render', frame, this.dirtyRegions);
      
      // Clear dirty flags
      this.isDirty = false;
      this.dirtyRegions.clear();
    } catch (error) {
      this.emit('renderError', error);
    }
  }
  
  /**
   * Schedule the next frame with proper timing
   */
  private scheduleNextFrame(): void {
    if (!this.running) return;
    
    const now = performance.now();
    const nextFrameTime = this.lastFrameTime + this.frameInterval;
    const delay = Math.max(0, nextFrameTime - now);
    
    // Use setImmediate for 0 delay, setTimeout otherwise
    if (delay === 0) {
      setImmediate(() => this.processFrame());
    } else {
      this.frameTimer = setTimeout(() => this.processFrame(), delay);
    }
  }
  
  /**
   * Get current performance statistics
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
      cpuTime: this.cpuTime
    };
  }
  
  /**
   * Reset performance counters
   */
  resetStats(): void {
    this.frameTimings = [];
    this.droppedFrames = 0;
    this.cpuTime = 0;
    this.frameNumber = 0;
  }
  
  /**
   * Adjust target FPS dynamically based on performance
   */
  adaptiveFPS(): void {
    const stats = this.getStats();
    
    // If dropping too many frames, reduce FPS
    if (stats.droppedFrames > stats.totalFrames * 0.1) {
      this.targetFPS = Math.max(30, this.targetFPS - 10);
      this.frameInterval = 1000 / this.targetFPS;
      this.frameBudget = Math.floor(this.frameInterval * 0.95);
      this.emit('fpsAdjusted', this.targetFPS);
    }
    // If performing well, try to increase FPS
    else if (stats.droppedFrames === 0 && stats.frameTime < this.frameBudget * 0.5) {
      this.targetFPS = Math.min(60, this.targetFPS + 10);
      this.frameInterval = 1000 / this.targetFPS;
      this.frameBudget = Math.floor(this.frameInterval * 0.95);
      this.emit('fpsAdjusted', this.targetFPS);
    }
  }
}

// Singleton instance
let loopInstance: RenderLoop | null = null;

export function getRenderLoop(): RenderLoop {
  if (!loopInstance) {
    loopInstance = new RenderLoop();
    
    // Auto-adjust FPS every 5 seconds
    setInterval(() => {
      if (loopInstance?.getStats().totalFrames > 0) {
        loopInstance.adaptiveFPS();
      }
    }, 5000);
  }
  return loopInstance;
}

export function resetRenderLoop(): void {
  if (loopInstance) {
    loopInstance.stop();
  }
  loopInstance = null;
}