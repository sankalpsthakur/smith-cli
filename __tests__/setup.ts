/// <reference types="jest" />
import dotenv from 'dotenv';
import path from 'path';

// Load test environment variables
dotenv.config({ path: path.resolve(process.cwd(), '.env.test') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

// Global test setup
beforeAll(() => {
  // Set default timeout for all tests
  jest.setTimeout(30000);
  
  // Suppress console logs in tests unless DEBUG is set
  if (!process.env.DEBUG) {
    global.console = {
      ...console,
      log: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
  }
});

// Cleanup after all tests
afterAll(async () => {
  // Clean up any open handles
  await new Promise(resolve => setTimeout(resolve, 500));
});

// Mock timers for performance tests
export const setupPerformanceTest = () => {
  const startTime = Date.now();
  return {
    getElapsedTime: () => Date.now() - startTime,
    measureAsync: async <T>(fn: () => Promise<T>): Promise<{ result: T; duration: number }> => {
      const start = Date.now();
      const result = await fn();
      const duration = Date.now() - start;
      return { result, duration };
    }
  };
};

// Test utilities
export const mockApiResponse = (data: any, status = 200) => {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
    headers: new Headers({
      'content-type': 'application/json'
    })
  });
};

// Environment variable helpers
export const withEnv = (env: Record<string, string>, fn: () => void | Promise<void>) => {
  const originalEnv = { ...process.env };
  Object.assign(process.env, env);
  try {
    return fn();
  } finally {
    process.env = originalEnv;
  }
};

// Rate limit helpers
export const waitForRateLimit = async (ms = 1000) => {
  if (process.env.SKIP_RATE_LIMITS !== 'true') {
    await new Promise(resolve => setTimeout(resolve, ms));
  }
};