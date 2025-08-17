/**
 * Message Format Converter for Different LLM Providers
 * 
 * This module handles the conversion of message formats between
 * the unified format and provider-specific formats.
 * 
 * @module core/llm/message-converter
 */

import type {
  Message,
  MessageContent,
  TextContent,
  ImageContent,
  ToolCallContent,
  ToolResultContent,
  ProviderType,
  ToolCall
} from './interfaces.js';
import { ToolTranslator } from './tool-translator.js';

/**
 * OpenAI message format
 */
interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool' | 'function';
  content: string | null | Array<{
    type: 'text' | 'image_url';
    text?: string;
    image_url?: {
      url: string;
      detail?: 'low' | 'high' | 'auto';
    };
  }>;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: {
      name: string;
      arguments: string;
    };
  }>;
  tool_call_id?: string;
}

/**
 * Anthropic message format
 */
interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | Array<{
    type: 'text' | 'image' | 'tool_use' | 'tool_result';
    text?: string;
    source?: {
      type: 'base64';
      media_type: string;
      data: string;
    };
    id?: string;
    name?: string;
    input?: Record<string, unknown>;
    tool_use_id?: string;
    content?: unknown;
    is_error?: boolean;
  }>;
}

/**
 * Google message format
 */
interface GoogleMessage {
  role: 'user' | 'model' | 'function';
  parts: Array<{
    text?: string;
    inlineData?: {
      mimeType: string;
      data: string;
    };
    functionCall?: {
      name: string;
      args: Record<string, unknown>;
    };
    functionResponse?: {
      name: string;
      response: unknown;
    };
  }>;
}

/**
 * Message converter class
 */
export class MessageConverter {
  /**
   * Convert unified message format to provider-specific format
   */
  static toProviderFormat(
    messages: Message[],
    provider: ProviderType
  ): unknown[] {
    switch (provider) {
      case 'openai':
      case 'azure':
        return this.toOpenAIFormat(messages);
      
      case 'anthropic':
        return this.toAnthropicFormat(messages);
      
      case 'google':
        return this.toGoogleFormat(messages);
      
      default:
        return messages;
    }
  }

  /**
   * Convert provider-specific format to unified format
   */
  static fromProviderFormat(
    messages: unknown[],
    provider: ProviderType
  ): Message[] {
    switch (provider) {
      case 'openai':
      case 'azure':
        return this.fromOpenAIFormat(messages as OpenAIMessage[]);
      
      case 'anthropic':
        return this.fromAnthropicFormat(messages as AnthropicMessage[]);
      
      case 'google':
        return this.fromGoogleFormat(messages as GoogleMessage[]);
      
      default:
        return messages as Message[];
    }
  }

  /**
   * Convert to OpenAI format
   */
  private static toOpenAIFormat(messages: Message[]): OpenAIMessage[] {
    const converted: OpenAIMessage[] = [];

    for (const message of messages) {
      // Handle system messages (Anthropic doesn't have system role)
      if (message.role === 'system') {
        converted.push({
          role: 'system',
          content: this.extractTextContent(message.content)
        });
        continue;
      }

      // Handle tool result messages
      if (message.role === 'tool') {
        const content = this.extractToolResultContent(message.content);
        if (content) {
          converted.push({
            role: 'tool',
            content: JSON.stringify(content.result),
            tool_call_id: content.toolCallId
          });
        }
        continue;
      }

      // Build OpenAI message
      const openAIMessage: OpenAIMessage = {
        role: message.role as OpenAIMessage['role'],
        content: null
      };

      // Handle different content types
      if (typeof message.content === 'string') {
        openAIMessage.content = message.content;
      } else if (Array.isArray(message.content)) {
        const parts: any[] = [];
        let toolCalls: OpenAIMessage['tool_calls'] = [];

        for (const content of message.content) {
          if (this.isTextContent(content)) {
            parts.push({ type: 'text', text: content.text });
          } else if (this.isImageContent(content)) {
            parts.push({
              type: 'image_url',
              image_url: {
                url: content.image,
                detail: 'auto'
              }
            });
          } else if (this.isToolCallContent(content)) {
            toolCalls = content.toolCalls.map(tc => ({
              id: tc.id,
              type: 'function' as const,
              function: {
                name: tc.name,
                arguments: JSON.stringify(tc.arguments)
              }
            }));
          }
        }

        if (parts.length > 0) {
          openAIMessage.content = parts.length === 1 && parts[0].type === 'text' 
            ? parts[0].text 
            : parts;
        }

        if (toolCalls.length > 0) {
          openAIMessage.tool_calls = toolCalls;
        }
      } else if (message.content && typeof message.content === 'object') {
        const content = message.content as MessageContent;
        
        if (this.isTextContent(content)) {
          openAIMessage.content = content.text;
        } else if (this.isImageContent(content)) {
          openAIMessage.content = [{
            type: 'image_url',
            image_url: {
              url: content.image,
              detail: 'auto'
            }
          }];
        } else if (this.isToolCallContent(content)) {
          openAIMessage.tool_calls = content.toolCalls.map(tc => ({
            id: tc.id,
            type: 'function' as const,
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments)
            }
          }));
        }
      }

