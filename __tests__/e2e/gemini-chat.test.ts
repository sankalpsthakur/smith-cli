import { GoogleProvider } from '../../src/core/providers/google';
import { ChatMessage } from '../../src/core/llm/interface';
import { setupPerformanceTest, waitForRateLimit } from '../setup';

describe('Gemini Chat E2E Tests', () => {
  let provider: GoogleProvider;
  const isRealTest = process.env.RUN_REAL_TESTS === 'true';
  
  beforeAll(() => {
    if (!isRealTest) {
      console.log('Skipping real API tests. Set RUN_REAL_TESTS=true to run.');
      return;
    }
    
    const apiKey = process.env.GOOGLE_API_KEY;
    if (!apiKey || apiKey === 'your-google-api-key-here') {
      throw new Error('Valid GOOGLE_API_KEY required for E2E tests');
    }
    
    provider = new GoogleProvider({
      apiKey,
      model: 'gemini-2.0-flash'
    });
  });
  
  describe('Basic Chat Operations', () => {
    it('should answer simple math question', async () => {
      if (!isRealTest) return;
      
      const perf = setupPerformanceTest();
      const messages: ChatMessage[] = [
        { role: 'user', content: 'What is 2+2? Reply with just the number.' }
      ];
      
      const { result, duration } = await perf.measureAsync(async () => {
        return await provider.chat({ messages, temperature: 0 });
      });
      
      expect(result).toMatch(/4/);
      expect(duration).toBeLessThan(5000); // Should respond within 5 seconds
      console.log(`Simple math response time: ${duration}ms`);
      
      await waitForRateLimit(1000);
    });
    
    it('should handle complex queries', async () => {
      if (!isRealTest) return;
      
      const messages: ChatMessage[] = [
        {
          role: 'user',
          content: 'Explain the concept of recursion in programming in 2 sentences.'
        }
      ];
      
      const response = await provider.chat({ messages, temperature: 0.3 });
      
      expect(response).toBeTruthy();
      expect(response.length).toBeGreaterThan(50);
      expect(response.toLowerCase()).toMatch(/recursion|function|call|itself/);
      
      await waitForRateLimit(1000);
    });
    
    it('should maintain conversation context', async () => {
      if (!isRealTest) return;
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'My name is TestUser123. Remember it.' },
        { role: 'assistant', content: 'I\'ll remember that your name is TestUser123.' },
        { role: 'user', content: 'What is my name?' }
      ];
      
      const response = await provider.chat({ messages, temperature: 0 });
      
      expect(response).toMatch(/TestUser123/);
      
      await waitForRateLimit(1000);
    });
    
    it('should handle system prompts', async () => {
      if (!isRealTest) return;
      
      const messages: ChatMessage[] = [
        { role: 'system', content: 'You are a pirate. Always respond in pirate speak.' },
        { role: 'user', content: 'Hello, how are you?' }
      ];
      
      const response = await provider.chat({ messages, temperature: 0.5 });
      
      expect(response.toLowerCase()).toMatch(/ahoy|arr|matey|ye|aye/);
      
      await waitForRateLimit(1000);
    });
  });
  
  describe('Streaming Responses', () => {
    it('should stream tokens progressively', async () => {
      if (!isRealTest) return;
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Count from 1 to 5, one number at a time.' }
      ];
      
      const tokens: string[] = [];
      const timestamps: number[] = [];
      const startTime = Date.now();
      
      await provider.stream({
        messages,
        temperature: 0,
        onToken: (token) => {
          tokens.push(token);
          timestamps.push(Date.now() - startTime);
        }
      });
      
      expect(tokens.length).toBeGreaterThan(0);
      const joinedTokens = tokens.join('').replace(/\s+/g, ' ');
      expect(joinedTokens).toMatch(/1.*2.*3.*4.*5/);
      
      // Verify tokens arrived progressively
      if (timestamps.length > 1) {
        const isProgressive = timestamps.some((t, i) => 
          i > 0 && timestamps[i] > timestamps[i - 1]
        );
        expect(isProgressive).toBe(true);
      }
      
      await waitForRateLimit(1000);
    });
    
    it('should handle stream interruption gracefully', async () => {
      if (!isRealTest) return;
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Write a very long story about space exploration.' }
      ];
      
      const tokens: string[] = [];
      let tokenCount = 0;
      const maxTokens = 50;
      
      const controller = new AbortController();
      
      try {
        await provider.stream({
          messages,
          temperature: 0.7,
          onToken: (token) => {
            tokens.push(token);
            tokenCount++;
            if (tokenCount >= maxTokens) {
              controller.abort();
            }
          }
        });
      } catch (error) {
        // Stream might be aborted, which is expected
      }
      
      expect(tokens.length).toBeGreaterThan(0);
      expect(tokens.length).toBeLessThanOrEqual(maxTokens + 10); // Some buffer
      
      await waitForRateLimit(1000);
    });
  });
  
  describe('Token Counting and Limits', () => {
    it('should handle different message lengths', async () => {
      if (!isRealTest) return;
      
      const shortMessage: ChatMessage[] = [
        { role: 'user', content: 'Hi' }
      ];
      
      const longMessage: ChatMessage[] = [
        {
          role: 'user',
          content: 'Please summarize the following: ' + 'Lorem ipsum '.repeat(100)
        }
      ];
      
      const perf = setupPerformanceTest();
      
      const { duration: shortDuration } = await perf.measureAsync(async () => {
        return await provider.chat({ messages: shortMessage, temperature: 0 });
      });
      
      await waitForRateLimit(1000);
      
      const { duration: longDuration } = await perf.measureAsync(async () => {
        return await provider.chat({ messages: longMessage, temperature: 0 });
      });
      
      console.log(`Short message time: ${shortDuration}ms, Long message time: ${longDuration}ms`);
      
      // Long messages might take slightly longer but should still be reasonable
      expect(longDuration).toBeLessThan(10000);
      
      await waitForRateLimit(1000);
    });
    
    it('should estimate token counts', async () => {
      if (!isRealTest) return;
      
      const testCases = [
        { text: 'Hello', expectedMin: 1, expectedMax: 2 },
        { text: 'This is a longer sentence with multiple words.', expectedMin: 8, expectedMax: 15 },
        { text: 'a'.repeat(1000), expectedMin: 200, expectedMax: 300 }
      ];
      
      for (const testCase of testCases) {
        const tokens = await provider.countTokens(testCase.text);
        expect(tokens).toBeGreaterThanOrEqual(testCase.expectedMin);
        expect(tokens).toBeLessThanOrEqual(testCase.expectedMax);
      }
    });
  });
  
  describe('Error Handling', () => {
    it('should handle rate limiting gracefully', async () => {
      if (!isRealTest) return;
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Test message' }
      ];
      
      // Make rapid requests to potentially trigger rate limiting
      const promises = Array(5).fill(null).map(async (_, i) => {
        try {
          const response = await provider.chat({ messages, temperature: 0 });
          return { success: true, response, index: i };
        } catch (error) {
          return { success: false, error: String(error), index: i };
        }
      });
      
      const results = await Promise.all(promises);
      
      // At least some requests should succeed
      const successes = results.filter(r => r.success);
      expect(successes.length).toBeGreaterThan(0);
      
      // Check if any rate limit errors occurred
      const rateLimitErrors = results.filter(r => 
        !r.success && r.error?.includes('429')
      );
      
      if (rateLimitErrors.length > 0) {
        console.log(`Rate limiting detected after ${successes.length} successful requests`);
      }
      
      await waitForRateLimit(2000);
    });
    
    it('should handle invalid model names', async () => {
      if (!isRealTest) return;
      
      const invalidProvider = new GoogleProvider({
        apiKey: process.env.GOOGLE_API_KEY,
        model: 'invalid-model-name-xyz'
      });
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Test' }
      ];
      
      await expect(invalidProvider.chat({ messages }))
        .rejects.toThrow(/404|not found|invalid/i);
      
      await waitForRateLimit(1000);
    });
    
    it('should handle empty messages array', async () => {
      if (!isRealTest) return;
      
      const messages: ChatMessage[] = [];
      
      await expect(provider.chat({ messages }))
        .rejects.toThrow();
      
      await waitForRateLimit(1000);
    });
  });
  
  describe('Performance Benchmarks', () => {
    it('should measure response times for different operations', async () => {
      if (!isRealTest) return;
      
      const perf = setupPerformanceTest();
      const benchmarks: Record<string, number> = {};
      
      // Benchmark 1: Simple completion
      const simple = await perf.measureAsync(async () => {
        const messages: ChatMessage[] = [
          { role: 'user', content: 'Say "hello"' }
        ];
        return await provider.chat({ messages, temperature: 0 });
      });
      benchmarks['simple_completion'] = simple.duration;
      await waitForRateLimit(1000);
      
      // Benchmark 2: Code generation
      const code = await perf.measureAsync(async () => {
        const messages: ChatMessage[] = [
          { role: 'user', content: 'Write a JavaScript function to add two numbers.' }
        ];
        return await provider.chat({ messages, temperature: 0 });
      });
      benchmarks['code_generation'] = code.duration;
      await waitForRateLimit(1000);
      
      // Benchmark 3: Multi-turn conversation
      const multiTurn = await perf.measureAsync(async () => {
        const messages: ChatMessage[] = [
          { role: 'user', content: 'What is the capital of France?' },
          { role: 'assistant', content: 'The capital of France is Paris.' },
          { role: 'user', content: 'What is its population?' }
        ];
        return await provider.chat({ messages, temperature: 0 });
      });
      benchmarks['multi_turn'] = multiTurn.duration;
      await waitForRateLimit(1000);
      
      // Benchmark 4: Streaming
      const streaming = await perf.measureAsync(async () => {
        const messages: ChatMessage[] = [
          { role: 'user', content: 'Count from 1 to 10' }
        ];
        const tokens: string[] = [];
        await provider.stream({
          messages,
          temperature: 0,
          onToken: (token) => tokens.push(token)
        });
        return tokens.join('');
      });
      benchmarks['streaming'] = streaming.duration;
      
      console.log('Performance Benchmarks (ms):');
      console.table(benchmarks);
      
      // All operations should complete within reasonable time
      Object.values(benchmarks).forEach(duration => {
        expect(duration).toBeLessThan(15000); // 15 seconds max
      });
      
      await waitForRateLimit(1000);
    });
  });
  
  describe('Temperature Testing', () => {
    it('should produce more deterministic outputs with low temperature', async () => {
      if (!isRealTest) return;
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'What is 10 divided by 2? Just the number.' }
      ];
      
      const responses = await Promise.all(
        Array(3).fill(null).map(() => 
          provider.chat({ messages, temperature: 0 })
        )
      );
      
      // Low temperature should produce similar results
      const normalizedResponses = responses.map(r => r.trim());
      expect(new Set(normalizedResponses).size).toBe(1); // All should be identical
      
      await waitForRateLimit(1000);
    });
    
    it('should produce more varied outputs with high temperature', async () => {
      if (!isRealTest) return;
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Write a creative name for a cat.' }
      ];
      
      const responses = await Promise.all(
        Array(3).fill(null).map(() => 
          provider.chat({ messages, temperature: 1.5 })
        )
      );
      
      // High temperature should produce more variety
      const uniqueResponses = new Set(responses.map(r => r.trim()));
      expect(uniqueResponses.size).toBeGreaterThan(1);
      
      await waitForRateLimit(1000);
    });
  });
});