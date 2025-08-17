/**
 * Memory optimization utilities for Smith CLI
 * 
 * This module provides memory management utilities including:
 * - Resource pooling for frequently created objects
 * - Memory leak detection and cleanup
 * - Optimized data structures for long-running sessions
 * - Garbage collection helpers
 */

import { EventEmitter } from 'events';

// Object pool for frequently created/destroyed objects
class ObjectPool<T> {
  private pool: T[] = [];
  private factory: () => T;
  private resetFn?: (obj: T) => void;
  private maxSize: number;

  constructor(factory: () => T, resetFn?: (obj: T) => void, maxSize: number = 50) {
    this.factory = factory;
    this.resetFn = resetFn;
    this.maxSize = maxSize;
  }

  get(): T {
    if (this.pool.length > 0) {
      const obj = this.pool.pop()!;
      if (this.resetFn) {
        this.resetFn(obj);
      }
      return obj;
    }
    return this.factory();
  }

  release(obj: T): void {
    if (this.pool.length < this.maxSize) {
      this.pool.push(obj);
    }
  }

  clear(): void {
    this.pool.length = 0;
  }

  size(): number {
    return this.pool.length;
  }
}

// Token tracking optimization with circular buffer
export class OptimizedTokenTracker {
  private buffer: Array<{ timestamp: number; tokens: number; cost: number }>;
  private head: number = 0;
  private size: number = 0;
  private maxSize: number;
  private totalTokens: number = 0;
  private totalCost: number = 0;

  constructor(maxSize: number = 1000) {
    this.maxSize = maxSize;
    this.buffer = new Array(maxSize);
  }

  addTokenUsage(tokens: number, cost: number): void {
    const entry = { timestamp: Date.now(), tokens, cost };
    
    if (this.size < this.maxSize) {
      this.buffer[this.size] = entry;
      this.size++;
    } else {
      // Remove oldest entry stats
      const oldest = this.buffer[this.head];
      this.totalTokens -= oldest.tokens;
      this.totalCost -= oldest.cost;
      
      // Add new entry
      this.buffer[this.head] = entry;
      this.head = (this.head + 1) % this.maxSize;
    }
    
    this.totalTokens += tokens;
    this.totalCost += cost;
  }

  getStats(): { totalTokens: number; totalCost: number; averageTokensPerMinute: number } {
    if (this.size === 0) {
      return { totalTokens: 0, totalCost: 0, averageTokensPerMinute: 0 };
    }

    const now = Date.now();
    const oneMinuteAgo = now - 60000;
    let recentTokens = 0;

    for (let i = 0; i < this.size; i++) {
      const entry = this.buffer[i];
      if (entry && entry.timestamp > oneMinuteAgo) {
        recentTokens += entry.tokens;
      }
    }

    return {
      totalTokens: this.totalTokens,
      totalCost: this.totalCost,
      averageTokensPerMinute: recentTokens
    };
  }

  clear(): void {
    this.head = 0;
    this.size = 0;
    this.totalTokens = 0;
    this.totalCost = 0;
  }
}

// Memory-efficient session data storage
export class SessionDataManager {
  private sessions = new Map<string, SessionData>();
  private maxSessions: number;
  private accessOrder: string[] = [];

  constructor(maxSessions: number = 10) {
    this.maxSessions = maxSessions;
  }

  getSession(id: string): SessionData | undefined {
    const session = this.sessions.get(id);
    if (session) {
      // Move to end of access order
      const index = this.accessOrder.indexOf(id);
      if (index > -1) {
        this.accessOrder.splice(index, 1);
      }
      this.accessOrder.push(id);
    }
    return session;
  }

  setSession(id: string, data: SessionData): void {
    // Remove oldest session if at capacity
    if (this.sessions.size >= this.maxSessions && !this.sessions.has(id)) {
      const oldestId = this.accessOrder.shift();
      if (oldestId) {
        const oldSession = this.sessions.get(oldestId);
        if (oldSession) {
          oldSession.cleanup?.();
        }
        this.sessions.delete(oldestId);
      }
    }

    this.sessions.set(id, data);
    
    // Update access order
    const index = this.accessOrder.indexOf(id);
    if (index > -1) {
      this.accessOrder.splice(index, 1);
    }
    this.accessOrder.push(id);
  }

  removeSession(id: string): void {
    const session = this.sessions.get(id);
    if (session) {
      session.cleanup?.();
      this.sessions.delete(id);
      
      const index = this.accessOrder.indexOf(id);
      if (index > -1) {
        this.accessOrder.splice(index, 1);
      }
    }
  }

  clearAll(): void {
    for (const [id, session] of this.sessions.entries()) {
      session.cleanup?.();
    }
    this.sessions.clear();
    this.accessOrder.length = 0;
  }

  getMemoryUsage(): { sessionCount: number; totalSize: number } {
    let totalSize = 0;
    for (const session of this.sessions.values()) {
      totalSize += this.estimateObjectSize(session);
    }
    return { sessionCount: this.sessions.size, totalSize };
  }

  private estimateObjectSize(obj: any): number {
    // Rough estimation of object size in bytes
    const json = JSON.stringify(obj);
    return json.length * 2; // Approximate UTF-16 encoding
  }
}

