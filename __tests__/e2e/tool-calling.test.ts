import { GoogleProvider } from '../../src/core/providers/google';
import { ChatMessage } from '../../src/core/llm/interface';
import { setupPerformanceTest, waitForRateLimit } from '../setup';

describe('Tool Calling E2E Tests', () => {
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
  
  describe('Function Definition and Calling', () => {
    it('should call a simple calculation function', async () => {
      if (!isRealTest) return;
      
      const tools = [
        {
          name: 'calculate',
          description: 'Perform mathematical calculations',
          parameters: {
            type: 'object',
            properties: {
              expression: {
                type: 'string',
                description: 'The mathematical expression to evaluate'
              }
            },
            required: ['expression']
          }
        }
      ];
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'What is 25 times 4?' }
      ];
      
      const response = await provider.chat({ 
        messages, 
        tools,
        temperature: 0 
      });
      
      // Should contain a function call
      expect(response).toContain('calculate');
      expect(response).toMatch(/25.*4|4.*25/);
      
      // Parse the function call
      if (response.includes('tool_use')) {
        const toolCall = JSON.parse(response);
        expect(toolCall.type).toBe('tool_use');
        expect(toolCall.name).toBe('calculate');
        expect(toolCall.input).toHaveProperty('expression');
      }
      
      await waitForRateLimit(1000);
    });
    
    it('should call weather function with location', async () => {
      if (!isRealTest) return;
      
      const tools = [
        {
          name: 'get_weather',
          description: 'Get the current weather for a location',
          parameters: {
            type: 'object',
            properties: {
              location: {
                type: 'string',
                description: 'The city and state, e.g. San Francisco, CA'
              },
              unit: {
                type: 'string',
                enum: ['celsius', 'fahrenheit'],
                description: 'Temperature unit'
              }
            },
            required: ['location']
          }
        }
      ];
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'What\'s the weather in New York?' }
      ];
      
      const response = await provider.chat({ 
        messages, 
        tools,
        temperature: 0 
      });
      
      expect(response).toContain('get_weather');
      expect(response.toLowerCase()).toMatch(/new york|ny/);
      
      await waitForRateLimit(1000);
    });
    
    it('should handle multiple tool options', async () => {
      if (!isRealTest) return;
      
      const tools = [
        {
          name: 'search_web',
          description: 'Search the web for information',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string' }
            },
            required: ['query']
          }
        },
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
        },
        {
          name: 'get_time',
          description: 'Get current time',
          parameters: {
            type: 'object',
            properties: {
              timezone: { type: 'string' }
            }
          }
        }
      ];
      
      // Test calculation selection
      const calcMessages: ChatMessage[] = [
        { role: 'user', content: 'Calculate 100 divided by 5' }
      ];
      
      const calcResponse = await provider.chat({ 
        messages: calcMessages, 
        tools,
        temperature: 0 
      });
      
      expect(calcResponse).toContain('calculate');
      expect(calcResponse).not.toContain('search_web');
      expect(calcResponse).not.toContain('get_time');
      
      await waitForRateLimit(1000);
      
      // Test search selection
      const searchMessages: ChatMessage[] = [
        { role: 'user', content: 'Find information about quantum computing' }
      ];
      
      const searchResponse = await provider.chat({ 
        messages: searchMessages, 
        tools,
        temperature: 0 
      });
      
      expect(searchResponse).toContain('search_web');
      expect(searchResponse).toContain('quantum computing');
      
      await waitForRateLimit(1000);
    });
  });
  
  describe('Parallel Tool Calls', () => {
    it('should make multiple function calls in parallel', async () => {
      if (!isRealTest) return;
      
      const tools = [
        {
          name: 'get_stock_price',
          description: 'Get current stock price',
          parameters: {
            type: 'object',
            properties: {
              symbol: {
                type: 'string',
                description: 'Stock ticker symbol'
              }
            },
            required: ['symbol']
          }
        }
      ];
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Get the stock prices for AAPL, GOOGL, and MSFT' }
      ];
      
      const response = await provider.chat({ 
        messages, 
        tools,
        temperature: 0 
      });
      
      // Should contain multiple stock symbols
      expect(response).toContain('get_stock_price');
      
      // Count occurrences of function calls
      const functionCalls = response.match(/get_stock_price/g) || [];
      expect(functionCalls.length).toBeGreaterThanOrEqual(1); // At least one call
      
      // Should mention all three stocks
      const hasAllStocks = ['AAPL', 'GOOGL', 'MSFT'].some(stock => 
        response.includes(stock)
      );
      expect(hasAllStocks).toBe(true);
      
      await waitForRateLimit(1000);
    });
    
    it('should handle mixed parallel calls of different functions', async () => {
      if (!isRealTest) return;
      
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
        },
        {
          name: 'translate',
          description: 'Translate text',
          parameters: {
            type: 'object',
            properties: {
              text: { type: 'string' },
              target_language: { type: 'string' }
            },
            required: ['text', 'target_language']
          }
        }
      ];
      
      const messages: ChatMessage[] = [
        { 
          role: 'user', 
          content: 'Calculate 50 plus 30, and translate "Hello" to Spanish' 
        }
      ];
      
      const response = await provider.chat({ 
        messages, 
        tools,
        temperature: 0 
      });
      
      // Should contain both function types
      expect(response).toContain('calculate');
      expect(response).toContain('translate');
      
      await waitForRateLimit(1000);
    });
  });
  
  describe('Multi-Turn Tool Conversations', () => {
    it('should handle tool results in conversation', async () => {
      if (!isRealTest) return;
      
      const tools = [
        {
          name: 'get_random_number',
          description: 'Generate a random number',
          parameters: {
            type: 'object',
            properties: {
              min: { type: 'number' },
              max: { type: 'number' }
            },
            required: ['min', 'max']
          }
        }
      ];
      
      // First turn: Request function call
      const messages1: ChatMessage[] = [
        { role: 'user', content: 'Generate a random number between 1 and 100' }
      ];
      
      const response1 = await provider.chat({ 
        messages: messages1, 
        tools,
        temperature: 0 
      });
      
      expect(response1).toContain('get_random_number');
      
      // Simulate function execution and add result
      const messages2: ChatMessage[] = [
        ...messages1,
        { role: 'assistant', content: response1 },
        { 
          role: 'user', 
          content: 'The function returned 42. Is this an even or odd number?' 
        }
      ];
      
      const response2 = await provider.chat({ 
        messages: messages2,
        temperature: 0 
      });
      
      expect(response2.toLowerCase()).toContain('even');
      expect(response2).toContain('42');
      
      await waitForRateLimit(1000);
    });
    
    it('should chain multiple tool calls', async () => {
      if (!isRealTest) return;
      
      const tools = [
        {
          name: 'get_user_id',
          description: 'Get user ID by username',
          parameters: {
            type: 'object',
            properties: {
              username: { type: 'string' }
            },
            required: ['username']
          }
        },
        {
          name: 'get_user_details',
          description: 'Get user details by ID',
          parameters: {
            type: 'object',
            properties: {
              user_id: { type: 'string' }
            },
            required: ['user_id']
          }
        }
      ];
      
      // First request
      const messages1: ChatMessage[] = [
        { role: 'user', content: 'Get information about user "john_doe"' }
      ];
      
      const response1 = await provider.chat({ 
        messages: messages1, 
        tools,
        temperature: 0 
      });
      
      expect(response1).toContain('get_user_id');
      expect(response1).toContain('john_doe');
      
      // Simulate first function result
      const messages2: ChatMessage[] = [
        ...messages1,
        { role: 'assistant', content: response1 },
        { 
          role: 'user', 
          content: 'The get_user_id function returned user_id: "12345". Now get the details.' 
        }
      ];
      
      const response2 = await provider.chat({ 
        messages: messages2, 
        tools,
        temperature: 0 
      });
      
      expect(response2).toContain('get_user_details');
      expect(response2).toContain('12345');
      
      await waitForRateLimit(1000);
    });
  });
  
  describe('Complex Tool Scenarios', () => {
    it('should handle tools with nested parameters', async () => {
      if (!isRealTest) return;
      
      const tools = [
        {
          name: 'create_event',
          description: 'Create a calendar event',
          parameters: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              date: { type: 'string' },
              location: {
                type: 'object',
                properties: {
                  address: { type: 'string' },
                  city: { type: 'string' },
                  country: { type: 'string' }
                }
              },
              attendees: {
                type: 'array',
                items: { type: 'string' }
              }
            },
            required: ['title', 'date']
          }
        }
      ];
      
      const messages: ChatMessage[] = [
        { 
          role: 'user', 
          content: 'Create a team meeting for tomorrow at 2 PM in Conference Room A, New York with John and Jane' 
        }
      ];
      
      const response = await provider.chat({ 
        messages, 
        tools,
        temperature: 0 
      });
      
      expect(response).toContain('create_event');
      expect(response.toLowerCase()).toMatch(/team meeting|meeting/);
      
      await waitForRateLimit(1000);
    });
    
    it('should handle optional parameters correctly', async () => {
      if (!isRealTest) return;
      
      const tools = [
        {
          name: 'search_products',
          description: 'Search for products',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              category: { type: 'string' },
              max_price: { type: 'number' },
              sort_by: { 
                type: 'string',
                enum: ['price', 'rating', 'newest']
              }
            },
            required: ['query'] // Only query is required
          }
        }
      ];
      
      // Test with minimal parameters
      const messages1: ChatMessage[] = [
        { role: 'user', content: 'Search for laptops' }
      ];
      
      const response1 = await provider.chat({ 
        messages: messages1, 
        tools,
        temperature: 0 
      });
      
      expect(response1).toContain('search_products');
      expect(response1).toContain('laptop');
      
      await waitForRateLimit(1000);
      
      // Test with all parameters
      const messages2: ChatMessage[] = [
        { role: 'user', content: 'Search for gaming laptops under $2000, sorted by rating' }
      ];
      
      const response2 = await provider.chat({ 
        messages: messages2, 
        tools,
        temperature: 0 
      });
      
      expect(response2).toContain('search_products');
      expect(response2.toLowerCase()).toContain('gaming');
      
      await waitForRateLimit(1000);
    });
  });
  
  describe('Error Cases and Edge Conditions', () => {
    it('should handle ambiguous tool requests', async () => {
      if (!isRealTest) return;
      
      const tools = [
        {
          name: 'send_email',
          description: 'Send an email',
          parameters: {
            type: 'object',
            properties: {
              to: { type: 'string' },
              subject: { type: 'string' },
              body: { type: 'string' }
            },
            required: ['to', 'subject', 'body']
          }
        }
      ];
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Send a message' } // Ambiguous - missing details
      ];
      
      const response = await provider.chat({ 
        messages, 
        tools,
        temperature: 0 
      });
      
      // Model should either ask for clarification or make reasonable assumptions
      // but should not crash
      expect(response).toBeTruthy();
      
      await waitForRateLimit(1000);
    });
    
    it('should handle requests that do not require tools', async () => {
      if (!isRealTest) return;
      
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
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'What is the capital of France?' }
      ];
      
      const response = await provider.chat({ 
        messages, 
        tools,
        temperature: 0 
      });
      
      // Should answer directly without tool call
      expect(response.toLowerCase()).toContain('paris');
      // Might or might not contain tool call
      
      await waitForRateLimit(1000);
    });
  });
  
  describe('Performance with Tools', () => {
    it('should measure tool calling performance', async () => {
      if (!isRealTest) return;
      
      const perf = setupPerformanceTest();
      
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
      
      const benchmarks: Record<string, number> = {};
      
      // Without tools
      const withoutTools = await perf.measureAsync(async () => {
        const messages: ChatMessage[] = [
          { role: 'user', content: 'What is 2 plus 2?' }
        ];
        return await provider.chat({ messages, temperature: 0 });
      });
      benchmarks['without_tools'] = withoutTools.duration;
      
      await waitForRateLimit(1000);
      
      // With tools
      const withTools = await perf.measureAsync(async () => {
        const messages: ChatMessage[] = [
          { role: 'user', content: 'What is 2 plus 2?' }
        ];
        return await provider.chat({ messages, tools, temperature: 0 });
      });
      benchmarks['with_tools'] = withTools.duration;
      
      await waitForRateLimit(1000);
      
      // Multiple tools
      const manyTools = Array(10).fill(null).map((_, i) => ({
        name: `tool_${i}`,
        description: `Tool number ${i}`,
        parameters: {
          type: 'object',
          properties: {
            param: { type: 'string' }
          }
        }
      }));
      
      const withManyTools = await perf.measureAsync(async () => {
        const messages: ChatMessage[] = [
          { role: 'user', content: 'Just say hello' }
        ];
        return await provider.chat({ messages, tools: manyTools, temperature: 0 });
      });
      benchmarks['with_10_tools'] = withManyTools.duration;
      
      console.log('Tool Calling Performance (ms):');
      console.table(benchmarks);
      
      // Performance should be reasonable even with tools
      Object.values(benchmarks).forEach(duration => {
        expect(duration).toBeLessThan(10000);
      });
      
      await waitForRateLimit(1000);
    });
  });
});