/**
 * Tool Format Translator for Different LLM Providers
 * 
 * This module handles the conversion of tool definitions and tool calls
 * between different provider formats (OpenAI, Anthropic, Google, Azure).
 * 
 * @module core/llm/tool-translator
 */

import type {
  ToolDefinition,
  ToolCall,
  ToolResult,
  JsonSchema,
  ProviderType,
  Message,
  MessageContent,
  ToolCallContent,
  ToolResultContent
} from './interfaces.js';

/**
 * OpenAI-specific tool format
 */
interface OpenAITool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/**
 * OpenAI tool call format
 */
interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string; // JSON string
  };
}

/**
 * Anthropic-specific tool format
 */
interface AnthropicTool {
  name: string;
  description: string;
  input_schema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

/**
 * Anthropic tool use format
 */
interface AnthropicToolUse {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

/**
 * Google (Gemini) function declaration
 */
interface GoogleFunctionDeclaration {
  name: string;
  description: string;
  parameters?: {
    type: string;
    properties: Record<string, unknown>;
    required?: string[];
  };
}

/**
 * Google function call
 */
interface GoogleFunctionCall {
  name: string;
  args: Record<string, unknown>;
}

/**
 * Azure follows OpenAI format but with potential extensions
 */
type AzureTool = OpenAITool & {
  // Azure-specific extensions if any
  azureExtensions?: Record<string, unknown>;
};

/**
 * Tool format translator class
 */
export class ToolTranslator {
  /**
   * Convert unified tool definition to provider-specific format
   */
  static toProviderFormat(
    tools: ToolDefinition[],
    provider: ProviderType
  ): unknown[] {
    switch (provider) {
      case 'openai':
        return tools.map(tool => this.toOpenAIFormat(tool));
      
      case 'anthropic':
        return tools.map(tool => this.toAnthropicFormat(tool));
      
      case 'google':
        return tools.map(tool => this.toGoogleFormat(tool));
      
      case 'azure':
        return tools.map(tool => this.toAzureFormat(tool));
      
      default:
        // For unsupported providers, return the original format
        return tools;
    }
  }

  /**
   * Convert provider-specific tool calls to unified format
   */
  static fromProviderToolCalls(
    toolCalls: unknown[],
    provider: ProviderType
  ): ToolCall[] {
    switch (provider) {
      case 'openai':
      case 'azure':
        return (toolCalls as OpenAIToolCall[]).map(tc => 
          this.fromOpenAIToolCall(tc)
        );
      
      case 'anthropic':
        return (toolCalls as AnthropicToolUse[]).map(tc => 
          this.fromAnthropicToolCall(tc)
        );
      
      case 'google':
        return (toolCalls as GoogleFunctionCall[]).map((tc, index) => 
          this.fromGoogleToolCall(tc, index)
        );
      
      default:
        return toolCalls as ToolCall[];
    }
  }

  /**
   * Convert tool results to provider-specific message format
   */
  static toolResultToMessage(
    result: ToolResult,
    provider: ProviderType
  ): Message {
    const content: ToolResultContent = {
      type: 'tool_result',
      toolCallId: result.toolCallId,
      result: result.result,
      isError: result.isError
    };

    switch (provider) {
      case 'openai':
      case 'azure':
        return {
          role: 'tool',
          content: JSON.stringify(result.result),
          name: result.toolCallId,
          metadata: {
            toolCallId: result.toolCallId,
            isError: result.isError,
            executionTime: result.executionTime
          }
        };
      
      case 'anthropic':
        return {
          role: 'user', // Anthropic uses user role for tool results
          content: [{
            type: 'tool_result',
            toolCallId: result.toolCallId,
            result: result.result,
            isError: result.isError
          }]
        };
      
      case 'google':
        return {
          role: 'function',
          content: JSON.stringify({
            name: result.toolCallId,
            response: result.result
          })
        };
      
      default:
        return {
          role: 'tool',
          content: content
        };
    }
  }

