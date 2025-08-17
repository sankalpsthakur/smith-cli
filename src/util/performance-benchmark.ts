/**
 * Performance benchmarking suite for Smith CLI
 * 
 * This module provides comprehensive performance testing and metrics collection
 * for measuring optimization improvements.
 */

import { performance, PerformanceObserver } from 'perf_hooks';
import { spawn } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import path from 'path';

export interface BenchmarkResult {
  name: string;
  duration: number;
  memoryUsage: NodeJS.MemoryUsage;
  timestamp: number;
  metadata?: any;
}

export interface BenchmarkSuite {
  name: string;
  results: BenchmarkResult[];
  summary: {
    averageDuration: number;
    minDuration: number;
    maxDuration: number;
    standardDeviation: number;
    averageMemory: number;
  };
}

export class PerformanceBenchmark {
  private results: Map<string, BenchmarkResult[]> = new Map();
  private observer: PerformanceObserver;

  constructor() {
    this.observer = new PerformanceObserver((list) => {
      const entries = list.getEntries();
      for (const entry of entries) {
        this.recordMetric(entry.name, entry.duration, {
          startTime: entry.startTime,
          entryType: entry.entryType
        });
      }
    });
    this.observer.observe({ entryTypes: ['measure', 'mark'] });
  }

  // Mark the start of a performance measurement
  mark(name: string): void {
    performance.mark(`${name}-start`);
  }

  // Mark the end and measure performance
  measure(name: string, metadata?: any): number {
    const endMark = `${name}-end`;
    performance.mark(endMark);
    performance.measure(name, `${name}-start`, endMark);
    
    const entries = performance.getEntriesByName(name, 'measure');
    const latestEntry = entries[entries.length - 1];
    
    this.recordMetric(name, latestEntry.duration, metadata);
    return latestEntry.duration;
  }

  // Time a function execution
  async time<T>(name: string, fn: () => Promise<T>, metadata?: any): Promise<{ result: T; duration: number }> {
    const startMemory = process.memoryUsage();
    const start = performance.now();
    
    try {
      const result = await fn();
      const duration = performance.now() - start;
      const endMemory = process.memoryUsage();
      
      this.recordMetric(name, duration, {
        ...metadata,
        memoryDelta: {
          heapUsed: endMemory.heapUsed - startMemory.heapUsed,
          heapTotal: endMemory.heapTotal - startMemory.heapTotal,
          external: endMemory.external - startMemory.external
        }
      });
      
      return { result, duration };
    } catch (error) {
      const duration = performance.now() - start;
      this.recordMetric(name, duration, { ...metadata, error: error.message });
      throw error;
    }
  }

  // Time a synchronous function
  timeSync<T>(name: string, fn: () => T, metadata?: any): { result: T; duration: number } {
    const startMemory = process.memoryUsage();
    const start = performance.now();
    
    try {
      const result = fn();
      const duration = performance.now() - start;
      const endMemory = process.memoryUsage();
      
      this.recordMetric(name, duration, {
        ...metadata,
        memoryDelta: {
          heapUsed: endMemory.heapUsed - startMemory.heapUsed,
          heapTotal: endMemory.heapTotal - startMemory.heapTotal,
          external: endMemory.external - startMemory.external
        }
      });
      
      return { result, duration };
    } catch (error) {
      const duration = performance.now() - start;
      this.recordMetric(name, duration, { ...metadata, error: error.message });
      throw error;
    }
  }

  private recordMetric(name: string, duration: number, metadata?: any): void {
    const result: BenchmarkResult = {
      name,
      duration,
      memoryUsage: process.memoryUsage(),
      timestamp: Date.now(),
      metadata
    };

    if (!this.results.has(name)) {
      this.results.set(name, []);
    }
    this.results.get(name)!.push(result);
  }

  // Get results for a specific test
  getResults(name: string): BenchmarkResult[] {
    return this.results.get(name) || [];
  }

