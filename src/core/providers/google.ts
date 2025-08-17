import { ChatMessage } from '../llm/interface.js';
import { LLMProvider } from './router.js';

export interface GoogleGenerateRequest {
  contents: GoogleContent[];
  generationConfig?: {
    temperature?: number;
    topK?: number;
    topP?: number;
    maxOutputTokens?: number;
    stopSequences?: string[];
  };
  tools?: GoogleTool[];
  toolConfig?: {
    functionCallingConfig?: {
      mode?: 'AUTO' | 'ANY' | 'NONE';
      allowedFunctionNames?: string[];
    };
  };
}

export interface GoogleContent {
  role: 'user' | 'model' | 'function';
  parts: GooglePart[];
}

export interface GooglePart {
  text?: string;
  functionCall?: {
    name: string;
    args: Record<string, any>;
  };
  functionResponse?: {
    name: string;
    response: Record<string, any>;
  };
}

export interface GoogleTool {
  functionDeclarations?: GoogleFunctionDeclaration[];
}

export interface GoogleFunctionDeclaration {
  name: string;
  description?: string;
  parameters?: {
    type: string;
    properties?: Record<string, any>;
    required?: string[];
  };
}

export interface GoogleGenerateResponse {
  candidates?: Array<{
    content?: GoogleContent;
    finishReason?: string;
    index?: number;
    safetyRatings?: Array<{
      category: string;
      probability: string;
    }>;
  }>;
  promptFeedback?: {
    safetyRatings?: Array<{
      category: string;
      probability: string;
    }>;
  };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export class GoogleProvider implements LLMProvider {
  public readonly id: string;
  private apiKey: string;
  private baseUrl: string;
  private defaultModel: string;

  constructor(config: {
    id?: string;
    apiKey?: string;
    baseUrl?: string;
    model?: string;
  }) {
    this.id = config.id || 'google';
    this.apiKey = config.apiKey || process.env.GOOGLE_API_KEY || '';
    this.baseUrl = config.baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
    this.defaultModel = config.model || 'gemini-2.0-flash';
    
    if (!this.apiKey) {
      throw new Error('Google API key is required. Set GOOGLE_API_KEY environment variable.');
    }
  }

  private convertMessages(messages: ChatMessage[]): GoogleContent[] {
    const contents: GoogleContent[] = [];
    
    for (const msg of messages) {
      const role = this.mapRole(msg.role);
      const parts: GooglePart[] = [];
      
      // ChatMessage content is always a string
      parts.push({ text: msg.content });
      
      // Gemini requires alternating user/model messages
      // Merge consecutive messages with same role
      if (contents.length > 0 && contents[contents.length - 1].role === role) {
        contents[contents.length - 1].parts.push(...parts);
      } else {
        contents.push({ role, parts });
      }
    }
    
    // Ensure conversation starts with user message
    if (contents.length > 0 && contents[0].role === 'model') {
      contents.unshift({
        role: 'user',
        parts: [{ text: 'Begin conversation.' }]
      });
    }
    
    return contents;
  }

  private mapRole(role: string): 'user' | 'model' {
    switch (role) {
      case 'user':
        return 'user';
      case 'assistant':
        return 'model';
      case 'system':
        // System messages should be treated as user messages with context
        return 'user';
      default:
        return 'user';
    }
  }

  private extractTools(messages: ChatMessage[]): GoogleTool[] | undefined {
    // Look for tool definitions in the messages
    for (const msg of messages) {
      if (msg.role === 'system' && typeof msg.content === 'string') {
        // Try to parse tool definitions from system message
        const toolMatch = msg.content.match(/Tools available:(.*?)(?:\n\n|$)/s);
        if (toolMatch) {
          try {
            const toolsJson = JSON.parse(toolMatch[1].trim());
            return this.convertTools(toolsJson);
          } catch (e) {
            // Not valid JSON, ignore
          }
        }
      }
    }
    return undefined;
  }

  private convertTools(tools: any[]): GoogleTool[] {
    if (!Array.isArray(tools)) return [];
    
    const functionDeclarations: GoogleFunctionDeclaration[] = tools.map(tool => ({
      name: tool.name || tool.function?.name,
      description: tool.description || tool.function?.description,
      parameters: tool.parameters || tool.function?.parameters || {
        type: 'object',
        properties: {}
      }
    }));
    
    return [{ functionDeclarations }];
  }

  async chat(args: {
    model?: string;
    messages: ChatMessage[];
    temperature?: number;
    tools?: any[];
  }): Promise<string> {
    const model = args.model || this.defaultModel;
    const endpoint = `${this.baseUrl}/models/${model}:generateContent?key=${this.apiKey}`;
    
    const contents = this.convertMessages(args.messages);
    const tools = args.tools ? this.convertTools(args.tools) : this.extractTools(args.messages);
    
    const request: GoogleGenerateRequest = {
      contents,
      generationConfig: {
        temperature: args.temperature ?? 0.7,
        maxOutputTokens: 8192,
      }
    };
    
    if (tools && tools.length > 0) {
      request.tools = tools;
      request.toolConfig = {
        functionCallingConfig: {
          mode: 'AUTO'
        }
      };
    }
    
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(request)
      });
      