  /**
   * Convert to OpenAI tool format
   */
  private static toOpenAIFormat(tool: ToolDefinition): OpenAITool {
    return {
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: this.jsonSchemaToOpenAI(tool.parameters)
      }
    };
  }

  /**
   * Convert to Anthropic tool format
   */
  private static toAnthropicFormat(tool: ToolDefinition): AnthropicTool {
    const parameters = this.jsonSchemaToAnthropic(tool.parameters);
    return {
      name: tool.name,
      description: tool.description,
      input_schema: {
        type: 'object',
        properties: parameters.properties || {},
        required: parameters.required
      }
    };
  }

  /**
   * Convert to Google format
   */
  private static toGoogleFormat(tool: ToolDefinition): GoogleFunctionDeclaration {
    const parameters = this.jsonSchemaToGoogle(tool.parameters);
    return {
      name: tool.name,
      description: tool.description,
      parameters: parameters ? {
        type: parameters.type || 'object',
        properties: parameters.properties || {},
        required: parameters.required
      } : undefined
    };
  }

  /**
   * Convert to Azure format (similar to OpenAI with potential extensions)
   */
  private static toAzureFormat(tool: ToolDefinition): AzureTool {
    const openaiFormat = this.toOpenAIFormat(tool);
    return {
      ...openaiFormat,
      // Add Azure-specific extensions if needed
      azureExtensions: tool.metadata?.azureExtensions as Record<string, unknown>
    };
  }

  /**
   * Convert from OpenAI tool call format
   */
  private static fromOpenAIToolCall(toolCall: OpenAIToolCall): ToolCall {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(toolCall.function.arguments);
    } catch {
      // If parsing fails, treat as empty object
      args = {};
    }

    return {
      id: toolCall.id,
      name: toolCall.function.name,
      arguments: args,
      type: 'function'
    };
  }

  /**
   * Convert from Anthropic tool call format
   */
  private static fromAnthropicToolCall(toolUse: AnthropicToolUse): ToolCall {
    return {
      id: toolUse.id,
      name: toolUse.name,
      arguments: toolUse.input,
      type: 'tool'
    };
  }

  /**
   * Convert from Google tool call format
   */
  private static fromGoogleToolCall(
    functionCall: GoogleFunctionCall,
    index: number
  ): ToolCall {
    return {
      id: `call_${index}_${functionCall.name}`,
      name: functionCall.name,
      arguments: functionCall.args,
      type: 'function'
    };
  }

  /**
   * Convert JSON Schema to OpenAI parameter format
   */
  private static jsonSchemaToOpenAI(schema: JsonSchema): Record<string, unknown> {
    const converted: Record<string, unknown> = {
      type: schema.type
    };

    if (schema.properties) {
      converted.properties = Object.entries(schema.properties).reduce(
        (acc, [key, value]) => ({
          ...acc,
          [key]: this.jsonSchemaToOpenAI(value)
        }),
        {}
      );
    }

    if (schema.required) {
      converted.required = schema.required;
    }

    if (schema.description) {
      converted.description = schema.description;
    }

    if (schema.items) {
      converted.items = this.jsonSchemaToOpenAI(schema.items);
    }

    if (schema.enum) {
      converted.enum = schema.enum;
    }

    if (schema.default !== undefined) {
      converted.default = schema.default;
    }

    return converted;
  }

  /**
   * Convert JSON Schema to Anthropic parameter format
   */
  private static jsonSchemaToAnthropic(schema: JsonSchema): Record<string, unknown> {
    // Anthropic uses a similar format to OpenAI
    return this.jsonSchemaToOpenAI(schema);
  }

  /**
   * Convert JSON Schema to Google parameter format
   */
  private static jsonSchemaToGoogle(schema: JsonSchema): Record<string, unknown> {
    // Google uses a similar format but with some differences
    const converted = this.jsonSchemaToOpenAI(schema);
    
    // Google-specific adjustments if needed
    if (converted.type === 'object' && !converted.properties) {
      converted.properties = {};
    }

    return converted;
  }

