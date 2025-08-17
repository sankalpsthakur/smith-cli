import { ChatMessage } from '../../src/core/llm/interface';

export class MockGoogleAPI {
  private responses: Map<string, any> = new Map();
  private callHistory: any[] = [];
  private shouldFail = false;
  private failureError: Error | null = null;
  
  constructor() {
    this.reset();
  }
  
  reset() {
    this.responses.clear();
    this.callHistory = [];
    this.shouldFail = false;
    this.failureError = null;
    this.setupDefaultResponses();
  }
  
  private setupDefaultResponses() {
    // Default responses for common queries
    this.responses.set('What is 2+2?', {
      candidates: [{
        content: {
          role: 'model',
          parts: [{ text: '2 + 2 equals 4.' }]
        }
      }]
    });
    
    this.responses.set('default', {
      candidates: [{
        content: {
          role: 'model',
          parts: [{ text: 'This is a default response.' }]
        }
      }]
    });
  }
  
  setResponse(query: string, response: any) {
    this.responses.set(query, response);
  }
  
  setFailure(error: Error) {
    this.shouldFail = true;
    this.failureError = error;
  }
  
  async generateContent(request: any): Promise<any> {
    this.callHistory.push({
      type: 'generateContent',
      request,
      timestamp: Date.now()
    });
    
    if (this.shouldFail && this.failureError) {
      throw this.failureError;
    }
    
    // Extract query from request
    const query = request.contents?.[0]?.parts?.[0]?.text || 'default';
    
    // Find matching response
    for (const [key, response] of this.responses.entries()) {
      if (query.includes(key) || key === 'default') {
        return response;
      }
    }
    
    return this.responses.get('default');
  }
  
  async streamGenerateContent(request: any): Promise<AsyncIterable<any>> {
    this.callHistory.push({
      type: 'streamGenerateContent',
      request,
      timestamp: Date.now()
    });
    
    if (this.shouldFail && this.failureError) {
      throw this.failureError;
    }
    
    const response = await this.generateContent(request);
    const text = response.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const words = text.split(' ');
    
    return {
      async *[Symbol.asyncIterator]() {
        for (const word of words) {
          yield {
            candidates: [{
              content: {
                parts: [{ text: word + ' ' }]
              }
            }]
          };
          await new Promise(resolve => setTimeout(resolve, 10));
        }
      }
    };
  }
  
  getCallHistory() {
    return this.callHistory;
  }
  
  getCallCount() {
    return this.callHistory.length;
  }
  
  getLastCall() {
    return this.callHistory[this.callHistory.length - 1];
  }
}

export class TestFixtures {
  static simpleConversation(): ChatMessage[] {
    return [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi! How can I help you?' },
      { role: 'user', content: 'What is the weather?' }
    ];
  }
  
  static toolCallingConversation(): ChatMessage[] {
    return [
      {
        role: 'system',
        content: 'You have access to tools. Use them when appropriate.'
      },
      { role: 'user', content: 'Calculate 15 * 7' }
    ];
  }
  
  static longConversation(): ChatMessage[] {
    const messages: ChatMessage[] = [];
    for (let i = 0; i < 20; i++) {
      messages.push(
        { role: 'user', content: `Question ${i}: What is ${i} + ${i}?` },
        { role: 'assistant', content: `${i} + ${i} equals ${i * 2}.` }
      );
    }
    return messages;
  }
  
  static complexMessage(): ChatMessage {
    return {
      role: 'user',
      content: [
        { type: 'text', text: 'Analyze this data:' },
        { type: 'text', text: JSON.stringify({ data: [1, 2, 3, 4, 5] }) }
      ]
    };
  }
  
  static toolDefinitions() {
    return [
      {
        name: 'calculate',
        description: 'Perform mathematical calculations',
        parameters: {
          type: 'object',
          properties: {
            expression: {
              type: 'string',
              description: 'Mathematical expression to evaluate'
            }
          },
          required: ['expression']
        }
      },
      {
        name: 'get_weather',
        description: 'Get weather information',
        parameters: {
          type: 'object',
          properties: {
            location: {
              type: 'string',
              description: 'City name'
            },
            unit: {
              type: 'string',
              enum: ['celsius', 'fahrenheit']
            }
          },
          required: ['location']
        }
      }
    ];
  }
  
