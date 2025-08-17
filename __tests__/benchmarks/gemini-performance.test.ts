import { GoogleProvider } from '../../src/core/providers/google';
import { ChatMessage } from '../../src/core/llm/interface';
import { PerformanceMonitor } from '../utils/test-helpers';

describe('Gemini Performance Benchmarks', () => {
  let provider: GoogleProvider;
  let monitor: PerformanceMonitor;
  const isRealTest = process.env.RUN_REAL_TESTS === 'true';
  
  beforeAll(() => {
    if (!isRealTest) {
      console.log('Skipping benchmarks. Set RUN_REAL_TESTS=true to run.');
      return;
    }
    
    const apiKey = process.env.GOOGLE_API_KEY;
    if (!apiKey || apiKey === 'your-google-api-key-here') {
      throw new Error('Valid GOOGLE_API_KEY required for benchmarks');
    }
    
    provider = new GoogleProvider({
      apiKey,
      model: 'gemini-2.0-flash'
    });
    
    monitor = new PerformanceMonitor();
  });
  
  afterAll(() => {
    if (!isRealTest) return;
    
    const report = monitor.getReport();
    console.log('\n=== Performance Benchmark Results ===');
    console.table(report.measures);
    console.log(`\nAverage Duration: ${report.avgDuration?.toFixed(2)}ms`);
    console.log(`Min Duration: ${report.minDuration?.toFixed(2)}ms`);
    console.log(`Max Duration: ${report.maxDuration?.toFixed(2)}ms`);
  });
  
  describe('Response Time Benchmarks', () => {
    it('should measure token generation speed', async () => {
      if (!isRealTest) return;
      
      const testCases = [
        { tokens: 10, prompt: 'Count to 5' },
        { tokens: 50, prompt: 'Write a haiku about coding' },
        { tokens: 100, prompt: 'Explain recursion in one paragraph' },
        { tokens: 200, prompt: 'Write a short story about a robot' }
      ];
      
      for (const testCase of testCases) {
        const messages: ChatMessage[] = [
          { role: 'user', content: testCase.prompt }
        ];
        
        const { result, duration } = await monitor.measureAsync(
          `generate_${testCase.tokens}_tokens`,
          async () => provider.chat({ messages, temperature: 0.5 })
        );
        
        const tokensGenerated = await provider.countTokens(result);
        const tokensPerSecond = (tokensGenerated / duration) * 1000;
        
        console.log(`${testCase.tokens} tokens: ${tokensPerSecond.toFixed(2)} tokens/sec`);
        
        // Gemini should generate at least 10 tokens per second
        expect(tokensPerSecond).toBeGreaterThan(10);
        
        // Wait to avoid rate limiting
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    });
    
    it('should measure cold start vs warm responses', async () => {
      if (!isRealTest) return;
      
      // Cold start (first request)
      const coldMessages: ChatMessage[] = [
        { role: 'user', content: 'Say hello' }
      ];
      
      const { duration: coldDuration } = await monitor.measureAsync(
        'cold_start',
        async () => provider.chat({ messages: coldMessages, temperature: 0 })
      );
      
      await new Promise(resolve => setTimeout(resolve, 500));
      
      // Warm requests (subsequent requests)
      const warmDurations: number[] = [];
      
      for (let i = 0; i < 3; i++) {
        const { duration } = await monitor.measureAsync(
          `warm_request_${i}`,
          async () => provider.chat({ messages: coldMessages, temperature: 0 })
        );
        warmDurations.push(duration);
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      
      const avgWarmDuration = warmDurations.reduce((a, b) => a + b, 0) / warmDurations.length;
      
      console.log(`Cold start: ${coldDuration.toFixed(2)}ms`);
      console.log(`Avg warm: ${avgWarmDuration.toFixed(2)}ms`);
      
      // Warm requests should generally be faster or similar
      // (may not always be true due to network variance)
      expect(avgWarmDuration).toBeLessThan(coldDuration * 1.5);
    });
    
    it('should measure streaming vs non-streaming performance', async () => {
      if (!isRealTest) return;
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Count from 1 to 20, one number per line' }
      ];
      
      // Non-streaming
      const { duration: nonStreamDuration } = await monitor.measureAsync(
        'non_streaming',
        async () => provider.chat({ messages, temperature: 0 })
      );
      
      await new Promise(resolve => setTimeout(resolve, 1000));
      
      // Streaming
      let firstTokenTime = 0;
      let lastTokenTime = 0;
      const streamStart = Date.now();
      
      const { duration: streamDuration } = await monitor.measureAsync(
        'streaming',
        async () => {
          await provider.stream({
            messages,
            temperature: 0,
            onToken: (token) => {
              const now = Date.now() - streamStart;
              if (firstTokenTime === 0) firstTokenTime = now;
              lastTokenTime = now;
            }
          });
        }
      );
      
      console.log(`Non-streaming: ${nonStreamDuration.toFixed(2)}ms`);
      console.log(`Streaming total: ${streamDuration.toFixed(2)}ms`);
      console.log(`Time to first token: ${firstTokenTime}ms`);
      console.log(`Time to last token: ${lastTokenTime}ms`);
      
      // Streaming should start delivering tokens faster
      expect(firstTokenTime).toBeLessThan(nonStreamDuration);
    });
  });
  
  describe('Concurrency Benchmarks', () => {
    it('should measure parallel request handling', async () => {
      if (!isRealTest) return;
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'What is 2+2?' }
      ];
      
      // Sequential requests
      const sequentialStart = Date.now();
      for (let i = 0; i < 3; i++) {
        await provider.chat({ messages, temperature: 0 });
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const sequentialDuration = Date.now() - sequentialStart;
      
      await new Promise(resolve => setTimeout(resolve, 1000));
      
      // Parallel requests
      const parallelStart = Date.now();
      await Promise.all([
        provider.chat({ messages, temperature: 0 }),
        provider.chat({ messages, temperature: 0 }),
        provider.chat({ messages, temperature: 0 })
      ]);
      const parallelDuration = Date.now() - parallelStart;
      
      console.log(`Sequential (3 requests): ${sequentialDuration}ms`);
      console.log(`Parallel (3 requests): ${parallelDuration}ms`);
      console.log(`Speedup: ${(sequentialDuration / parallelDuration).toFixed(2)}x`);
      
      // Parallel should be faster
      expect(parallelDuration).toBeLessThan(sequentialDuration);
    });
  });
  
  describe('Context Length Benchmarks', () => {
    it('should measure performance with different context lengths', async () => {
      if (!isRealTest) return;
      
      const baseMessage = 'The quick brown fox jumps over the lazy dog. ';
      
      const contextSizes = [
        { name: 'small', multiplier: 10 },
        { name: 'medium', multiplier: 50 },
        { name: 'large', multiplier: 100 }
      ];
      
      for (const size of contextSizes) {
        const context = baseMessage.repeat(size.multiplier);
        const messages: ChatMessage[] = [
          { role: 'system', content: context },
          { role: 'user', content: 'Summarize the context in 5 words' }
        ];
        
        const { duration } = await monitor.measureAsync(
          `context_${size.name}`,
          async () => provider.chat({ messages, temperature: 0 })
        );
        
        const contextTokens = await provider.countTokens(context);
        console.log(`${size.name} context (${contextTokens} tokens): ${duration.toFixed(2)}ms`);
        
        // Larger contexts should still complete in reasonable time
        expect(duration).toBeLessThan(10000); // 10 seconds max
        
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    });
  });
  
  describe('Tool Calling Performance', () => {
    it('should measure tool calling overhead', async () => {
      if (!isRealTest) return;
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'What is 15 times 7?' }
      ];
      
      const tools = [
        {
          name: 'calculate',
          description: 'Perform calculations',
          parameters: {
            type: 'object',
            properties: {
              expression: { type: 'string' }
            },
            required: ['expression']
          }
        }
      ];
      
      // Without tools
      const { duration: withoutTools } = await monitor.measureAsync(
        'without_tools',
        async () => provider.chat({ messages, temperature: 0 })
      );
      
      await new Promise(resolve => setTimeout(resolve, 1000));
      
      // With tools
      const { duration: withTools } = await monitor.measureAsync(
        'with_tools',
        async () => provider.chat({ messages, tools, temperature: 0 })
      );
      
      const overhead = ((withTools - withoutTools) / withoutTools) * 100;
      
      console.log(`Without tools: ${withoutTools.toFixed(2)}ms`);
      console.log(`With tools: ${withTools.toFixed(2)}ms`);
      console.log(`Tool overhead: ${overhead.toFixed(2)}%`);
      
      // Tool calling shouldn't add more than 100% overhead
      expect(overhead).toBeLessThan(100);
    });
  });
});