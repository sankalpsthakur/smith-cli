import { GoogleProvider } from '../../src/core/providers/google';
import { ChatMessage } from '../../src/core/llm/interface';

// Mock fetch globally
global.fetch = jest.fn();

describe('GoogleProvider', () => {
  let provider: GoogleProvider;
  const mockApiKey = 'test-api-key';
  
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.GOOGLE_API_KEY = mockApiKey;
    provider = new GoogleProvider({
      id: 'google-test',
      apiKey: mockApiKey
    });
  });
  
  afterEach(() => {
    delete process.env.GOOGLE_API_KEY;
  });
  
  describe('constructor', () => {
    it('should initialize with provided config', () => {
      const customProvider = new GoogleProvider({
        id: 'custom',
        apiKey: 'custom-key',
        baseUrl: 'https://custom.url',
        model: 'gemini-pro'
      });
      
      expect(customProvider.id).toBe('custom');
    });
    
    it('should use environment variable for API key', () => {
      process.env.GOOGLE_API_KEY = 'env-api-key';
      const envProvider = new GoogleProvider({});
      expect(envProvider.id).toBe('google');
    });
    
    it('should throw error if no API key provided', () => {
      delete process.env.GOOGLE_API_KEY;
      expect(() => new GoogleProvider({})).toThrow('Google API key is required');
    });
  });
  
  describe('chat', () => {
    const mockResponse = {
      candidates: [{
        content: {
          role: 'model',
          parts: [{ text: 'Hello! 2 + 2 equals 4.' }]
        },
        finishReason: 'STOP'
      }],
      usageMetadata: {
        promptTokenCount: 10,
        candidatesTokenCount: 8,
        totalTokenCount: 18
      }
    };
    
    beforeEach(() => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => mockResponse,
        text: async () => JSON.stringify(mockResponse)
      });
    });
    
    it('should make a simple chat request', async () => {
      const messages: ChatMessage[] = [
        { role: 'user', content: 'What is 2+2?' }
      ];
      
      const response = await provider.chat({
        messages,
        temperature: 0.5
      });
      
      expect(response).toBe('Hello! 2 + 2 equals 4.');
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('gemini-2.0-flash:generateContent'),
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: expect.stringContaining('"temperature":0.5')
        })
      );
    });
    
    it('should handle multi-turn conversations', async () => {
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi there!' },
        { role: 'user', content: 'How are you?' }
      ];
      
      await provider.chat({ messages });
      
      const callBody = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
      expect(callBody.contents).toHaveLength(3);
      expect(callBody.contents[0].role).toBe('user');
      expect(callBody.contents[1].role).toBe('model');
      expect(callBody.contents[2].role).toBe('user');
    });
    
    it('should handle system messages', async () => {
      const messages: ChatMessage[] = [
        { role: 'system', content: 'You are a helpful assistant.' },
        { role: 'user', content: 'Hello' }
      ];
      
      await provider.chat({ messages });
      
      const callBody = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
      // System messages are converted to user role in Gemini
      expect(callBody.contents[0].role).toBe('user');
      // System and user messages are merged since they have the same role
      expect(callBody.contents[0].parts).toHaveLength(2);
      expect(callBody.contents[0].parts[0].text).toContain('helpful assistant');
      expect(callBody.contents[0].parts[1].text).toBe('Hello');
    });
    
    it('should handle API errors', async () => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => 'Rate limit exceeded'
      });
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Test' }
      ];
      
      await expect(provider.chat({ messages }))
        .rejects.toThrow('Google API error (429): Rate limit exceeded');
    });
    
    it('should handle empty response', async () => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ candidates: [] })
      });
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Test' }
      ];
      
      await expect(provider.chat({ messages }))
        .rejects.toThrow('No response generated');
    });
  });
  
  describe('tool calling', () => {
    it('should convert tool definitions', async () => {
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
        { role: 'user', content: 'Calculate 2+2' }
      ];
      
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({
          candidates: [{
            content: {
              role: 'model',
              parts: [{ text: 'I will calculate that.' }]
            }
          }]
        })
      });
      
      await provider.chat({ messages, tools });
      
      const callBody = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
      expect(callBody.tools).toBeDefined();
      expect(callBody.tools[0].functionDeclarations[0].name).toBe('calculate');
    });
    
    it('should handle function call responses', async () => {
      const mockFunctionResponse = {
        candidates: [{
          content: {
            role: 'model',
            parts: [{
              functionCall: {
                name: 'calculate',
                args: { expression: '2+2' }
              }
            }]
          }
        }]
      };
      
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => mockFunctionResponse
      });
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Calculate 2+2' }
      ];
      
      const response = await provider.chat({ messages });
      
      expect(response).toContain('tool_use');
      expect(response).toContain('calculate');
      expect(response).toContain('2+2');
    });
    
    it('should handle parallel tool calls', async () => {
      const mockParallelCalls = {
        candidates: [{
          content: {
            role: 'model',
            parts: [
              {
                functionCall: {
                  name: 'calculate',
                  args: { expression: '2+2' }
                }
              },
              {
                functionCall: {
                  name: 'calculate',
                  args: { expression: '3+3' }
                }
              }
            ]
          }
        }]
      };
      
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => mockParallelCalls
      });
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Calculate 2+2 and 3+3' }
      ];
      
      const response = await provider.chat({ messages });
      
      // Should contain both function calls
      expect(response).toContain('2+2');
      expect(response).toContain('3+3');
    });
  });
  
  describe('streaming', () => {
    it('should stream responses', async () => {
      const chunks = [
        'data: {"candidates":[{"content":{"parts":[{"text":"Hello "}]}}]}\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"world!"}]}}]}\n',
        'data: [DONE]\n'
      ];
      
      const mockReader = {
        read: jest.fn()
          .mockResolvedValueOnce({ done: false, value: new TextEncoder().encode(chunks[0]) })
          .mockResolvedValueOnce({ done: false, value: new TextEncoder().encode(chunks[1]) })
          .mockResolvedValueOnce({ done: false, value: new TextEncoder().encode(chunks[2]) })
          .mockResolvedValueOnce({ done: true })
      };
      
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        body: {
          getReader: () => mockReader
        }
      });
      
      const tokens: string[] = [];
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Say hello' }
      ];
      
      await provider.stream({
        messages,
        onToken: (token) => tokens.push(token)
      });
      
      expect(tokens).toEqual(['Hello ', 'world!']);
    });
    
    it('should handle streaming errors', async () => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: false,
        status: 500,
        text: async () => 'Internal server error'
      });
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Test' }
      ];
      
      await expect(provider.stream({
        messages,
        onToken: jest.fn()
      })).rejects.toThrow('Google API error (500)');
    });
  });
  
  describe('message conversion', () => {
    it('should merge consecutive messages with same role', async () => {
      const messages: ChatMessage[] = [
        { role: 'user', content: 'First message' },
        { role: 'user', content: 'Second message' },
        { role: 'assistant', content: 'Response' }
      ];
      
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({
          candidates: [{
            content: { role: 'model', parts: [{ text: 'OK' }] }
          }]
        })
      });
      
      await provider.chat({ messages });
      
      const callBody = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
      expect(callBody.contents).toHaveLength(2);
      expect(callBody.contents[0].parts).toHaveLength(2);
    });
    
    it('should ensure conversation starts with user message', async () => {
      const messages: ChatMessage[] = [
        { role: 'assistant', content: 'I start first' },
        { role: 'user', content: 'User message' }
      ];
      
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({
          candidates: [{
            content: { role: 'model', parts: [{ text: 'OK' }] }
          }]
        })
      });
      
      await provider.chat({ messages });
      
      const callBody = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
      expect(callBody.contents[0].role).toBe('user');
      expect(callBody.contents[0].parts[0].text).toBe('Begin conversation.');
    });
  });
  
  describe('token counting', () => {
    it('should approximate token count', async () => {
      const text = 'This is a test message with some content.';
      const tokenCount = await provider.countTokens(text);
      
      // Rough approximation: 1 token ≈ 4 characters
      expect(tokenCount).toBeGreaterThan(8);
      expect(tokenCount).toBeLessThan(15);
    });
  });
  
  describe('error handling', () => {
    it('should handle network errors', async () => {
      (global.fetch as jest.Mock).mockRejectedValue(new Error('Network error'));
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Test' }
      ];
      
      await expect(provider.chat({ messages }))
        .rejects.toThrow('Network error');
    });
    
    it('should handle malformed JSON responses', async () => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => { throw new Error('Invalid JSON'); }
      });
      
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Test' }
      ];
      
      await expect(provider.chat({ messages }))
        .rejects.toThrow('Invalid JSON');
    });
  });
});