      if (message.name) {
        openAIMessage.name = message.name;
      }

      converted.push(openAIMessage);
    }

    return converted;
  }

  /**
   * Convert to Anthropic format
   */
  private static toAnthropicFormat(messages: Message[]): AnthropicMessage[] {
    const converted: AnthropicMessage[] = [];
    let systemPrompt: string | undefined;

    for (const message of messages) {
      // Extract system messages and combine them
      if (message.role === 'system') {
        const text = this.extractTextContent(message.content);
        systemPrompt = systemPrompt ? `${systemPrompt}\n\n${text}` : text;
        continue;
      }

      // Anthropic uses 'user' role for tool results
      const role = message.role === 'tool' ? 'user' : 
                   message.role === 'assistant' ? 'assistant' : 'user';

      // Build Anthropic message
      const anthropicMessage: AnthropicMessage = {
        role: role as AnthropicMessage['role'],
        content: ''
      };

      // Handle different content types
      if (typeof message.content === 'string') {
        anthropicMessage.content = message.content;
      } else if (Array.isArray(message.content)) {
        const parts: any[] = [];

        for (const content of message.content) {
          if (this.isTextContent(content)) {
            parts.push({ type: 'text', text: content.text });
          } else if (this.isImageContent(content)) {
            const base64Data = this.extractBase64FromImage(content.image);
            parts.push({
              type: 'image',
              source: {
                type: 'base64',
                media_type: content.mimeType || 'image/jpeg',
                data: base64Data
              }
            });
          } else if (this.isToolCallContent(content)) {
            for (const toolCall of content.toolCalls) {
              parts.push({
                type: 'tool_use',
                id: toolCall.id,
                name: toolCall.name,
                input: toolCall.arguments
              });
            }
          } else if (this.isToolResultContent(content)) {
            parts.push({
              type: 'tool_result',
              tool_use_id: content.toolCallId,
              content: content.result,
              is_error: content.isError
            });
          }
        }

        anthropicMessage.content = parts;
      } else if (message.content && typeof message.content === 'object') {
        const content = message.content as MessageContent;
        
        if (this.isTextContent(content)) {
          anthropicMessage.content = content.text;
        } else if (this.isImageContent(content)) {
          const base64Data = this.extractBase64FromImage(content.image);
          anthropicMessage.content = [{
            type: 'image',
            source: {
              type: 'base64',
              media_type: content.mimeType || 'image/jpeg',
              data: base64Data
            }
          }];
        } else if (this.isToolCallContent(content)) {
          anthropicMessage.content = content.toolCalls.map(tc => ({
            type: 'tool_use' as const,
            id: tc.id,
            name: tc.name,
            input: tc.arguments
          }));
        } else if (this.isToolResultContent(content)) {
          anthropicMessage.content = [{
            type: 'tool_result',
            tool_use_id: content.toolCallId,
            content: content.result,
            is_error: content.isError
          }];
        }
      }

      converted.push(anthropicMessage);
    }

    // If we have a system prompt, prepend it to the first user message
    if (systemPrompt && converted.length > 0) {
      const firstMessage = converted[0];
      if (firstMessage.role === 'user') {
        if (typeof firstMessage.content === 'string') {
          firstMessage.content = `${systemPrompt}\n\n${firstMessage.content}`;
        } else if (Array.isArray(firstMessage.content)) {
          firstMessage.content.unshift({
            type: 'text',
            text: systemPrompt
          });
        }
      } else {
        // Insert a user message with the system prompt
        converted.unshift({
          role: 'user',
          content: systemPrompt
        });
      }
    }

    return converted;
  }

  /**
   * Convert to Google format
   */
  private static toGoogleFormat(messages: Message[]): GoogleMessage[] {
    const converted: GoogleMessage[] = [];
    let systemContext: string | undefined;

    for (const message of messages) {
      // Handle system messages
      if (message.role === 'system') {
        const text = this.extractTextContent(message.content);
        systemContext = systemContext ? `${systemContext}\n\n${text}` : text;
        continue;
      }

      // Map roles
      const role = message.role === 'assistant' ? 'model' :
                   message.role === 'tool' || message.role === 'function' ? 'function' :
                   'user';

      // Build Google message
      const googleMessage: GoogleMessage = {
        role: role as GoogleMessage['role'],
        parts: []
      };

      // Handle different content types
      if (typeof message.content === 'string') {
        googleMessage.parts.push({ text: message.content });
      } else if (Array.isArray(message.content)) {
        for (const content of message.content) {
          if (this.isTextContent(content)) {
            googleMessage.parts.push({ text: content.text });
          } else if (this.isImageContent(content)) {
            const base64Data = this.extractBase64FromImage(content.image);
            googleMessage.parts.push({
              inlineData: {
                mimeType: content.mimeType || 'image/jpeg',
                data: base64Data
              }
            });
          } else if (this.isToolCallContent(content)) {
            for (const toolCall of content.toolCalls) {
              googleMessage.parts.push({
                functionCall: {
                  name: toolCall.name,
                  args: toolCall.arguments
                }
              });
            }
          } else if (this.isToolResultContent(content)) {
            googleMessage.parts.push({
              functionResponse: {
                name: content.toolCallId,
                response: content.result
              }
            });
          }
        }
      } else if (message.content && typeof message.content === 'object') {
        const content = message.content as MessageContent;
        
        if (this.isTextContent(content)) {
          googleMessage.parts.push({ text: content.text });
        } else if (this.isImageContent(content)) {
          const base64Data = this.extractBase64FromImage(content.image);
          googleMessage.parts.push({
            inlineData: {
              mimeType: content.mimeType || 'image/jpeg',
              data: base64Data
            }
          });
        } else if (this.isToolCallContent(content)) {
          for (const toolCall of content.toolCalls) {
            googleMessage.parts.push({
              functionCall: {
                name: toolCall.name,
                args: toolCall.arguments
              }
            });
          }
        } else if (this.isToolResultContent(content)) {
          googleMessage.parts.push({
            functionResponse: {
              name: content.toolCallId,
              response: content.result
            }
          });
        }
      }

      converted.push(googleMessage);
    }

    // Prepend system context to first user message if present
    if (systemContext && converted.length > 0 && converted[0].role === 'user') {
      converted[0].parts.unshift({ text: systemContext });
    }

    return converted;
  }

  /**
   * Convert from OpenAI format
   */
  private static fromOpenAIFormat(messages: OpenAIMessage[]): Message[] {
    return messages.map(msg => {
      const message: Message = {
        role: msg.role === 'function' ? 'tool' : msg.role,
        content: ''
      };

      // Handle content
      if (typeof msg.content === 'string') {
        message.content = msg.content;
      } else if (Array.isArray(msg.content)) {
        const contents: MessageContent[] = [];
        
        for (const part of msg.content) {
          if (part.type === 'text' && part.text) {
            contents.push({ type: 'text', text: part.text });
          } else if (part.type === 'image_url' && part.image_url) {
            contents.push({
              type: 'image',
              image: part.image_url.url
            });
          }
        }

        message.content = contents.length === 1 && contents[0].type === 'text'
          ? contents[0].text
          : contents;
      }

      // Handle tool calls
      if (msg.tool_calls) {
        const toolCalls = ToolTranslator.fromProviderToolCalls(msg.tool_calls, 'openai');
        message.content = {
          type: 'tool_call',
          toolCalls
        };
      }

      // Handle tool results
      if (msg.role === 'tool' && msg.tool_call_id) {
        message.content = {
          type: 'tool_result',
          toolCallId: msg.tool_call_id,
          result: msg.content ? JSON.parse(msg.content as string) : null
        };
      }

      if (msg.name) {
        message.name = msg.name;
      }

      return message;
    });
  }

  /**
   * Convert from Anthropic format
   */
  private static fromAnthropicFormat(messages: AnthropicMessage[]): Message[] {
    return messages.map(msg => {
      const message: Message = {
        role: msg.role === 'user' ? 'user' : 'assistant',
        content: ''
      };

      if (typeof msg.content === 'string') {
        message.content = msg.content;
      } else if (Array.isArray(msg.content)) {
        const contents: MessageContent[] = [];
        
        for (const part of msg.content) {
          if (part.type === 'text' && part.text) {
            contents.push({ type: 'text', text: part.text });
          } else if (part.type === 'image' && part.source) {
            contents.push({
              type: 'image',
              image: `data:${part.source.media_type};base64,${part.source.data}`,
              mimeType: part.source.media_type
            });
          } else if (part.type === 'tool_use' && part.id && part.name) {
            const toolCall: ToolCall = {
              id: part.id,
              name: part.name,
              arguments: part.input || {},
              type: 'tool'
            };
            contents.push({
              type: 'tool_call',
              toolCalls: [toolCall]
            });
          } else if (part.type === 'tool_result' && part.tool_use_id) {
            contents.push({
              type: 'tool_result',
              toolCallId: part.tool_use_id,
              result: part.content,
              isError: part.is_error
            });
          }
        }

        if (contents.length === 1) {
          if (contents[0].type === 'text') {
            message.content = (contents[0] as TextContent).text;
          } else {
            message.content = contents[0];
          }
        } else {
          message.content = contents;
        }
      }

      return message;
    });
  }

  /**
   * Convert from Google format
   */
  private static fromGoogleFormat(messages: GoogleMessage[]): Message[] {
    return messages.map(msg => {
      const message: Message = {
        role: msg.role === 'model' ? 'assistant' : 
              msg.role === 'function' ? 'tool' : 'user',
        content: ''
      };

      const contents: MessageContent[] = [];
      
      for (const part of msg.parts) {
        if (part.text) {
          contents.push({ type: 'text', text: part.text });
        } else if (part.inlineData) {
          contents.push({
            type: 'image',
            image: `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`,
            mimeType: part.inlineData.mimeType
          });
        } else if (part.functionCall) {
          const toolCall: ToolCall = {
            id: `call_${part.functionCall.name}`,
            name: part.functionCall.name,
            arguments: part.functionCall.args,
            type: 'function'
          };
          contents.push({
            type: 'tool_call',
            toolCalls: [toolCall]
          });
        } else if (part.functionResponse) {
          contents.push({
            type: 'tool_result',
            toolCallId: part.functionResponse.name,
            result: part.functionResponse.response
          });
        }
      }

      if (contents.length === 1 && contents[0].type === 'text') {
        message.content = (contents[0] as TextContent).text;
      } else if (contents.length > 0) {
        message.content = contents;
      }

      return message;
    });
  }

  /**
   * Helper: Extract text content
   */
  private static extractTextContent(content: Message['content']): string {
    if (typeof content === 'string') {
      return content;
    }
    
    if (Array.isArray(content)) {
      return content
        .filter(c => this.isTextContent(c))
        .map(c => (c as TextContent).text)
        .join('\n');
    }
    
    if (content && typeof content === 'object' && this.isTextContent(content as MessageContent)) {
      return (content as TextContent).text;
    }
    
    return '';
  }

  /**
   * Helper: Extract tool result content
   */
  private static extractToolResultContent(content: Message['content']): ToolResultContent | null {
    if (content && typeof content === 'object' && !Array.isArray(content)) {
      const mc = content as MessageContent;
      if (this.isToolResultContent(mc)) {
        return mc;
      }
    }
    
    if (Array.isArray(content)) {
      const toolResult = content.find(c => this.isToolResultContent(c));
      return toolResult ? toolResult as ToolResultContent : null;
    }
    
    return null;
  }

  /**
   * Helper: Extract base64 data from image
   */
  private static extractBase64FromImage(image: string): string {
    if (image.startsWith('data:')) {
      const parts = image.split(',');
      return parts[1] || '';
    }
    // Assume it's already base64
    return image;
  }

  /**
   * Type guards (local implementations)
   */
  private static isTextContent(content: MessageContent): content is TextContent {
    return content.type === 'text';
  }

  private static isImageContent(content: MessageContent): content is ImageContent {
    return content.type === 'image';
  }

  private static isToolCallContent(content: MessageContent): content is ToolCallContent {
    return content.type === 'tool_call';
  }

  private static isToolResultContent(content: MessageContent): content is ToolResultContent {
    return content.type === 'tool_result';
  }
}