      if (!response.ok) {
        const error = await response.text();
        throw new Error(`Google API error (${response.status}): ${error}`);
      }
      
      const data: GoogleGenerateResponse = await response.json();
      
      if (!data.candidates || data.candidates.length === 0) {
        throw new Error('No response generated');
      }
      
      const candidate = data.candidates[0];
      if (!candidate.content) {
        throw new Error('Empty response from model');
      }
      
      // Extract text or function calls from response
      const responseText = candidate.content.parts
        .map(part => {
          if (part.text) return part.text;
          if (part.functionCall) {
            return JSON.stringify({
              type: 'tool_use',
              name: part.functionCall.name,
              input: part.functionCall.args
            });
          }
          return '';
        })
        .join('');
      
      return responseText;
    } catch (error) {
      if (error instanceof Error) {
        throw error;
      }
      throw new Error(`Failed to call Google API: ${String(error)}`);
    }
  }

  async stream(args: {
    model?: string;
    messages: ChatMessage[];
    onToken: (token: string) => void;
    temperature?: number;
    tools?: any[];
  }): Promise<void> {
    const model = args.model || this.defaultModel;
    const endpoint = `${this.baseUrl}/models/${model}:streamGenerateContent?key=${this.apiKey}&alt=sse`;
    
    const contents = this.convertMessages(args.messages);
    const tools = args.tools ? this.convertTools(args.tools) : this.extractTools(args.messages);
    
    const request: GoogleGenerateRequest = {
      contents,
      generationConfig: {
        temperature: args.temperature ?? 0.7,
        maxOutputTokens: 8192,
      }
    };
    
    if (tools && tools.length > 0) {
      request.tools = tools;
      request.toolConfig = {
        functionCallingConfig: {
          mode: 'AUTO'
        }
      };
    }
    
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(request)
      });
      
      if (!response.ok) {
        const error = await response.text();
        throw new Error(`Google API error (${response.status}): ${error}`);
      }
      
      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error('No response body');
      }
      
      const decoder = new TextDecoder();
      let buffer = '';
      
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = line.slice(6);
            if (data === '[DONE]') continue;
            
            try {
              const json: GoogleGenerateResponse = JSON.parse(data);
              if (json.candidates && json.candidates[0]?.content?.parts) {
                for (const part of json.candidates[0].content.parts) {
                  if (part.text) {
                    args.onToken(part.text);
                  }
                }
              }
            } catch (e) {
              // Ignore parsing errors
            }
          }
        }
      }
    } catch (error) {
      if (error instanceof Error) {
        throw error;
      }
      throw new Error(`Failed to stream from Google API: ${String(error)}`);
    }
  }

  // Utility method to count tokens (approximate)
  async countTokens(text: string): Promise<number> {
    // Rough approximation: 1 token ≈ 4 characters for English text
    return Math.ceil(text.length / 4);
  }
}