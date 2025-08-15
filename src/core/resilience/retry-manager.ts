import { EventEmitter } from 'events';
import { CircuitBreaker } from './circuit-breaker.js';

export interface RetryConfig {
  maxAttempts?: number;
  initialDelay?: number;
  maxDelay?: number;
  factor?: number;
  jitter?: boolean;
  jitterFactor?: number;
  timeout?: number;
  retryableErrors?: string[];
  nonRetryableErrors?: string[];
  useCircuitBreaker?: boolean;
  circuitBreakerConfig?: any;
}

export interface RetryContext {
  attempt: number;
  totalAttempts: number;
  delay: number;
  error?: Error;
  startTime: number;
  duration: number;
}

export interface RetryResult<T> {
  success: boolean;
  result?: T;
  error?: Error;
  attempts: number;
  duration: number;
  retryHistory: RetryContext[];
}

export class RetryManager extends EventEmitter {
  private config: Required<RetryConfig>;
  private circuitBreaker?: CircuitBreaker;

  constructor(config: RetryConfig = {}) {
    super();
    this.config = {
      maxAttempts: 3,
      initialDelay: 1000,
      maxDelay: 30000,
      factor: 2,
      jitter: true,
      jitterFactor: 0.2,
      timeout: 60000,
      retryableErrors: [],
      nonRetryableErrors: [],
      useCircuitBreaker: false,
      circuitBreakerConfig: {},
      ...config
    };

    if (this.config.useCircuitBreaker) {
      this.circuitBreaker = new CircuitBreaker(this.config.circuitBreakerConfig);
      this.setupCircuitBreakerListeners();
    }
  }

  private setupCircuitBreakerListeners(): void {
    if (!this.circuitBreaker) return;

    this.circuitBreaker.on('state-change', (data) => {
      this.emit('circuit:state-change', data);
    });

    this.circuitBreaker.on('failure', (data) => {
      this.emit('circuit:failure', data);
    });
  }

  async execute<T>(
    fn: () => Promise<T>,
    context?: any
  ): Promise<RetryResult<T>> {
    const startTime = Date.now();
    const retryHistory: RetryContext[] = [];
    let lastError: Error | undefined;

    for (let attempt = 1; attempt <= this.config.maxAttempts; attempt++) {
      const attemptStartTime = Date.now();
      
      try {
        // Calculate delay for this attempt
        const delay = this.calculateDelay(attempt);
        
        // Wait before retry (except first attempt)
        if (attempt > 1) {
          await this.delay(delay);
          this.emit('retry:delay', { attempt, delay });
        }

        // Execute with circuit breaker if enabled
        const result = await this.executeWithCircuitBreaker(fn);

        // Success!
        const duration = Date.now() - startTime;
        const successResult: RetryResult<T> = {
          success: true,
          result,
          attempts: attempt,
          duration,
          retryHistory
        };

        this.emit('retry:success', {
          attempt,
          duration,
          context
        });

        return successResult;

      } catch (error: any) {
        lastError = error;
        const attemptDuration = Date.now() - attemptStartTime;

        // Record attempt in history
        const retryContext: RetryContext = {
          attempt,
          totalAttempts: this.config.maxAttempts,
          delay: attempt > 1 ? this.calculateDelay(attempt) : 0,
          error,
          startTime: attemptStartTime,
          duration: attemptDuration
        };
        retryHistory.push(retryContext);

        // Check if error is retryable
        if (!this.isRetryable(error)) {
          this.emit('retry:non-retryable', {
            error,
            attempt,
            context
          });
          break;
        }

        // Check if we should continue retrying
        if (attempt < this.config.maxAttempts) {
          this.emit('retry:attempt', {
            attempt,
            maxAttempts: this.config.maxAttempts,
            error: error.message,
            nextDelay: this.calculateDelay(attempt + 1),
            context
          });
        } else {
          this.emit('retry:exhausted', {
            attempts: attempt,
            error: error.message,
            context
          });
        }
      }
    }

    // All attempts failed
    const duration = Date.now() - startTime;
    const failureResult: RetryResult<T> = {
      success: false,
      error: lastError,
      attempts: retryHistory.length,
      duration,
      retryHistory
    };

    this.emit('retry:failure', {
      attempts: retryHistory.length,
      duration,
      error: lastError?.message,
      context
    });

    return failureResult;
  }

  private async executeWithCircuitBreaker<T>(fn: () => Promise<T>): Promise<T> {
    if (this.circuitBreaker) {
      return this.circuitBreaker.execute(fn);
    }
    return this.executeWithTimeout(fn);
  }