  // Get summary statistics for a test
  getSummary(name: string): BenchmarkSuite {
    const results = this.getResults(name);
    
    if (results.length === 0) {
      return {
        name,
        results: [],
        summary: {
          averageDuration: 0,
          minDuration: 0,
          maxDuration: 0,
          standardDeviation: 0,
          averageMemory: 0
        }
      };
    }

    const durations = results.map(r => r.duration);
    const memoryUsages = results.map(r => r.memoryUsage.heapUsed);
    
    const averageDuration = durations.reduce((a, b) => a + b, 0) / durations.length;
    const minDuration = Math.min(...durations);
    const maxDuration = Math.max(...durations);
    const averageMemory = memoryUsages.reduce((a, b) => a + b, 0) / memoryUsages.length;
    
    // Calculate standard deviation
    const variance = durations.reduce((acc, duration) => {
      return acc + Math.pow(duration - averageDuration, 2);
    }, 0) / durations.length;
    const standardDeviation = Math.sqrt(variance);

    return {
      name,
      results,
      summary: {
        averageDuration,
        minDuration,
        maxDuration,
        standardDeviation,
        averageMemory
      }
    };
  }

  // Get all results
  getAllSummaries(): BenchmarkSuite[] {
    return Array.from(this.results.keys()).map(name => this.getSummary(name));
  }

  // Clear results
  clear(): void {
    this.results.clear();
    performance.clearMarks();
    performance.clearMeasures();
  }

  // Export results to file
  async exportResults(filePath: string): Promise<void> {
    const summaries = this.getAllSummaries();
    const data = {
      timestamp: new Date().toISOString(),
      summaries,
      systemInfo: {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        memory: process.memoryUsage()
      }
    };
    
    await fs.writeFile(filePath, JSON.stringify(data, null, 2));
  }
}

// CLI-specific benchmarks
export class CLIBenchmarks {
  private benchmark: PerformanceBenchmark;
  private cliPath: string;

  constructor(cliPath: string = './dist/cli.cjs') {
    this.benchmark = new PerformanceBenchmark();
    this.cliPath = cliPath;
  }

  // Benchmark CLI startup time
  async benchmarkStartup(iterations: number = 10): Promise<BenchmarkSuite> {
    for (let i = 0; i < iterations; i++) {
      await this.benchmark.time(`startup-${i}`, async () => {
        return new Promise<void>((resolve, reject) => {
          const start = performance.now();
          const child = spawn('node', [this.cliPath, '--version'], {
            stdio: 'pipe'
          });

          child.on('close', (code) => {
            if (code === 0) {
              resolve();
            } else {
              reject(new Error(`CLI exited with code ${code}`));
            }
          });

          child.on('error', reject);
        });
      }, { iteration: i });
    }

    return this.benchmark.getSummary('startup');
  }

  // Benchmark bundle loading time
  async benchmarkBundleLoad(iterations: number = 5): Promise<BenchmarkSuite> {
    for (let i = 0; i < iterations; i++) {
      await this.benchmark.time(`bundle-load-${i}`, async () => {
        // Clear require cache to simulate fresh load
        Object.keys(require.cache).forEach(key => {
          if (key.includes('smith-cli')) {
            delete require.cache[key];
          }
        });

        // Dynamic import to measure loading time
        await import(path.resolve(this.cliPath));
      }, { iteration: i });
    }

    return this.benchmark.getSummary('bundle-load');
  }

  // Benchmark memory usage over time
  async benchmarkMemoryUsage(durationMs: number = 30000): Promise<BenchmarkResult[]> {
    const results: BenchmarkResult[] = [];
    const interval = 1000; // Sample every second
    const samples = Math.floor(durationMs / interval);

    for (let i = 0; i < samples; i++) {
      await new Promise(resolve => setTimeout(resolve, interval));
      
      const memoryUsage = process.memoryUsage();
      results.push({
        name: 'memory-usage',
        duration: i * interval,
        memoryUsage,
        timestamp: Date.now(),
        metadata: { sample: i }
      });
    }

    return results;
  }

