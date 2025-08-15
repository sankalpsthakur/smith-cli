import { EventEmitter } from 'events';

export enum CircuitState {
  CLOSED = 'CLOSED',
  OPEN = 'OPEN',
  HALF_OPEN = 'HALF_OPEN'
}

export interface CircuitBreakerConfig {
  failureThreshold?: number;
  successThreshold?: number;
  timeout?: number;
  resetTimeout?: number;
  volumeThreshold?: number;
  errorThresholdPercentage?: number;
  bucketSize?: number;
  bucketCount?: number;
}

export interface CircuitBreakerMetrics {
  state: CircuitState;
  failures: number;
  successes: number;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  lastFailureTime?: number;
  lastSuccessTime?: number;
  totalRequests: number;
  errorRate: number;
  requestVolume: number[];
}

export class CircuitBreaker extends EventEmitter {
  private state: CircuitState = CircuitState.CLOSED;
  private config: Required<CircuitBreakerConfig>;
  private metrics: CircuitBreakerMetrics;
  private nextAttempt: number = 0;
  private rollingWindow: Map<number, { successes: number; failures: number }> = new Map();
  private resetTimer?: NodeJS.Timeout;

  constructor(config: CircuitBreakerConfig = {}) {
    super();
    this.config = {
      failureThreshold: 5,
      successThreshold: 2,
      timeout: 60000,
      resetTimeout: 30000,
      volumeThreshold: 10,
      errorThresholdPercentage: 50,
      bucketSize: 1000,
      bucketCount: 10,
      ...config
    };

    this.metrics = {
      state: CircuitState.CLOSED,
      failures: 0,
      successes: 0,
      consecutiveFailures: 0,
      consecutiveSuccesses: 0,
      totalRequests: 0,
      errorRate: 0,
      requestVolume: []
    };
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    // Check if circuit is open
    if (this.state === CircuitState.OPEN) {
      if (Date.now() < this.nextAttempt) {
        throw new Error(`Circuit breaker is OPEN. Next attempt at ${new Date(this.nextAttempt).toISOString()}`);
      }
      // Transition to half-open for testing
      this.transitionTo(CircuitState.HALF_OPEN);
    }

    try {
      // Execute with timeout
      const result = await this.executeWithTimeout(fn);
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure(error as Error);
      throw error;
    }
  }

