import { EventEmitter } from 'events';
import { getAgentLoader } from './agent-loader.js';

export interface Tool {
  name: string;
  description: string;
  category: 'mcp' | 'agent' | 'shared';
  execute: (params: any) => Promise<any>;
  schema?: any;
  requiredPermissions?: string[];
}

export interface AgentConfig {
  name: string;
  description: string;
  specializedTools: string[];
  allowedMCPTools: string[];
  tokenBudget?: number;
  priority?: number;
}

export class ToolRegistry extends EventEmitter {
  // Tool storage
  private mcpTools: Map<string, Tool> = new Map();
  private agentTools: Map<string, Map<string, Tool>> = new Map();
  private sharedTools: Map<string, Tool> = new Map();
  
  // Agent configurations
  private agents: Map<string, AgentConfig> = new Map();
  
  // Tool usage tracking
  private toolUsage: Map<string, number> = new Map();

  private agentLoader = getAgentLoader();
  private agentsLoaded = false;

  constructor() {
    super();
    this.initializeSharedTools();
    // Agents will be loaded on demand
  }

  private async loadAgents(): Promise<void> {
    if (this.agentsLoaded) return;
    
    try {
      const agents = await this.agentLoader.loadAllAgents();
      
      // Clear existing agents
      this.agents.clear();
      this.agentTools.clear();
      
      // Register loaded agents
      for (const agent of agents) {
        this.registerAgent(agent);
      }
      
      this.agentsLoaded = true;
    } catch (error) {
      console.error('Failed to load agents:', error);
    }
  }

  private initializeSharedTools(): void {
    // These are tools available to all agents
    this.registerSharedTool({
      name: 'code-formatter',
      description: 'Format code according to style guides',
      category: 'shared',
      execute: async (params) => {
        // Implementation would format code
        return { formatted: true };
      }
    });

    this.registerSharedTool({
      name: 'dependency-installer',
      description: 'Install project dependencies',
      category: 'shared',
      execute: async (params) => {
        // Implementation would install dependencies
        return { installed: true };
      }
    });

    this.registerSharedTool({
      name: 'git-helper',
      description: 'Git operations helper',
      category: 'shared',
      execute: async (params) => {
        // Implementation would handle git operations
        return { success: true };
      }
    });
  }

  // Agent registration
  registerAgent(config: AgentConfig): void {
    this.agents.set(config.name, config);
    this.agentTools.set(config.name, new Map());
    
    this.emit('agent:registered', {
      name: config.name,
      toolCount: config.specializedTools.length
    });
  }

  // Tool registration
  registerMCPTool(tool: Tool): void {
    this.mcpTools.set(tool.name, tool);
    this.emit('tool:registered', {
      name: tool.name,
      category: 'mcp'
    });
  }

  registerAgentTool(agentName: string, tool: Tool): void {
    const agentToolMap = this.agentTools.get(agentName);
    if (!agentToolMap) {
      throw new Error(`Agent ${agentName} not registered`);
    }
    
    agentToolMap.set(tool.name, tool);
    this.emit('tool:registered', {
      name: tool.name,
      category: 'agent',
      agent: agentName
    });
  }

  registerSharedTool(tool: Tool): void {
    this.sharedTools.set(tool.name, tool);
    this.emit('tool:registered', {
      name: tool.name,
      category: 'shared'
    });
  }

  // Tool access for agents
  async getToolsForAgent(agentName: string): Promise<Map<string, Tool>> {
    await this.loadAgents();
    
    const agent = this.agents.get(agentName);
    if (!agent) {
      throw new Error(`Agent ${agentName} not found`);
    }

    const availableTools = new Map<string, Tool>();

    // Add agent-specific tools
    const agentToolMap = this.agentTools.get(agentName);
    if (agentToolMap) {
      for (const [name, tool] of agentToolMap) {
        availableTools.set(name, tool);
      }
    }

    // Add allowed MCP tools
    for (const toolName of agent.allowedMCPTools) {
      const mcpTool = this.mcpTools.get(toolName);
      if (mcpTool) {
        availableTools.set(toolName, mcpTool);
      }
    }

    // Add all shared tools
    for (const [name, tool] of this.sharedTools) {
      availableTools.set(name, tool);
    }

    return availableTools;
  }

  // Execute tool with tracking
  async executeTool(
    agentName: string,
    toolName: string,
    params: any
  ): Promise<any> {
    const tools = await this.getToolsForAgent(agentName);
    const tool = tools.get(toolName);
    
    if (!tool) {
      throw new Error(`Tool ${toolName} not available for agent ${agentName}`);
    }

    // Track usage
    const usageKey = `${agentName}:${toolName}`;
    const currentUsage = this.toolUsage.get(usageKey) || 0;
    this.toolUsage.set(usageKey, currentUsage + 1);

    // Emit execution event
    this.emit('tool:executing', {
      agent: agentName,
      tool: toolName,
      params
    });

    try {
      const result = await tool.execute(params);
      
      this.emit('tool:executed', {
        agent: agentName,
        tool: toolName,
        success: true
      });
      
      return result;
    } catch (error) {
      this.emit('tool:failed', {
        agent: agentName,
        tool: toolName,
        error
      });
      throw error;
    }
  }