  // Benchmark command execution times
  async benchmarkCommands(): Promise<{ [command: string]: BenchmarkSuite }> {
    const commands = [
      ['--help'],
      ['--version'],
      ['config', 'check'],
      ['diagnose']
    ];

    const results: { [command: string]: BenchmarkSuite } = {};

    for (const cmd of commands) {
      const cmdName = cmd.join('-');
      
      for (let i = 0; i < 5; i++) {
        await this.benchmark.time(`${cmdName}-${i}`, async () => {
          return new Promise<void>((resolve, reject) => {
            const child = spawn('node', [this.cliPath, ...cmd], {
              stdio: 'pipe'
            });

            child.on('close', (code) => {
              if (code === 0) {
                resolve();
              } else {
                reject(new Error(`Command failed with code ${code}`));
              }
            });

            child.on('error', reject);
          });
        }, { command: cmd, iteration: i });
      }

      results[cmdName] = this.benchmark.getSummary(cmdName);
    }

    return results;
  }

  // Compare performance before and after optimization
  async comparePerformance(
    beforeResults: string, 
    afterResults: string
  ): Promise<{ improvements: any; regressions: any }> {
    const before = JSON.parse(await fs.readFile(beforeResults, 'utf-8'));
    const after = JSON.parse(await fs.readFile(afterResults, 'utf-8'));

    const improvements: any = {};
    const regressions: any = {};

    for (const beforeSuite of before.summaries) {
      const afterSuite = after.summaries.find((s: any) => s.name === beforeSuite.name);
      
      if (afterSuite) {
        const improvement = (beforeSuite.summary.averageDuration - afterSuite.summary.averageDuration) / beforeSuite.summary.averageDuration * 100;
        
        if (improvement > 5) { // More than 5% improvement
          improvements[beforeSuite.name] = {
            before: beforeSuite.summary.averageDuration,
            after: afterSuite.summary.averageDuration,
            improvement: `${improvement.toFixed(2)}%`,
            speedup: `${(beforeSuite.summary.averageDuration / afterSuite.summary.averageDuration).toFixed(2)}x`
          };
        } else if (improvement < -5) { // More than 5% regression
          regressions[beforeSuite.name] = {
            before: beforeSuite.summary.averageDuration,
            after: afterSuite.summary.averageDuration,
            regression: `${Math.abs(improvement).toFixed(2)}%`,
            slowdown: `${(afterSuite.summary.averageDuration / beforeSuite.summary.averageDuration).toFixed(2)}x`
          };
        }
      }
    }

    return { improvements, regressions };
  }

  // Get benchmark instance
  getBenchmark(): PerformanceBenchmark {
    return this.benchmark;
  }
}

// Export singleton instance
export const benchmark = new PerformanceBenchmark();
export const cliBenchmarks = new CLIBenchmarks();

// Performance testing utilities
export async function runFullBenchmarkSuite(outputDir: string = './benchmarks'): Promise<void> {
  console.log('🚀 Starting comprehensive performance benchmark suite...\n');

  try {
    await fs.mkdir(outputDir, { recursive: true });
  } catch (error) {
    // Directory might already exist
  }

  // Startup performance
  console.log('📊 Benchmarking startup performance...');
  const startupResults = await cliBenchmarks.benchmarkStartup(10);
  console.log(`   Average startup time: ${startupResults.summary.averageDuration.toFixed(2)}ms`);

  // Bundle loading
  console.log('📦 Benchmarking bundle loading...');
  const bundleResults = await cliBenchmarks.benchmarkBundleLoad(5);
  console.log(`   Average bundle load time: ${bundleResults.summary.averageDuration.toFixed(2)}ms`);

  // Command execution
  console.log('⚡ Benchmarking command execution...');
  const commandResults = await cliBenchmarks.benchmarkCommands();
  for (const [cmd, result] of Object.entries(commandResults)) {
    console.log(`   ${cmd}: ${result.summary.averageDuration.toFixed(2)}ms`);
  }

  // Memory usage
  console.log('🧠 Benchmarking memory usage...');
  const memoryResults = await cliBenchmarks.benchmarkMemoryUsage(10000);
  const avgMemory = memoryResults.reduce((sum, r) => sum + r.memoryUsage.heapUsed, 0) / memoryResults.length;
  console.log(`   Average memory usage: ${(avgMemory / 1024 / 1024).toFixed(2)}MB`);

  // Export results
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = path.join(outputDir, `benchmark-${timestamp}.json`);
  
  await cliBenchmarks.getBenchmark().exportResults(filename);
  console.log(`\n✅ Benchmark complete! Results saved to: ${filename}`);
}