interface SessionData {
  messages: any[];
  context: any;
  metadata: any;
  cleanup?: () => void;
}

// Memory leak detection
export class MemoryMonitor extends EventEmitter {
  private interval: NodeJS.Timeout | null = null;
  private baseline: NodeJS.MemoryUsage | null = null;
  private threshold: number;

  constructor(thresholdMB: number = 100) {
    super();
    this.threshold = thresholdMB * 1024 * 1024; // Convert to bytes
  }

  start(intervalMs: number = 30000): void {
    if (this.interval) {
      this.stop();
    }

    this.baseline = process.memoryUsage();
    
    this.interval = setInterval(() => {
      this.checkMemory();
    }, intervalMs);
  }

  stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  private checkMemory(): void {
    const current = process.memoryUsage();
    
    if (this.baseline) {
      const heapGrowth = current.heapUsed - this.baseline.heapUsed;
      
      if (heapGrowth > this.threshold) {
        this.emit('memoryLeak', {
          growth: heapGrowth,
          current: current.heapUsed,
          baseline: this.baseline.heapUsed
        });
      }
    }

    // Update baseline periodically
    this.baseline = current;
  }

  getMemoryUsage(): NodeJS.MemoryUsage {
    return process.memoryUsage();
  }

  forceGC(): void {
    if (global.gc) {
      global.gc();
    }
  }
}

// Resource cleanup manager
export class ResourceCleanup {
  private resources: Array<() => void | Promise<void>> = [];
  private timers: Set<NodeJS.Timeout> = new Set();
  private intervals: Set<NodeJS.Timeout> = new Set();
  private eventListeners: Array<{ emitter: EventEmitter; event: string; listener: Function }> = [];

  addResource(cleanup: () => void | Promise<void>): void {
    this.resources.push(cleanup);
  }

  addTimer(timer: NodeJS.Timeout): void {
    this.timers.add(timer);
  }

  addInterval(interval: NodeJS.Timeout): void {
    this.intervals.add(interval);
  }

  addEventListener(emitter: EventEmitter, event: string, listener: Function): void {
    this.eventListeners.push({ emitter, event, listener });
    emitter.on(event, listener as any);
  }

  async cleanup(): Promise<void> {
    // Clean up custom resources
    for (const resource of this.resources) {
      try {
        await resource();
      } catch (error) {
        // Ignore cleanup errors
      }
    }

    // Clear timers
    for (const timer of this.timers) {
      clearTimeout(timer);
    }

    // Clear intervals
    for (const interval of this.intervals) {
      clearInterval(interval);
    }

    // Remove event listeners
    for (const { emitter, event, listener } of this.eventListeners) {
      try {
        emitter.removeListener(event, listener as any);
      } catch (error) {
        // Ignore removal errors
      }
    }

    // Clear collections
    this.resources.length = 0;
    this.timers.clear();
    this.intervals.clear();
    this.eventListeners.length = 0;
  }
}

// Object pools for common objects
export const messagePool = new ObjectPool(
  () => ({ role: '', content: '', timestamp: 0 }),
  (obj) => { obj.role = ''; obj.content = ''; obj.timestamp = 0; }
);

export const contextPool = new ObjectPool(
  () => ({ tokens: 0, cost: 0, metadata: {} }),
  (obj) => { obj.tokens = 0; obj.cost = 0; obj.metadata = {}; }
);

// Global instances
export const tokenTracker = new OptimizedTokenTracker();
export const sessionManager = new SessionDataManager();
export const memoryMonitor = new MemoryMonitor();
export const resourceCleanup = new ResourceCleanup();

// Performance optimization utilities
export function optimizeForLongRunningSessions(): void {
  // Start memory monitoring
  memoryMonitor.start(60000); // Check every minute
  
  // Listen for memory leaks
  memoryMonitor.on('memoryLeak', (data) => {
    console.warn(`Memory leak detected: ${Math.round(data.growth / 1024 / 1024)}MB growth`);
    
    // Force garbage collection if available
    if (global.gc) {
      global.gc();
    }
    
    // Clear caches if memory usage is high
    if (data.current > 500 * 1024 * 1024) { // 500MB threshold
      const { clearAllCaches } = require('./memoization.js');
      clearAllCaches();
    }
  });

  // Clean up old sessions periodically
  const sessionCleanupInterval = setInterval(() => {
    const usage = sessionManager.getMemoryUsage();
    if (usage.sessionCount > 5) {
      // Keep only the 5 most recent sessions
      // Implementation would depend on session manager specifics
    }
  }, 5 * 60 * 1000); // Every 5 minutes

  resourceCleanup.addInterval(sessionCleanupInterval);
}

// Cleanup function for process exit
export async function performFinalCleanup(): Promise<void> {
  memoryMonitor.stop();
  sessionManager.clearAll();
  tokenTracker.clear();
  messagePool.clear();
  contextPool.clear();
  await resourceCleanup.cleanup();
}

// Process event listeners for cleanup
process.on('exit', () => {
  performFinalCleanup();
});

process.on('SIGINT', async () => {
  await performFinalCleanup();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await performFinalCleanup();
  process.exit(0);
});