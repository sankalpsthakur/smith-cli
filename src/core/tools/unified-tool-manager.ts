/**
 * Unified Tool Management System
 * Consolidates ToolManager, ToolExecutor, and ParallelOrchestrator responsibilities
 */

import { EventEmitter } from 'events';
import { MCPClient, DiscoveredMCPTool } from '../mcp/mcp-client.js';
import { createLogger } from '../../util/logger.js';

const logger = createLogger();

// Unified interfaces
export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string | any;
  };
  dependencies?: string[];
  priority?: number;
  timeout?: number;
  retryable?: boolean;
  metadata?: any;
}

export interface ToolResult {
  role: 'tool';
  tool_call_id: string;
  content: string;
  id: string;
  name: string;
  result?: any;
  error?: Error;
  duration: number;
  retries: number;
  status: 'success' | 'failed' | 'timeout' | 'skipped';
}

export interface OpenAITool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: any;
  };
}

export interface ExecutionPlan {
  tools: ToolCall[];
  dag: Map<string, Set<string>>;
  executionOrder: string[][];
  estimatedDuration?: number;
}

export interface ToolManagerConfig {
  maxConcurrency?: number;
  defaultTimeout?: number;
  retryAttempts?: number;
  retryDelay?: number;
  enableParallelExecution?: boolean;
  debug?: boolean;
}

export class UnifiedToolManager extends EventEmitter {
  private config: ToolManagerConfig;
  private executionQueue: Map<string, ToolCall> = new Map();
  private results: Map<string, ToolResult> = new Map();
  private inProgress: Set<string> = new Set();

  constructor(
    private mcpClient: MCPClient,
    config: ToolManagerConfig = {}
  ) {
    super();
    this.config = {
      maxConcurrency: 3,
      defaultTimeout: 30000,
      retryAttempts: 2,
      retryDelay: 1000,
      enableParallelExecution: true,
      debug: false,
      ...config
    };
  }

  // ===== TOOL DISCOVERY & FORMATTING =====

