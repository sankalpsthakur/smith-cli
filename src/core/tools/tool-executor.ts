// Legacy ToolExecutor - maintained for backward compatibility
// All new code should use UnifiedToolManager from './unified-tool-manager.js'

import { MCPClient } from '../mcp/mcp-client.js';
import { UnifiedToolManager, ToolCall, ToolResult } from './unified-tool-manager.js';

/**
 * @deprecated Use UnifiedToolManager instead
 * Legacy ToolExecutor that proxies to UnifiedToolManager for backward compatibility
 */
export class ToolExecutor {
  private unifiedManager: UnifiedToolManager;

  constructor(private mcpClient: MCPClient) {
    this.unifiedManager = new UnifiedToolManager(mcpClient);
  }

  /**
   * Execute a single tool call
   * @deprecated Use UnifiedToolManager.executeTool() instead
   */
  async executeTool(toolCall: ToolCall): Promise<ToolResult> {
    return this.unifiedManager.executeTool(toolCall);
  }

  /**
   * Execute multiple tool calls
   * @deprecated Use UnifiedToolManager.executeTools() instead
   */
  async executeTools(toolCalls: ToolCall[]): Promise<ToolResult[]> {
    return this.unifiedManager.executeTools(toolCalls);
  }

  /**
   * Parse tool calls from provider responses
   * @deprecated Use UnifiedToolManager.parseToolCalls() instead
   */
  parseToolCalls(response: any, provider: string): ToolCall[] {
    return this.unifiedManager.parseToolCalls(response, provider);
  }

  /**
   * Format tool results for sending back to the provider
   * @deprecated Use UnifiedToolManager.formatToolResults() instead
   */
  formatToolResults(results: ToolResult[], provider: string): any[] {
    return this.unifiedManager.formatToolResults(results, provider);
  }

  /**
   * Check if a response contains tool calls
   * @deprecated Use UnifiedToolManager.hasToolCalls() instead
   */
  hasToolCalls(response: any, provider: string): boolean {
    return this.unifiedManager.hasToolCalls(response, provider);
  }

  /**
   * Extract tool names from tool calls
   * @deprecated Use UnifiedToolManager.getToolNamesFromCalls() instead
   */
  getToolNames(toolCalls: ToolCall[]): string[] {
    return this.unifiedManager.getToolNamesFromCalls(toolCalls);
  }

  /**
   * Get access to the underlying unified manager for advanced features
   */
  getUnifiedManager(): UnifiedToolManager {
    return this.unifiedManager;
  }
}

// Re-export types for compatibility
export { ToolCall, ToolResult };