  static mockToolResponse(toolName: string, args: any) {
    const responses: Record<string, (args: any) => any> = {
      calculate: (args) => {
        try {
          // Simple eval for testing - DO NOT USE IN PRODUCTION
          return { result: eval(args.expression) };
        } catch {
          return { error: 'Invalid expression' };
        }
      },
      get_weather: (args) => ({
        location: args.location,
        temperature: 22,
        unit: args.unit || 'celsius',
        condition: 'sunny'
      })
    };
    
    return responses[toolName]?.(args) || { error: 'Unknown tool' };
  }
}

export class PerformanceMonitor {
  private marks: Map<string, number> = new Map();
  private measures: Array<{ name: string; duration: number }> = new Array();
  
  mark(name: string) {
    this.marks.set(name, performance.now());
  }
  
  measure(name: string, startMark: string, endMark?: string) {
    const start = this.marks.get(startMark);
    const end = endMark ? this.marks.get(endMark) : performance.now();
    
    if (start === undefined || (endMark && end === undefined)) {
      throw new Error(`Mark not found: ${startMark} or ${endMark}`);
    }
    
    const duration = (end || performance.now()) - start;
    this.measures.push({ name, duration });
    return duration;
  }
  
  async measureAsync<T>(
    name: string,
    fn: () => Promise<T>
  ): Promise<{ result: T; duration: number }> {
    const start = performance.now();
    const result = await fn();
    const duration = performance.now() - start;
    this.measures.push({ name, duration });
    return { result, duration };
  }
  
  getReport() {
    const report: Record<string, any> = {};
    
    if (this.measures.length > 0) {
      const durations = this.measures.map(m => m.duration);
      report.totalMeasures = this.measures.length;
      report.avgDuration = durations.reduce((a, b) => a + b, 0) / durations.length;
      report.minDuration = Math.min(...durations);
      report.maxDuration = Math.max(...durations);
      report.measures = this.measures;
    }
    
    return report;
  }
  
  reset() {
    this.marks.clear();
    this.measures = [];
  }
}

export class RateLimiter {
  private requestTimes: number[] = [];
  private windowMs: number;
  private maxRequests: number;
  
  constructor(maxRequests = 10, windowMs = 60000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }
  
  async waitIfNeeded(): Promise<void> {
    const now = Date.now();
    
    // Remove old requests outside the window
    this.requestTimes = this.requestTimes.filter(
      time => now - time < this.windowMs
    );
    
    if (this.requestTimes.length >= this.maxRequests) {
      // Calculate wait time
      const oldestRequest = this.requestTimes[0];
      const waitTime = this.windowMs - (now - oldestRequest) + 100; // Add buffer
      
      if (waitTime > 0) {
        await new Promise(resolve => setTimeout(resolve, waitTime));
      }
    }
    
    this.requestTimes.push(Date.now());
  }
  
  reset() {
    this.requestTimes = [];
  }
}

export function createMockStream(chunks: string[]): ReadableStream {
  return new ReadableStream({
    async start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(new TextEncoder().encode(chunk));
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      controller.close();
    }
  });
}

export function parseToolCall(response: string): any {
  try {
    // Try to parse as JSON first
    return JSON.parse(response);
  } catch {
    // Try to extract JSON from the response
    const jsonMatch = response.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        return JSON.parse(jsonMatch[0]);
      } catch {
        // Fallback to manual parsing
        const toolMatch = response.match(/tool_use.*?name['":\s]+([^'",}\s]+)/);
        const argsMatch = response.match(/input['":\s]+(\{[^}]*\})/);
        
        if (toolMatch) {
          return {
            type: 'tool_use',
            name: toolMatch[1],
            input: argsMatch ? JSON.parse(argsMatch[1]) : {}
          };
        }
      }
    }
  }
  
  return null;
}

export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  maxRetries = 3,
  initialDelay = 1000
): Promise<T> {
  let lastError: Error | undefined;
  
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error as Error;
      
      if (i < maxRetries - 1) {
        const delay = initialDelay * Math.pow(2, i);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  
  throw lastError || new Error('Max retries exceeded');
}