import { EventEmitter } from 'events';

/**
 * Priority-based message queue for handling multiple input sources
 * Solves the producer-consumer problem in terminal UIs
 */

export enum MessagePriority {
  CRITICAL = 0,  // System errors, crashes
  HIGH = 1,      // User input, commands
  NORMAL = 2,    // AI responses
  LOW = 3,       // Tool outputs, logs
  BACKGROUND = 4 // Stats, telemetry
}

export interface QueuedMessage {
  id: string;
  type: 'user' | 'assistant' | 'system' | 'tool' | 'error';
  content: string;
  priority: MessagePriority;
  timestamp: number;
  metadata?: Record<string, any>;
}

export interface QueueStats {
  size: number;
  processed: number;
  dropped: number;
  avgProcessTime: number;
  backpressure: boolean;
}

export class MessageQueue extends EventEmitter {
  private queues: Map<MessagePriority, QueuedMessage[]>;
  private processing = false;
  private maxQueueSize = 10000;
  private highWaterMark = 8000;
  private lowWaterMark = 5000;
  private backpressure = false;
  
  // Stats tracking
  private stats = {
    processed: 0,
    dropped: 0,
    processTimes: [] as number[]
  };
  
  // Dead letter queue for failed messages
  private deadLetterQueue: QueuedMessage[] = [];
  private maxRetries = 3;
  private retryCount = new Map<string, number>();
  
  constructor() {
    super();
    
    // Initialize priority queues
    this.queues = new Map();
    for (const priority of Object.values(MessagePriority)) {
      if (typeof priority === 'number') {
        this.queues.set(priority, []);
      }
    }
  }
  
  /**
   * Enqueue a message with priority
   */
  enqueue(message: Omit<QueuedMessage, 'id' | 'timestamp'>): boolean {
    const id = this.generateId();
    const timestamp = Date.now();
    
    const queuedMessage: QueuedMessage = {
      ...message,
      id,
      timestamp
    };
    
    // Check queue capacity
    const totalSize = this.getTotalSize();
    if (totalSize >= this.maxQueueSize) {
      // Drop lowest priority messages if at capacity
      this.dropLowestPriority();
      this.stats.dropped++;
      
      // Still reject if critical queue is full
      if (message.priority === MessagePriority.CRITICAL && 
          this.queues.get(MessagePriority.CRITICAL)!.length >= 100) {
        return false;
      }
    }
    
    // Add to appropriate queue
    const queue = this.queues.get(message.priority);
    if (queue) {
      queue.push(queuedMessage);
      
      // Check for backpressure
      if (totalSize > this.highWaterMark && !this.backpressure) {
        this.backpressure = true;
        this.emit('backpressure', true);
      }
      
      // Trigger processing
      this.scheduleProcessing();
      
      return true;
    }
    
    return false;
  }
  
  /**
   * Batch enqueue multiple messages
   */
  enqueueBatch(messages: Array<Omit<QueuedMessage, 'id' | 'timestamp'>>): number {
    let enqueued = 0;
    
    // Sort by priority for efficient insertion
    const sorted = messages.sort((a, b) => a.priority - b.priority);
    
    for (const message of sorted) {
      if (this.enqueue(message)) {
        enqueued++;
      }
    }
    
    return enqueued;
  }
  
  /**
   * Dequeue the highest priority message
   */
  dequeue(): QueuedMessage | null {
    // Process in priority order
    for (const priority of [
      MessagePriority.CRITICAL,
      MessagePriority.HIGH,
      MessagePriority.NORMAL,
      MessagePriority.LOW,
      MessagePriority.BACKGROUND
    ]) {
      const queue = this.queues.get(priority);
      if (queue && queue.length > 0) {
        const message = queue.shift()!;
        
        // Check backpressure relief
        const totalSize = this.getTotalSize();
        if (totalSize < this.lowWaterMark && this.backpressure) {
          this.backpressure = false;
          this.emit('backpressure', false);
        }
        
        return message;
      }
    }
    
    return null;
  }
  
