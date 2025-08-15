import { MCPClient } from '../mcp/mcp-client.js';
import { createLogger } from '../../util/logger.js';

const logger = createLogger();

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string | any;
  };
}

export interface ToolResult {
  role: 'tool';
  tool_call_id: string;
  content: string;
}

export class ToolExecutor {
  constructor(private mcpClient: MCPClient) {}

  /**
   * Execute a single tool call
   */
  async executeTool(toolCall: ToolCall): Promise<ToolResult> {
    const tool = this.mcpClient.getAllTools()
      .find(t => t.name === toolCall.function.name);
    
    if (!tool) {
      logger.warn({ toolName: toolCall.function.name }, 'Tool not found');
      return {
        role: 'tool',
        tool_call_id: toolCall.id,
        content: JSON.stringify({
          error: `Tool ${toolCall.function.name} not found. Available tools: ${this.mcpClient.getAllTools().map(t => t.name).join(', ')}`
        })
      };
    }

    try {
      // Parse arguments if they're a string
      const args = typeof toolCall.function.arguments === 'string' 
        ? JSON.parse(toolCall.function.arguments)
        : toolCall.function.arguments;
      
      logger.debug({ toolName: tool.name, args }, 'Executing tool');
      
      // Execute the tool via MCP
      const result = await tool.execute(args);
      
      logger.debug({ toolName: tool.name, result }, 'Tool executed successfully');
      
      return {
        role: 'tool',
        tool_call_id: toolCall.id,
        content: typeof result === 'string' ? result : JSON.stringify(result)
      };
    } catch (error: any) {
      logger.error({ toolName: tool.name, error: error.message }, 'Tool execution failed');
      
      return {
        role: 'tool',
        tool_call_id: toolCall.id,
        content: JSON.stringify({
          error: `Tool execution failed: ${error.message}`
        })
      };
    }
  }

  /**
   * Execute multiple tool calls in parallel
   */
  async executeTools(toolCalls: ToolCall[]): Promise<ToolResult[]> {
    const results = await Promise.all(
      toolCalls.map(toolCall => this.executeTool(toolCall))
    );
    return results;
  }

  /**
   * Parse tool calls from provider responses
   */
  parseToolCalls(response: any, provider: string): ToolCall[] {
    try {
      // Handle Gemini's different format
      if (provider === 'gemini') {
        // Check for function calls in candidates
        if (response.candidates?.[0]?.content?.parts) {
          const parts = response.candidates[0].content.parts;
          const functionCalls = parts.filter((p: any) => p.functionCall);
          
          if (functionCalls.length > 0) {
            return functionCalls.map((p: any, index: number) => ({
              id: `call_${Date.now()}_${index}`,
              type: 'function' as const,
              function: {
                name: p.functionCall.name,
                arguments: JSON.stringify(p.functionCall.args || {})
              }
            }));
          }
        }
        
        // Check for function_call (singular)
        if (response.candidates?.[0]?.function_call) {
          const fc = response.candidates[0].function_call;
          return [{
            id: `call_${Date.now()}`,
            type: 'function' as const,
            function: {
              name: fc.name,
              arguments: JSON.stringify(fc.arguments || {})
            }
          }];
        }
      }
      
      // Handle Anthropic's potential different format
      if (provider === 'anthropic') {
        // Check for tool_use content blocks
        if (response.content && Array.isArray(response.content)) {
          const toolUseBlocks = response.content.filter((c: any) => c.type === 'tool_use');
          if (toolUseBlocks.length > 0) {
            return toolUseBlocks.map((block: any) => ({
              id: block.id || `call_${Date.now()}`,
              type: 'function' as const,
              function: {
                name: block.name,
                arguments: JSON.stringify(block.input || {})
              }
            }));
          }
        }
      }
      
      // Standard OpenAI format (works for OpenAI, Anthropic via compatibility, Grok)
      if (response.choices?.[0]?.message?.tool_calls) {
        return response.choices[0].message.tool_calls.map((tc: any) => ({
          id: tc.id,
          type: tc.type || 'function',
          function: {
            name: tc.function.name,
            arguments: tc.function.arguments
          }
        }));
      }
      
      return [];
    } catch (error: any) {
      logger.error({ provider, error: error.message }, 'Failed to parse tool calls');
      return [];
    }
  }

  /**
   * Format tool results for sending back to the provider
   */
  formatToolResults(results: ToolResult[], provider: string): any[] {
    // Most providers use the standard format
    if (provider === 'anthropic') {
      // Anthropic might need tool_result content blocks
      return results.map(result => ({
        type: 'tool_result',
        tool_use_id: result.tool_call_id,
        content: result.content
      }));
    }
    
    if (provider === 'gemini') {
      // Gemini might need functionResponse format
      return results.map(result => ({
        functionResponse: {
          name: result.tool_call_id,
          response: {
            content: result.content
          }
        }
      }));
    }
    
    // Standard format for OpenAI, Grok, and others
    return results;
  }

  /**
   * Check if a response contains tool calls
   */
  hasToolCalls(response: any, provider: string): boolean {
    const toolCalls = this.parseToolCalls(response, provider);
    return toolCalls.length > 0;
  }

  /**
   * Extract tool names from tool calls
   */
  getToolNames(toolCalls: ToolCall[]): string[] {
    return toolCalls.map(tc => tc.function.name);
  }
}