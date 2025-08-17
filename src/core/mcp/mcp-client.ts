import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import { createLogger } from '../../util/logger.js';

const logger = createLogger();

export enum MCPServerStatus {
  DISCONNECTED = 'DISCONNECTED',
  CONNECTING = 'CONNECTING',
  CONNECTED = 'CONNECTED',
}

export enum MCPDiscoveryState {
  NOT_STARTED = 'NOT_STARTED',
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
}

export interface MCPServerConfig {
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  cwd?: string;
  timeout?: number;
  trust?: boolean;
  includeTools?: string[];
  excludeTools?: string[];
}

export interface DiscoveredMCPTool {
  name: string;
  description?: string;
  schema?: any;
  serverName: string;
  execute: (params: any) => Promise<any>;
}

export class MCPClient extends EventEmitter {
  private servers: Map<string, Client> = new Map();
  private serverStatuses: Map<string, MCPServerStatus> = new Map();
  private discoveredTools: Map<string, DiscoveredMCPTool[]> = new Map();
  private discoveryState: MCPDiscoveryState = MCPDiscoveryState.NOT_STARTED;

  constructor() {
    super();
  }

  async discoverTools(
    mcpServers: Record<string, MCPServerConfig>
  ): Promise<void> {
    this.discoveryState = MCPDiscoveryState.IN_PROGRESS;
    this.emit('discoveryStarted');

    try {
      const discoveryPromises = Object.entries(mcpServers).map(
        ([serverName, config]) => this.connectAndDiscover(serverName, config)
      );
      
      await Promise.all(discoveryPromises);
    } finally {
      this.discoveryState = MCPDiscoveryState.COMPLETED;
      this.emit('discoveryCompleted');
    }
  }

  private async connectAndDiscover(
    serverName: string,
    config: MCPServerConfig
  ): Promise<void> {
    this.serverStatuses.set(serverName, MCPServerStatus.CONNECTING);
    this.emit('serverStatusChanged', serverName, MCPServerStatus.CONNECTING);

    try {
      const client = new Client({
        name: `smith-cli-${serverName}`,
        version: '0.1.0',
      });

      let transport;

      if (config.command) {
        // Stdio transport for local servers (let transport manage the process lifecycle)
        transport = new StdioClientTransport({
          command: config.command,
          args: config.args,
          env: { 
            ...config.env,
            NODE_NO_WARNINGS: '1'
          },
          cwd: config.cwd,
        });
      } else if (config.url) {
        // SSE transport for remote servers
        transport = new SSEClientTransport(new URL(config.url), {
          requestInit: {
            headers: config.headers,
          },
        });
      } else {
        throw new Error(`Server ${serverName} has no command or url`);
      }

      await client.connect(transport);
      this.servers.set(serverName, client);

      // Discover tools
      const toolsResponse = await client.listTools();
      const tools: DiscoveredMCPTool[] = [];

      if (toolsResponse.tools) {
        for (const tool of toolsResponse.tools) {
          // Apply include/exclude filters
          if (config.includeTools && !config.includeTools.includes(tool.name)) {
            continue;
          }
          if (config.excludeTools && config.excludeTools.includes(tool.name)) {
            continue;
          }

          tools.push({
            name: tool.name,
            description: tool.description,
            schema: tool.inputSchema,
            serverName,
            execute: async (params: any) => {
              const result = await client.callTool({
                name: tool.name,
                arguments: params,
              });
              return result;
            },
          });
        }
      }

      this.discoveredTools.set(serverName, tools);
      this.serverStatuses.set(serverName, MCPServerStatus.CONNECTED);
      this.emit('serverStatusChanged', serverName, MCPServerStatus.CONNECTED);
      // no logs
    } catch (error: any) {
      this.serverStatuses.set(serverName, MCPServerStatus.DISCONNECTED);
      this.emit('serverStatusChanged', serverName, MCPServerStatus.DISCONNECTED);
      
      // Log connection failures for debugging
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(chalk.yellow(`⚠️  Failed to connect to MCP server '${serverName}': ${errorMessage}`));
      
      if (process.env.SMITH_DEBUG) {
        console.error(chalk.gray('Full error details:'), error);
      }
    }
  }

  getServerStatus(serverName: string): MCPServerStatus {
    return this.serverStatuses.get(serverName) || MCPServerStatus.DISCONNECTED;
  }

  getDiscoveryState(): MCPDiscoveryState {
    return this.discoveryState;
  }

  getAllTools(): DiscoveredMCPTool[] {
    const allTools: DiscoveredMCPTool[] = [];
    for (const tools of this.discoveredTools.values()) {
      allTools.push(...tools);
    }
    return allTools;
  }

  getServerTools(serverName: string): DiscoveredMCPTool[] {
    return this.discoveredTools.get(serverName) || [];
  }

  getServerStatuses(): Map<string, MCPServerStatus> {
    return new Map(this.serverStatuses);
  }

  async executeTool(
    serverName: string,
    toolName: string,
    params: any
  ): Promise<any> {
    const tools = this.discoveredTools.get(serverName);
    if (!tools) {
      const availableServers = Array.from(this.discoveredTools.keys()).join(', ');
      throw new Error(
        `MCP server '${serverName}' not found or not connected. ` +
        `Available servers: ${availableServers || 'none'}. ` +
        `Check your MCP configuration and ensure servers are running.`
      );
    }

    const tool = tools.find(t => t.name === toolName);
    if (!tool) {
      const availableTools = tools.map(t => t.name).join(', ');
      throw new Error(
        `Tool '${toolName}' not found in server '${serverName}'. ` +
        `Available tools: ${availableTools || 'none'}`
      );
    }

    try {
      return await tool.execute(params);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to execute tool '${toolName}' from server '${serverName}': ${errorMessage}`
      );
    }
  }

  async disconnect(): Promise<void> {
    for (const [serverName, client] of this.servers.entries()) {
      try {
        await client.close();
        logger.info({ serverName }, 'MCP server disconnected');
      } catch (error: any) {
        logger.error(
          { serverName, error: error.message },
          'Error disconnecting MCP server'
        );
      }
    }
    this.servers.clear();
    this.serverStatuses.clear();
    this.discoveredTools.clear();
  }
}

// Singleton instance
let mcpClientInstance: MCPClient | null = null;

export function getMCPClient(): MCPClient {
  if (!mcpClientInstance) {
    mcpClientInstance = new MCPClient();
  }
  return mcpClientInstance;
}