import { MCPClient, DiscoveredMCPTool } from '../mcp/mcp-client.js';

export interface OpenAITool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: any;
  };
}

export class ToolManager {
  constructor(private mcpClient: MCPClient) {}

  /**
   * Transform MCP tools to OpenAI format that all providers understand
   */
  getOpenAITools(): OpenAITool[] {
    const mcpTools = this.mcpClient.getAllTools();
    
    // Transform to OpenAI format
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
   * Normalize tool schema to ensure compatibility
   */
  private normalizeSchema(schema: any): any {
    if (!schema) {
      return {
        type: 'object',
        properties: {},
        required: []
      };
    }

    // Ensure schema has required fields
    return {
      type: schema.type || 'object',
      properties: schema.properties || {},
      required: schema.required || [],
      ...(schema.description && { description: schema.description })
    };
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
}