  // Agent selection based on task
  async selectAgentForTask(task: string): Promise<string[]> {
    await this.loadAgents();
    
    const taskLower = task.toLowerCase();
    const selectedAgents: Array<{ name: string; score: number }> = [];

    for (const [name, config] of this.agents) {
      let score = 0;

      // Check if task description matches agent expertise
      const keywords = this.getAgentKeywords(name);
      for (const keyword of keywords) {
        if (taskLower.includes(keyword)) {
          score += 10;
        }
      }

      // Add priority score
      score += (5 - (config.priority || 5)) * 2;

      if (score > 0) {
        selectedAgents.push({ name, score });
      }
    }

    // Sort by score and return agent names
    selectedAgents.sort((a, b) => b.score - a.score);
    return selectedAgents.map(a => a.name);
  }

  private getAgentKeywords(agentName: string): string[] {
    const keywords: Record<string, string[]> = {
      'backend-engineer': ['api', 'server', 'backend', 'microservice', 'rest', 'graphql', 'docker', 'kubernetes'],
      'frontend-engineer': ['ui', 'frontend', 'react', 'vue', 'angular', 'component', 'style', 'css'],
      'db-architect': ['database', 'sql', 'schema', 'migration', 'query', 'index', 'postgres', 'mysql'],
      'security-engineer': ['security', 'vulnerability', 'auth', 'encryption', 'penetration', 'audit'],
      'qa-engineer': ['test', 'quality', 'e2e', 'unit', 'coverage', 'bug', 'automation'],
      'ui-designer': ['design', 'figma', 'color', 'typography', 'icon', 'layout', 'mockup'],
      'product-manager': ['requirement', 'story', 'feature', 'roadmap', 'metric', 'stakeholder'],
      'architect': ['architecture', 'system', 'scalability', 'diagram', 'design', 'pattern']
    };

    return keywords[agentName] || [];
  }

  // Get agent configuration
  async getAgent(name: string): Promise<AgentConfig | undefined> {
    await this.loadAgents();
    return this.agents.get(name);
  }

  async getAllAgents(): Promise<string[]> {
    await this.loadAgents();
    return Array.from(this.agents.keys());
  }

  // Tool discovery
  getAllTools(): { mcp: string[]; shared: string[]; agents: Record<string, string[]> } {
    const agentTools: Record<string, string[]> = {};
    
    for (const [agentName, toolMap] of this.agentTools) {
      agentTools[agentName] = Array.from(toolMap.keys());
    }

    return {
      mcp: Array.from(this.mcpTools.keys()),
      shared: Array.from(this.sharedTools.keys()),
      agents: agentTools
    };
  }

  // Usage statistics
  getToolUsageStats(): Record<string, number> {
    const stats: Record<string, number> = {};
    
    for (const [key, count] of this.toolUsage) {
      stats[key] = count;
    }
    
    return stats;
  }

  getMostUsedTools(limit: number = 10): Array<{ tool: string; count: number }> {
    const sorted = Array.from(this.toolUsage.entries())
      .map(([tool, count]) => ({ tool, count }))
      .sort((a, b) => b.count - a.count);
    
    return sorted.slice(0, limit);
  }

  // Token budget management
  async getAgentTokenBudget(agentName: string): Promise<number> {
    await this.loadAgents();
    const agent = this.agents.get(agentName);
    return agent?.tokenBudget || 5000;
  }

  async setAgentTokenBudget(agentName: string, budget: number): Promise<void> {
    await this.loadAgents();
    const agent = this.agents.get(agentName);
    if (agent) {
      agent.tokenBudget = budget;
      this.emit('agent:budget-updated', {
        agent: agentName,
        budget
      });
    }
  }

  // Reset and cleanup
  resetUsageStats(): void {
    this.toolUsage.clear();
    this.emit('stats:reset');
  }

  clearAgentTools(agentName: string): void {
    const agentToolMap = this.agentTools.get(agentName);
    if (agentToolMap) {
      agentToolMap.clear();
      this.emit('agent:tools-cleared', { agent: agentName });
    }
  }
}

// Singleton instance
let registryInstance: ToolRegistry | null = null;

export function getToolRegistry(): ToolRegistry {
  if (!registryInstance) {
    registryInstance = new ToolRegistry();
  }
  return registryInstance;
}

export function resetToolRegistry(): void {
  if (registryInstance) {
    registryInstance.removeAllListeners();
    registryInstance = null;
  }
}