  private async executeWithTimeout<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Circuit breaker timeout after ${this.config.timeout}ms`));
      }, this.config.timeout);

      fn()
        .then(result => {
          clearTimeout(timer);
          resolve(result);
        })
        .catch(error => {
          clearTimeout(timer);
          reject(error);
        });
    });
  }

  private onSuccess(): void {
    this.metrics.successes++;
    this.metrics.totalRequests++;
    this.metrics.consecutiveSuccesses++;
    this.metrics.consecutiveFailures = 0;
    this.metrics.lastSuccessTime = Date.now();

    this.updateRollingWindow(true);
    this.updateErrorRate();

    switch (this.state) {
      case CircuitState.HALF_OPEN:
        if (this.metrics.consecutiveSuccesses >= this.config.successThreshold) {
          this.transitionTo(CircuitState.CLOSED);
        }
        break;
      case CircuitState.CLOSED:
        // Reset metrics if healthy
        if (this.metrics.consecutiveSuccesses > this.config.successThreshold * 2) {
          this.metrics.failures = 0;
        }
        break;
    }

    this.emit('success', this.getMetrics());
  }

  private onFailure(error: Error): void {
    this.metrics.failures++;
    this.metrics.totalRequests++;
    this.metrics.consecutiveFailures++;
    this.metrics.consecutiveSuccesses = 0;
    this.metrics.lastFailureTime = Date.now();

    this.updateRollingWindow(false);
    this.updateErrorRate();

    switch (this.state) {
      case CircuitState.CLOSED:
        if (this.shouldTrip()) {
          this.transitionTo(CircuitState.OPEN);
        }
        break;
      case CircuitState.HALF_OPEN:
        this.transitionTo(CircuitState.OPEN);
        break;
    }

    this.emit('failure', { error, metrics: this.getMetrics() });
  }

  private shouldTrip(): boolean {
    // Check consecutive failures
    if (this.metrics.consecutiveFailures >= this.config.failureThreshold) {
      return true;
    }

    // Check error rate with volume threshold
    const volume = this.getTotalVolume();
    if (volume >= this.config.volumeThreshold) {
      return this.metrics.errorRate >= this.config.errorThresholdPercentage;
    }

    return false;
  }

  private transitionTo(newState: CircuitState): void {
    const oldState = this.state;
    this.state = newState;
    this.metrics.state = newState;

    switch (newState) {
      case CircuitState.OPEN:
        this.nextAttempt = Date.now() + this.config.resetTimeout;
        this.scheduleReset();
        break;
      case CircuitState.HALF_OPEN:
        this.metrics.consecutiveFailures = 0;
        this.metrics.consecutiveSuccesses = 0;
        break;
      case CircuitState.CLOSED:
        this.metrics.consecutiveFailures = 0;
        this.clearResetTimer();
        break;
    }

    this.emit('state-change', {
      from: oldState,
      to: newState,
      metrics: this.getMetrics()
    });
  }

  private scheduleReset(): void {
    this.clearResetTimer();
    this.resetTimer = setTimeout(() => {
      if (this.state === CircuitState.OPEN) {
        this.transitionTo(CircuitState.HALF_OPEN);
      }
    }, this.config.resetTimeout);
  }

  private clearResetTimer(): void {
    if (this.resetTimer) {
      clearTimeout(this.resetTimer);
      this.resetTimer = undefined;
    }
  }

  private updateRollingWindow(success: boolean): void {
    const now = Date.now();
    const bucketIndex = Math.floor(now / this.config.bucketSize);

    // Get or create bucket
    let bucket = this.rollingWindow.get(bucketIndex);
    if (!bucket) {
      bucket = { successes: 0, failures: 0 };
      this.rollingWindow.set(bucketIndex, bucket);
    }

    // Update bucket
    if (success) {
      bucket.successes++;
    } else {
      bucket.failures++;
    }

    // Clean old buckets
    const oldestBucket = bucketIndex - this.config.bucketCount;
    for (const [index] of this.rollingWindow) {
      if (index < oldestBucket) {
        this.rollingWindow.delete(index);
      }
    }
  }

  private updateErrorRate(): void {
    const totals = this.getTotals();
    const total = totals.successes + totals.failures;
    
    if (total === 0) {
      this.metrics.errorRate = 0;
    } else {
      this.metrics.errorRate = (totals.failures / total) * 100;
    }
  }

  private getTotals(): { successes: number; failures: number } {
    let successes = 0;
    let failures = 0;

    for (const bucket of this.rollingWindow.values()) {
      successes += bucket.successes;
      failures += bucket.failures;
    }

    return { successes, failures };
  }

  private getTotalVolume(): number {
    const totals = this.getTotals();
    return totals.successes + totals.failures;
  }

  // Public API
  getState(): CircuitState {
    return this.state;
  }

  getMetrics(): CircuitBreakerMetrics {
    return { ...this.metrics };
  }

  reset(): void {
    this.transitionTo(CircuitState.CLOSED);
    this.metrics = {
      state: CircuitState.CLOSED,
      failures: 0,
      successes: 0,
      consecutiveFailures: 0,
      consecutiveSuccesses: 0,
      totalRequests: 0,
      errorRate: 0,
      requestVolume: []
    };
    this.rollingWindow.clear();
  }

  forceOpen(): void {
    this.transitionTo(CircuitState.OPEN);
  }

  forceClosed(): void {
    this.transitionTo(CircuitState.CLOSED);
  }

  isOpen(): boolean {
    return this.state === CircuitState.OPEN;
  }

  isClosed(): boolean {
    return this.state === CircuitState.CLOSED;
  }

  isHalfOpen(): boolean {
    return this.state === CircuitState.HALF_OPEN;
  }

  destroy(): void {
    this.clearResetTimer();
    this.rollingWindow.clear();
    this.removeAllListeners();
  }
}