  private async executeWithTimeout<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Operation timed out after ${this.config.timeout}ms`));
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

  private calculateDelay(attempt: number): number {
    // Exponential backoff
    let delay = this.config.initialDelay * Math.pow(this.config.factor, attempt - 1);

    // Cap at max delay
    delay = Math.min(delay, this.config.maxDelay);

    // Add jitter if enabled
    if (this.config.jitter) {
      const jitterAmount = delay * this.config.jitterFactor;
      const jitter = (Math.random() - 0.5) * 2 * jitterAmount;
      delay = delay + jitter;
    }

    return Math.max(0, delay);
  }

  private isRetryable(error: Error): boolean {
    const errorMessage = error.message.toLowerCase();

    // Check non-retryable errors first
    if (this.config.nonRetryableErrors.length > 0) {
      for (const pattern of this.config.nonRetryableErrors) {
        if (errorMessage.includes(pattern.toLowerCase())) {
          return false;
        }
      }
    }

    // Check retryable errors if specified
    if (this.config.retryableErrors.length > 0) {
      for (const pattern of this.config.retryableErrors) {
        if (errorMessage.includes(pattern.toLowerCase())) {
          return true;
        }
      }
      return false; // Not in retryable list
    }

    // Default retryable patterns
    const retryablePatterns = [
      'timeout',
      'rate limit',
      'throttl',
      'temporary',
      'unavailable',
      'connection',
      'network',
      'econnreset',
      'etimedout',
      'enotfound',
      'econnrefused',
      '429',
      '503',
      '504'
    ];

    // Default non-retryable patterns
    const nonRetryablePatterns = [
      'invalid',
      'unauthorized',
      'forbidden',
      'not found',
      'bad request',
      '400',
      '401',
      '403',
      '404'
    ];

    // Check non-retryable patterns
    for (const pattern of nonRetryablePatterns) {
      if (errorMessage.includes(pattern)) {
        return false;
      }
    }

    // Check retryable patterns
    for (const pattern of retryablePatterns) {
      if (errorMessage.includes(pattern)) {
        return true;
      }
    }

    // Default to retryable for unknown errors
    return true;
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Advanced retry strategies
  async executeWithBackoffStrategy<T>(
    fn: () => Promise<T>,
    strategy: 'exponential' | 'linear' | 'fibonacci' | 'decorrelated'
  ): Promise<RetryResult<T>> {
    const originalConfig = { ...this.config };

    switch (strategy) {
      case 'linear':
        this.config.factor = 1;
        this.config.jitter = false;
        break;
      case 'fibonacci':
        // Fibonacci sequence for delays
        return this.executeWithFibonacciBackoff(fn);
      case 'decorrelated':
        // Decorrelated jitter backoff
        return this.executeWithDecorrelatedBackoff(fn);
      case 'exponential':
      default:
        // Use existing exponential config
        break;
    }

    const result = await this.execute(fn);
    this.config = originalConfig;
    return result;
  }

  private async executeWithFibonacciBackoff<T>(
    fn: () => Promise<T>
  ): Promise<RetryResult<T>> {
    const fibonacci = [1, 1, 2, 3, 5, 8, 13, 21, 34, 55];
    const startTime = Date.now();
    const retryHistory: RetryContext[] = [];
    let lastError: Error | undefined;

    for (let attempt = 1; attempt <= this.config.maxAttempts; attempt++) {
      const attemptStartTime = Date.now();

      try {
        if (attempt > 1) {
          const fibIndex = Math.min(attempt - 1, fibonacci.length - 1);
          const delay = fibonacci[fibIndex] * 1000;
          await this.delay(Math.min(delay, this.config.maxDelay));
        }

        const result = await this.executeWithTimeout(fn);
        
        return {
          success: true,
          result,
          attempts: attempt,
          duration: Date.now() - startTime,
          retryHistory
        };
      } catch (error: any) {
        lastError = error;
        retryHistory.push({
          attempt,
          totalAttempts: this.config.maxAttempts,
          delay: 0,
          error,
          startTime: attemptStartTime,
          duration: Date.now() - attemptStartTime
        });

        if (!this.isRetryable(error)) break;
      }
    }

    return {
      success: false,
      error: lastError,
      attempts: retryHistory.length,
      duration: Date.now() - startTime,
      retryHistory
    };
  }

  private async executeWithDecorrelatedBackoff<T>(
    fn: () => Promise<T>
  ): Promise<RetryResult<T>> {
    const startTime = Date.now();
    const retryHistory: RetryContext[] = [];
    let lastError: Error | undefined;
    let previousDelay = this.config.initialDelay;

    for (let attempt = 1; attempt <= this.config.maxAttempts; attempt++) {
      const attemptStartTime = Date.now();

      try {
        if (attempt > 1) {
          // Decorrelated jitter: delay = min(cap, random(base, previousDelay * 3))
          const minDelay = this.config.initialDelay;
          const maxDelay = Math.min(previousDelay * 3, this.config.maxDelay);
          const delay = minDelay + Math.random() * (maxDelay - minDelay);
          previousDelay = delay;
          await this.delay(delay);
        }

        const result = await this.executeWithTimeout(fn);
        
        return {
          success: true,
          result,
          attempts: attempt,
          duration: Date.now() - startTime,
          retryHistory
        };
      } catch (error: any) {
        lastError = error;
        retryHistory.push({
          attempt,
          totalAttempts: this.config.maxAttempts,
          delay: previousDelay,
          error,
          startTime: attemptStartTime,
          duration: Date.now() - attemptStartTime
        });

        if (!this.isRetryable(error)) break;
      }
    }

    return {
      success: false,
      error: lastError,
      attempts: retryHistory.length,
      duration: Date.now() - startTime,
      retryHistory
    };
  }

  // Public API
  getCircuitBreaker(): CircuitBreaker | undefined {
    return this.circuitBreaker;
  }

  updateConfig(config: Partial<RetryConfig>): void {
    this.config = { ...this.config, ...config } as Required<RetryConfig>;
  }

  resetCircuitBreaker(): void {
    if (this.circuitBreaker) {
      this.circuitBreaker.reset();
    }
  }

  destroy(): void {
    if (this.circuitBreaker) {
      this.circuitBreaker.destroy();
    }
    this.removeAllListeners();
  }
}

// Convenience function for one-off retries
export async function retry<T>(
  fn: () => Promise<T>,
  config?: RetryConfig
): Promise<T> {
  const manager = new RetryManager(config);
  const result = await manager.execute(fn);
  manager.destroy();

  if (result.success) {
    return result.result!;
  } else {
    throw result.error;
  }
}