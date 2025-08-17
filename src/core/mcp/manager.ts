import { getMCPClient, MCPServerConfig } from './mcp-client.js';
import { createLogger } from '../../util/logger.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';

const logger = createLogger();

export class MCPManager {
  private mcpClient = getMCPClient();
  private configPath?: string;
  private servers: Record<string, MCPServerConfig> = {};

  constructor(configPath?: string) {
    this.configPath = configPath;
  }

  async initialize(): Promise<void> {
    // Load configuration
    await this.loadConfiguration();

    // Ensure filesystem server target path exists if configured
    try {
      for (const [name, cfg] of Object.entries(this.servers)) {
        if (name === 'filesystem' && Array.isArray(cfg.args) && cfg.args.length >= 2) {
          const targetDir = cfg.args[cfg.args.length - 1];
          try {
            await fs.mkdir(targetDir, { recursive: true });
          } catch {}
        }
      }
    } catch {}

    // Start discovery
    if (Object.keys(this.servers).length > 0) {
      await this.mcpClient.discoverTools(this.servers);
    }
  }

  private async loadConfiguration(): Promise<void> {
    // Try to load from multiple locations
    const configPaths = [
      this.configPath,
      path.join(process.cwd(), '.smith', 'mcp-servers.json'),
      path.join(process.cwd(), '.smith', 'mcp-servers.yaml'),
      path.join(process.env.HOME || '', '.smith', 'mcp-servers.json'),
      path.join(process.env.HOME || '', '.smith', 'mcp-servers.yaml'),
    ].filter(Boolean) as string[];

    for (const configPath of configPaths) {
      try {
        const content = await fs.readFile(configPath, 'utf8');
        const isYaml = configPath.endsWith('.yaml') || configPath.endsWith('.yml');
        const config = isYaml ? yaml.load(content) : JSON.parse(content);
        
        if (config && typeof config === 'object') {
          this.servers = config.mcpServers || config.servers || config;
          logger.info({ path: configPath, serverCount: Object.keys(this.servers).length }, 'Loaded MCP configuration');
          break;
        }
      } catch (error) {
        // Continue to next path
      }
    }

    // Add default servers if none configured
    if (Object.keys(this.servers).length === 0) {
      this.servers = this.getDefaultServers();
    }
  }

  private getDefaultServers(): Record<string, MCPServerConfig> {
    return {
      filesystem: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
        trust: false,
      },
      memory: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-memory'],
        trust: false,
      },
    };
  }

  async getAvailableTools(): Promise<any[]> {
    return this.mcpClient.getAllTools();
  }

  async executeTool(serverName: string, toolName: string, params: any): Promise<any> {
    return this.mcpClient.executeTool(serverName, toolName, params);
  }

  getServerStatus(serverName: string): string {
    return this.mcpClient.getServerStatus(serverName);
  }

  getServerStatuses(): Map<string, string> {
    return this.mcpClient.getServerStatuses() as Map<string, string>;
  }

  isReady(): boolean {
    return this.mcpClient.getDiscoveryState() === 'COMPLETED';
  }

  async cleanup(): Promise<void> {
    await this.mcpClient.disconnect();
  }
}

// Legacy exports for compatibility
export type McpTool = {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
};

export type McpConfig = {
  tools: McpTool[];
};

export type RunningMcp = {
  tool: McpTool;
  proc: any;
};

// Legacy functions that now use the new MCPManager
export async function loadMcpConfigs(configDir: string): Promise<McpConfig> {
  const manager = new MCPManager(configDir);
  await manager.initialize();
  const tools = await manager.getAvailableTools();
  
  return {
    tools: tools.map(t => ({
      name: t.name,
      command: '',
      args: [],
    }))
  };
}

export async function startMcpTools(config: McpConfig): Promise<RunningMcp[]> {
  // This is now handled by MCPManager.initialize()
  return [];
}

export function stopMcpTools(running: RunningMcp[]) {
  // This is now handled by MCPManager.cleanup()
}