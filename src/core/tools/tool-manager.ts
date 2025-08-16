// Legacy ToolManager - maintained for backward compatibility
// All new code should use UnifiedToolManager from './unified-tool-manager.js'

import { MCPClient, DiscoveredMCPTool } from '../mcp/mcp-client.js';
import { UnifiedToolManager, OpenAITool } from './unified-tool-manager.js';

/**
 * @deprecated Use UnifiedToolManager instead
 * Legacy ToolManager that proxies to UnifiedToolManager for backward compatibility
 */
export class ToolManager {
  private unifiedManager: UnifiedToolManager;

  constructor(private mcpClient: MCPClient) {
    this.unifiedManager = new UnifiedToolManager(mcpClient);
  }

  /**
   * Transform MCP tools to OpenAI format that all providers understand
   * @deprecated Use UnifiedToolManager.getOpenAITools() instead
   */
  getOpenAITools(): OpenAITool[] {
    return this.unifiedManager.getOpenAITools();
  }

  /**
   * Check if a prompt likely needs tool execution
   * @deprecated Use UnifiedToolManager.needsTools() instead
   */
  needsTools(prompt: string): boolean {
    return this.unifiedManager.needsTools(prompt);
  }

  /**
   * Get a specific tool by name
   * @deprecated Use UnifiedToolManager.getTool() instead
   */
  getTool(name: string): DiscoveredMCPTool | undefined {
    return this.unifiedManager.getTool(name);
  }

  /**
   * Get all available tool names
   * @deprecated Use UnifiedToolManager.getToolNames() instead
   */
  getToolNames(): string[] {
    return this.unifiedManager.getToolNames();
  }

  /**
   * Check if tools are available
   * @deprecated Use UnifiedToolManager.hasTools() instead
   */
  hasTools(): boolean {
    return this.unifiedManager.hasTools();
  }

  /**
   * Get tools filtered by capability
   * @deprecated Use UnifiedToolManager.getToolsByCapability() instead
   */
  getToolsByCapability(capability: 'file' | 'command' | 'memory' | 'search'): DiscoveredMCPTool[] {
    return this.unifiedManager.getToolsByCapability(capability);
  }

  /**
   * Get access to the underlying unified manager for advanced features
   */
  getUnifiedManager(): UnifiedToolManager {
    return this.unifiedManager;
  }
}

// Re-export types for compatibility
export { OpenAITool };