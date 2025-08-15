import { Readable, Transform, pipeline } from 'stream';
import { promisify } from 'util';
import OpenAI from 'openai';
import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';

const pipelineAsync = promisify(pipeline);

export interface StreamConfig {
  bufferSize?: number;
  highWaterMark?: number;
  timeout?: number;
  abortSignal?: AbortSignal;
  retryAttempts?: number;
}

export interface StreamSession {
  sessionId: string;
  config: StreamConfig;
  outputStream: Transform;
  abort: () => void;
  metrics: StreamMetrics;
}

export class StreamMetrics {
  private startTime: number = Date.now();
  private tokensReceived: number = 0;
  private chunksProcessed: number = 0;
  private errors: Error[] = [];

  recordToken(): void {
    this.tokensReceived++;
  }

  recordChunk(): void {
    this.chunksProcessed++;
  }

  recordError(error: Error): void {
    this.errors.push(error);
  }

  getStats() {
    const duration = Date.now() - this.startTime;
    return {
      duration,
      tokensReceived: this.tokensReceived,
      chunksProcessed: this.chunksProcessed,
      tokensPerSecond: this.tokensReceived / (duration / 1000),
      errors: this.errors.length,
    };
  }
}

export class BackpressureTransform extends Transform {
  private buffer: any[] = [];
  private isPaused = false;
  private pauseCount = 0;

  constructor(private maxBufferSize = 1000) {
    super({ objectMode: true });
  }

  _transform(chunk: any, encoding: string, callback: Function) {
    this.buffer.push(chunk);

    if (this.buffer.length >= this.maxBufferSize) {
      this.isPaused = true;
      this.pauseCount++;
      this.emit('backpressure', { 
        bufferSize: this.buffer.length, 
        pauseCount: this.pauseCount 
      });
      
      // Apply backpressure with exponential backoff
      const delay = Math.min(100 * Math.pow(2, Math.min(this.pauseCount, 5)), 3000);
      setTimeout(() => {
        this.isPaused = false;
        this.flushBuffer();
        callback();
      }, delay);
    } else {
      this.push(chunk);
      callback();
    }
  }

  private flushBuffer(): void {
    while (this.buffer.length > 0 && !this.isPaused) {
      const chunk = this.buffer.shift();
      this.push(chunk);
    }
  }

  _flush(callback: Function) {
    this.flushBuffer();
    callback();
  }
}

export class StreamManager extends EventEmitter {
  private activeStreams: Map<string, StreamSession> = new Map();
  private connectionPool: ConnectionPool;

  constructor(private client: OpenAI) {
    super();
    this.connectionPool = new ConnectionPool(5); // Max 5 concurrent streams
  }

  async createStream(
    params: OpenAI.Chat.ChatCompletionCreateParams,
    config: StreamConfig = {}
  ): Promise<StreamSession> {
    const sessionId = randomUUID();
    const metrics = new StreamMetrics();
    const abortController = new AbortController();
    
    // Merge abort signals if provided
    if (config.abortSignal) {
      config.abortSignal.addEventListener('abort', () => abortController.abort());
    }

    const outputStream = new Transform({
      objectMode: true,
      transform(chunk, encoding, callback) {
        metrics.recordChunk();
        this.push(chunk);
        callback();
      }
    });

    const session: StreamSession = {
      sessionId,
      config,
      outputStream,
      abort: () => {
        abortController.abort();
        this.activeStreams.delete(sessionId);
        this.emit('stream:aborted', sessionId);
      },
      metrics,
    };

    this.activeStreams.set(sessionId, session);
    
    try {
      const connection = await this.connectionPool.acquire();
      
      const stream = await this.client.chat.completions.create({
        ...params,
        stream: true,
        stream_options: { include_usage: true }
      });

      // Create backpressure handler
      const backpressureTransform = new BackpressureTransform(config.bufferSize || 500);
      
      backpressureTransform.on('backpressure', (info) => {
        this.emit('stream:backpressure', { sessionId, ...info });
      });

      // Process stream with timeout handling
      const timeoutId = config.timeout ? setTimeout(() => {
        session.abort();
        this.emit('stream:timeout', sessionId);
      }, config.timeout) : null;

      // Start processing in background
      this.processStream(stream, session, backpressureTransform, connection, timeoutId);

      return session;
    } catch (error) {
      await this.handleInitError(sessionId, error as Error);
      throw error;
    }
  }

  private async processStream(
    stream: AsyncIterable<OpenAI.Chat.ChatCompletionChunk>,
    session: StreamSession,
    backpressureTransform: BackpressureTransform,
    connection: any,
    timeoutId: NodeJS.Timeout | null
  ): Promise<void> {
    try {
      for await (const chunk of stream) {
        if (!this.activeStreams.has(session.sessionId)) {
          // Stream was aborted
          break;
        }

        // Process chunk through backpressure transform
        await new Promise<void>((resolve, reject) => {
          backpressureTransform.write(chunk, (err?: Error) => {
            if (err) reject(err);
            else resolve();
          });
        });

        // Forward to output stream
        session.outputStream.write(chunk);
        
        // Record metrics
        if (chunk.choices?.[0]?.delta?.content) {
          session.metrics.recordToken();
        }
      }

      // Stream completed successfully
      session.outputStream.end();
      this.emit('stream:complete', session.sessionId, session.metrics.getStats());
    } catch (error) {
      session.metrics.recordError(error as Error);
      this.emit('stream:error', session.sessionId, error);
      session.outputStream.destroy(error as Error);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      this.connectionPool.release(connection);
      this.activeStreams.delete(session.sessionId);
    }
  }

  async abort(sessionId: string): Promise<void> {
    const session = this.activeStreams.get(sessionId);
    if (session) {
      session.abort();
    }
  }

  async abortAll(): Promise<void> {
    const promises = Array.from(this.activeStreams.keys()).map(id => this.abort(id));
    await Promise.all(promises);
  }

  private async handleInitError(sessionId: string, error: Error): Promise<void> {
    this.activeStreams.delete(sessionId);
    this.emit('stream:init-error', sessionId, error);
  }

  getActiveStreams(): string[] {
    return Array.from(this.activeStreams.keys());
  }

  getStreamMetrics(sessionId: string): any | null {
    const session = this.activeStreams.get(sessionId);
    return session ? session.metrics.getStats() : null;
  }
}

class ConnectionPool {
  private available: number;
  private waiting: Array<(value: any) => void> = [];

  constructor(private maxConnections: number) {
    this.available = maxConnections;
  }

  async acquire(): Promise<any> {
    if (this.available > 0) {
      this.available--;
      return { id: randomUUID() };
    }

    // Wait for a connection to become available
    return new Promise((resolve) => {
      this.waiting.push(resolve);
    });
  }

  release(connection: any): void {
    const waiter = this.waiting.shift();
    if (waiter) {
      waiter(connection);
    } else {
      this.available++;
    }
  }
}