  /**
   * Process messages continuously
   */
  private async scheduleProcessing(): Promise<void> {
    if (this.processing) return;
    
    this.processing = true;
    
    // Use setImmediate to avoid blocking
    setImmediate(async () => {
      await this.processNextBatch();
      this.processing = false;
      
      // Continue if more messages
      if (this.getTotalSize() > 0) {
        this.scheduleProcessing();
      }
    });
  }
  
  /**
   * Process a batch of messages
   */
  private async processNextBatch(): Promise<void> {
    const batchSize = this.backpressure ? 1 : 10;
    const batch: QueuedMessage[] = [];
    
    for (let i = 0; i < batchSize; i++) {
      const message = this.dequeue();
      if (message) {
        batch.push(message);
      } else {
        break;
      }
    }
    
    if (batch.length === 0) return;
    
    const startTime = Date.now();
    
    try {
      // Emit batch for processing
      await this.processBatch(batch);
      
      // Update stats
      const processTime = Date.now() - startTime;
      this.stats.processed += batch.length;
      this.stats.processTimes.push(processTime);
      
      // Keep only last 100 timings
      if (this.stats.processTimes.length > 100) {
        this.stats.processTimes.shift();
      }
    } catch (error) {
      // Handle processing errors
      this.handleProcessingError(batch, error);
    }
  }
  
  /**
   * Process a batch of messages
   */
  private async processBatch(batch: QueuedMessage[]): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        this.emit('batch', batch);
        resolve();
      } catch (error) {
        reject(error);
      }
    });
  }
  
  /**
   * Handle processing errors with retry logic
   */
  private handleProcessingError(batch: QueuedMessage[], error: any): void {
    for (const message of batch) {
      const retries = this.retryCount.get(message.id) || 0;
      
      if (retries < this.maxRetries) {
        // Retry with exponential backoff
        this.retryCount.set(message.id, retries + 1);
        setTimeout(() => {
          this.enqueue({
            ...message,
            priority: Math.min(message.priority + 1, MessagePriority.BACKGROUND)
          });
        }, Math.pow(2, retries) * 1000);
      } else {
        // Move to dead letter queue
        this.deadLetterQueue.push(message);
        this.emit('deadLetter', message, error);
        
        // Limit dead letter queue size
        if (this.deadLetterQueue.length > 100) {
          this.deadLetterQueue.shift();
        }
      }
    }
  }
  
  /**
   * Drop lowest priority messages when at capacity
   */
  private dropLowestPriority(): void {
    for (const priority of [
      MessagePriority.BACKGROUND,
      MessagePriority.LOW,
      MessagePriority.NORMAL
    ]) {
      const queue = this.queues.get(priority);
      if (queue && queue.length > 0) {
        const dropped = queue.shift();
        if (dropped) {
          this.emit('dropped', dropped);
        }
        return;
      }
    }
  }
  
  /**
   * Get total size across all queues
   */
  private getTotalSize(): number {
    let total = 0;
    for (const queue of this.queues.values()) {
      total += queue.length;
    }
    return total;
  }
  
  /**
   * Generate unique message ID
   */
  private generateId(): string {
    return `msg-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }
  
  /**
   * Get queue statistics
   */
  getStats(): QueueStats {
    const avgProcessTime = this.stats.processTimes.length > 0
      ? this.stats.processTimes.reduce((a, b) => a + b, 0) / this.stats.processTimes.length
      : 0;
    
    return {
      size: this.getTotalSize(),
      processed: this.stats.processed,
      dropped: this.stats.dropped,
      avgProcessTime,
      backpressure: this.backpressure
    };
  }
  
  /**
   * Clear all queues
   */
  clear(): void {
    for (const queue of this.queues.values()) {
      queue.length = 0;
    }
    this.deadLetterQueue.length = 0;
    this.retryCount.clear();
    this.backpressure = false;
  }
  
  /**
   * Get dead letter queue
   */
  getDeadLetters(): QueuedMessage[] {
    return [...this.deadLetterQueue];
  }
}

// Singleton instance
let queueInstance: MessageQueue | null = null;

export function getMessageQueue(): MessageQueue {
  if (!queueInstance) {
    queueInstance = new MessageQueue();
  }
  return queueInstance;
}

export function resetMessageQueue(): void {
  if (queueInstance) {
    queueInstance.clear();
  }
  queueInstance = null;
}