  /**
   * Transform MCP tools to OpenAI format that all providers understand
   */
  getOpenAITools(): OpenAITool[] {
    const mcpTools = this.mcpClient.getAllTools();
    
    return mcpTools.map(tool => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description || `Execute ${tool.name} operation`,
        parameters: this.normalizeSchema(tool.schema)
      }
    }));
  }

  /**
   * Normalize tool schema to ensure compatibility across all providers
   * Based on Qwen Code's approach to parameter conversion
   */
  private normalizeSchema(schema: any): any {
    if (!schema) {
      return {
        type: 'object',
        properties: {},
        required: []
      };
    }

    // Deep clone to avoid modifying original
    const normalized = JSON.parse(JSON.stringify(schema));
    
    // Ensure proper structure
    const result = {
      type: normalized.type || 'object',
      properties: normalized.properties || {},
      required: normalized.required || [],
      ...(normalized.description && { description: normalized.description })
    };

    // Recursively normalize properties to ensure JSON Schema compatibility
    result.properties = this.normalizeSchemaProperties(result.properties);

    return result;
  }

  /**
   * Recursively normalize schema properties for cross-provider compatibility
   */
  private normalizeSchemaProperties(properties: Record<string, any>): Record<string, any> {
    const normalized: Record<string, any> = {};

    for (const [key, value] of Object.entries(properties)) {
      if (typeof value !== 'object' || value === null) {
        normalized[key] = value;
        continue;
      }

      const normalizedValue: Record<string, any> = { ...value };

      // Normalize type field (similar to Qwen's convertGeminiParametersToOpenAI)
      if (normalizedValue.type && typeof normalizedValue.type === 'string') {
        const lowerType = normalizedValue.type.toLowerCase();
        switch (lowerType) {
          case 'integer':
            normalizedValue.type = 'integer';
            break;
          case 'number':
          case 'float':
          case 'double':
            normalizedValue.type = 'number';
            break;
          case 'string':
          case 'text':
            normalizedValue.type = 'string';
            break;
          case 'boolean':
          case 'bool':
            normalizedValue.type = 'boolean';
            break;
          case 'array':
            normalizedValue.type = 'array';
            // Recursively normalize array items
            if (normalizedValue.items) {
              normalizedValue.items = this.normalizeSchemaProperties({ items: normalizedValue.items }).items;
            }
            break;
          case 'object':
            normalizedValue.type = 'object';
            // Recursively normalize object properties
            if (normalizedValue.properties) {
              normalizedValue.properties = this.normalizeSchemaProperties(normalizedValue.properties);
            }
            break;
          default:
            normalizedValue.type = lowerType;
        }
      }

      // Handle nested objects
      if (normalizedValue.properties) {
        normalizedValue.properties = this.normalizeSchemaProperties(normalizedValue.properties);
      }

      // Handle array items
      if (normalizedValue.items && typeof normalizedValue.items === 'object') {
        normalizedValue.items = this.normalizeSchemaProperties({ items: normalizedValue.items }).items;
      }

      normalized[key] = normalizedValue;
    }

    return normalized;
  }

  /**
   * Check if a prompt likely needs tool execution
   */
  needsTools(prompt: string): boolean {
    const toolPatterns = [
      // File operations
      /\b(create|write|read|edit|delete|modify|update)\s+(a\s+)?file/i,
      /\b(make|create|delete|remove|list)\s+(a\s+)?director/i,
      /\bfile\s+(called|named)/i,
      
      // Command execution
      /\b(run|execute|perform)\s+(a\s+)?command/i,
      /\brun\s+[`"'].*[`"']/i,
      
      // Search operations
      /\b(search|find|look|grep)\s+(for|in)/i,
      /\b(list|show|display)\s+(all\s+)?(files|directories|folders)/i,
      
      // Memory operations
      /\b(save|store|remember|recall|retrieve)\s+(to|from|in)\s+memory/i,
      
      // Explicit tool mentions
      /\buse\s+(the\s+)?tool/i,
      /\btool\s+to\s+/i
    ];

    return toolPatterns.some(pattern => pattern.test(prompt));
  }

  /**
   * Get a specific tool by name
   */
  getTool(name: string): DiscoveredMCPTool | undefined {
    return this.mcpClient.getAllTools().find(tool => tool.name === name);
  }

  /**
   * Get all available tool names
   */
  getToolNames(): string[] {
    return this.mcpClient.getAllTools().map(tool => tool.name);
  }

  /**
   * Check if tools are available
   */
  hasTools(): boolean {
    return this.mcpClient.getAllTools().length > 0;
  }

  /**
   * Get tools filtered by capability
   */
  getToolsByCapability(capability: 'file' | 'command' | 'memory' | 'search'): DiscoveredMCPTool[] {
    const tools = this.mcpClient.getAllTools();
    
    switch (capability) {
      case 'file':
        return tools.filter(t => 
          /write_file|read_file|edit_file|delete_file|create_directory/.test(t.name)
        );
      case 'command':
        return tools.filter(t => /run_command|execute/.test(t.name));
      case 'memory':
        return tools.filter(t => /save_memory|retrieve_memory/.test(t.name));
      case 'search':
        return tools.filter(t => /search|find|list/.test(t.name));
      default:
        return [];
    }
  }

  // ===== TOOL CALL PARSING =====

  /**
   * Parse tool calls from provider responses
   */
  parseToolCalls(response: any, provider: string): ToolCall[] {
    try {
      // Standard OpenAI format (works for OpenAI, Gemini OpenAI-compat, Anthropic compat, Grok)
      if (response?.choices?.[0]?.message?.tool_calls) {
        return response.choices[0].message.tool_calls.map((tc: any) => ({
          id: tc.id,
          type: tc.type || 'function',
          function: {
            name: tc.function.name,
            arguments: tc.function.arguments
          }
        }));
      }

      // Handle Gemini's different format
      if (provider === 'gemini') {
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

      return [];
    } catch (error: any) {
      logger.error({ provider, error: error.message }, 'Failed to parse tool calls');
      return [];
    }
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
  getToolNamesFromCalls(toolCalls: ToolCall[]): string[] {
    return toolCalls.map(tc => tc.function.name);
  }

  // ===== TOOL EXECUTION =====

  /**
   * Execute a single tool call
   */
  async executeTool(toolCall: ToolCall): Promise<ToolResult> {
    const startTime = Date.now();
    const tool = this.mcpClient.getAllTools()
      .find(t => t.name === toolCall.function.name);
    
    if (!tool) {
      logger.warn({ toolName: toolCall.function.name }, 'Tool not found');
      return {
        role: 'tool',
        tool_call_id: toolCall.id,
        content: JSON.stringify({
          error: `Tool ${toolCall.function.name} not found. Available tools: ${this.getToolNames().join(', ')}`
        }),
        id: toolCall.id,
        name: toolCall.function.name,
        duration: Date.now() - startTime,
        retries: 0,
        status: 'failed'
      };
    }

    let retries = 0;
    const maxRetries = toolCall.retryable !== false ? this.config.retryAttempts! : 0;

    while (retries <= maxRetries) {
      try {
        // Parse arguments if they're a string
        const args = typeof toolCall.function.arguments === 'string' 
          ? JSON.parse(toolCall.function.arguments)
          : toolCall.function.arguments;
        
        logger.debug({ toolName: tool.name, args, retries }, 'Executing tool');
        
        // Execute the tool via MCP with timeout
        const result = await this.executeWithTimeout(
          () => tool.execute(args),
          toolCall.timeout || this.config.defaultTimeout!
        );
        
        logger.debug({ toolName: tool.name, result }, 'Tool executed successfully');
        
        this.emit('tool:success', { toolName: tool.name, result, retries });

        return {
          role: 'tool',
          tool_call_id: toolCall.id,
          content: typeof result === 'string' ? result : JSON.stringify(result),
          id: toolCall.id,
          name: toolCall.function.name,
          result,
          duration: Date.now() - startTime,
          retries,
          status: 'success'
        };
      } catch (error: any) {
        retries++;
        logger.error({ toolName: tool.name, error: error.message, retries }, 'Tool execution failed');
        
        if (retries <= maxRetries) {
          await this.delay(this.config.retryDelay! * retries);
          continue;
        }

        this.emit('tool:error', { toolName: tool.name, error, retries });
        
        return {
          role: 'tool',
          tool_call_id: toolCall.id,
          content: JSON.stringify({
            error: `Tool execution failed: ${error.message}`
          }),
          id: toolCall.id,
          name: toolCall.function.name,
          error,
          duration: Date.now() - startTime,
          retries: retries - 1,
          status: 'failed'
        };
      }
    }

    // This should never be reached, but TypeScript needs it
    throw new Error('Unexpected execution path');
  }

  /**
   * Execute multiple tool calls (parallel or sequential based on dependencies)
   */
  async executeTools(toolCalls: ToolCall[]): Promise<ToolResult[]> {
    if (!this.config.enableParallelExecution || this.hasDependencies(toolCalls)) {
      // Execute sequentially if parallel execution is disabled or there are dependencies
      return this.executeSequentially(toolCalls);
    } else {
      // Execute in parallel with concurrency limits
      return this.executeInParallel(toolCalls);
    }
  }

  /**
   * Execute tools sequentially
   */
  private async executeSequentially(toolCalls: ToolCall[]): Promise<ToolResult[]> {
    const results: ToolResult[] = [];
    
    for (const toolCall of toolCalls) {
      const result = await this.executeTool(toolCall);
      results.push(result);
      
      // Stop execution if a critical tool fails
      if (result.status === 'failed' && !toolCall.retryable) {
        logger.warn({ toolCall: toolCall.id }, 'Critical tool failed, stopping execution');
        break;
      }
    }
    
    return results;
  }

  /**
   * Execute tools in parallel with concurrency control
   */
  private async executeInParallel(toolCalls: ToolCall[]): Promise<ToolResult[]> {
    // Group by priority for staged execution
    const priorityGroups = this.groupByPriority(toolCalls);
    const allResults: ToolResult[] = [];

    for (const group of priorityGroups) {
      const concurrencyLimit = Math.min(group.length, this.config.maxConcurrency!);
      
      // Create a limiter for this priority group
      const limit = require('p-limit')(concurrencyLimit);
      
      const promises = group.map(toolCall => 
        limit(() => this.executeTool(toolCall))
      );
      
      const results = await Promise.all(promises);
      allResults.push(...results);
    }

    return allResults;
  }

  /**
   * Format tool results for sending back to the provider
   * Enhanced based on Qwen Code's approach to handle provider-specific formats
   */
  formatToolResults(results: ToolResult[], provider: string): any[] {
    if (provider === 'anthropic') {
      return results.map(result => ({
        type: 'tool_result',
        tool_use_id: result.tool_call_id,
        content: result.content,
        ...(result.error && { is_error: true })
      }));
    }
    
    if (provider === 'gemini') {
      // Gemini expects functionResponse format with specific structure
      return results.map(result => {
        // Parse the tool call ID to extract function name if needed
        const toolName = result.name || result.tool_call_id;
        
        try {
          // Try to parse content as JSON for structured responses
          const parsedContent = typeof result.content === 'string' 
            ? JSON.parse(result.content) 
            : result.content;
          
          return {
            functionResponse: {
              name: toolName,
              response: parsedContent
            }
          };
        } catch {
          // If parsing fails, use content as-is
          return {
            functionResponse: {
              name: toolName,
              response: {
                result: result.content
              }
            }
          };
        }
      });
    }
    
    // Standard OpenAI format for OpenAI, Grok, and others
    // Return as tool messages for continuation
    return results.map(result => ({
      role: 'tool',
      tool_call_id: result.tool_call_id,
      content: result.content,
      name: result.name
    }));
  }

  // ===== UTILITY METHODS =====

  private async executeWithTimeout<T>(fn: () => Promise<T>, timeout: number): Promise<T> {
    return Promise.race([
      fn(),
      new Promise<never>((_, reject) => 
        setTimeout(() => reject(new Error('Tool execution timeout')), timeout)
      )
    ]);
  }

  private async delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  private hasDependencies(toolCalls: ToolCall[]): boolean {
    return toolCalls.some(tc => tc.dependencies && tc.dependencies.length > 0);
  }

  private groupByPriority(toolCalls: ToolCall[]): ToolCall[][] {
    const groups = new Map<number, ToolCall[]>();
    
    for (const toolCall of toolCalls) {
      const priority = toolCall.priority || 0;
      if (!groups.has(priority)) {
        groups.set(priority, []);
      }
      groups.get(priority)!.push(toolCall);
    }
    
    // Sort by priority (higher priority first)
    return Array.from(groups.entries())
      .sort(([a], [b]) => b - a)
      .map(([, tools]) => tools);
  }

  // ===== PUBLIC API =====

  /**
   * Get execution statistics
   */
  getStats(): { totalCalls: number; successRate: number; averageDuration: number } {
    const results = Array.from(this.results.values());
    const successCount = results.filter(r => r.status === 'success').length;
    const totalDuration = results.reduce((sum, r) => sum + r.duration, 0);
    
    return {
      totalCalls: results.length,
      successRate: results.length > 0 ? successCount / results.length : 0,
      averageDuration: results.length > 0 ? totalDuration / results.length : 0
    };
  }

  /**
   * Clear execution history
   */
  clearHistory(): void {
    this.results.clear();
    this.executionQueue.clear();
    this.inProgress.clear();
  }

  /**
   * Get current configuration
   */
  getConfig(): ToolManagerConfig {
    return { ...this.config };
  }

  /**
   * Update configuration
   */
  updateConfig(newConfig: Partial<ToolManagerConfig>): void {
    this.config = { ...this.config, ...newConfig };
  }
}