  /**
   * Validate tool call arguments against schema
   */
  static validateArguments(
    args: Record<string, unknown>,
    schema: JsonSchema
  ): { valid: boolean; errors?: string[] } {
    const errors: string[] = [];

    // Check required properties
    if (schema.required) {
      for (const required of schema.required) {
        if (!(required in args)) {
          errors.push(`Missing required property: ${required}`);
        }
      }
    }

    // Check property types
    if (schema.properties) {
      for (const [key, value] of Object.entries(args)) {
        const propSchema = schema.properties[key];
        if (propSchema) {
          const typeErrors = this.validateType(value, propSchema, key);
          errors.push(...typeErrors);
        } else if (schema.additionalProperties === false) {
          errors.push(`Unexpected property: ${key}`);
        }
      }
    }

    return {
      valid: errors.length === 0,
      errors: errors.length > 0 ? errors : undefined
    };
  }

  /**
   * Validate a value against a schema type
   */
  private static validateType(
    value: unknown,
    schema: JsonSchema,
    path: string
  ): string[] {
    const errors: string[] = [];

    // Type checking
    const actualType = Array.isArray(value) ? 'array' : typeof value;
    if (schema.type && actualType !== schema.type) {
      errors.push(`${path}: Expected ${schema.type}, got ${actualType}`);
      return errors; // Skip further validation if type is wrong
    }

    // Enum validation
    if (schema.enum && !schema.enum.includes(value)) {
      errors.push(`${path}: Value must be one of ${JSON.stringify(schema.enum)}`);
    }

    // String validations
    if (schema.type === 'string' && typeof value === 'string') {
      if (schema.pattern) {
        const regex = new RegExp(schema.pattern);
        if (!regex.test(value)) {
          errors.push(`${path}: Does not match pattern ${schema.pattern}`);
        }
      }
    }

    // Number validations
    if (schema.type === 'number' && typeof value === 'number') {
      if (schema.minimum !== undefined && value < schema.minimum) {
        errors.push(`${path}: Value ${value} is less than minimum ${schema.minimum}`);
      }
      if (schema.maximum !== undefined && value > schema.maximum) {
        errors.push(`${path}: Value ${value} is greater than maximum ${schema.maximum}`);
      }
    }

    // Array validations
    if (schema.type === 'array' && Array.isArray(value)) {
      if (schema.items) {
        for (let i = 0; i < value.length; i++) {
          const itemErrors = this.validateType(value[i], schema.items, `${path}[${i}]`);
          errors.push(...itemErrors);
        }
      }
    }

    // Object validations
    if (schema.type === 'object' && typeof value === 'object' && value !== null) {
      if (schema.properties) {
        for (const [key, propSchema] of Object.entries(schema.properties)) {
          if (key in value) {
            const propErrors = this.validateType(
              (value as Record<string, unknown>)[key],
              propSchema,
              `${path}.${key}`
            );
            errors.push(...propErrors);
          }
        }
      }
    }

    return errors;
  }

  /**
   * Merge tool calls from streaming chunks
   */
  static mergeToolCalls(
    existing: Partial<ToolCall>[],
    delta: Partial<ToolCall>[]
  ): Partial<ToolCall>[] {
    const merged = [...existing];

    for (const deltaCall of delta) {
      const existingIndex = merged.findIndex(tc => tc.id === deltaCall.id);
      
      if (existingIndex >= 0) {
        // Merge with existing tool call
        const existing = merged[existingIndex];
        merged[existingIndex] = {
          ...existing,
          ...deltaCall,
          arguments: {
            ...existing.arguments,
            ...deltaCall.arguments
          }
        };
      } else {
        // Add new tool call
        merged.push(deltaCall);
      }
    }

    return merged;
  }
}