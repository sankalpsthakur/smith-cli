import { promises as fs } from 'fs';
import path from 'path';
import os from 'os';
import * as yaml from 'js-yaml';
import { AgentConfig } from './tool-registry.js';

export interface AgentFileData {
  name: string;
  description: string;
  tools?: string;
  mcp_tools?: string;
  model?: string;
  priority?: number;
  token_budget?: number;
}

export interface AgentFile {
  metadata: AgentFileData;
  prompt: string;
  filepath: string;
  scope: 'project' | 'user';
}

export class AgentLoader {
  private projectAgentsDir: string;
  private userAgentsDir: string;

  constructor() {
    // Use environment variables or defaults
    this.projectAgentsDir = process.env.AGENTS_DIR || '.smith/agents';
    this.userAgentsDir = process.env.USER_AGENTS_DIR?.replace('~', os.homedir()) || 
                          path.join(os.homedir(), '.smith', 'agents');
  }

  async ensureDirectories(): Promise<void> {
    // Create directories if they don't exist
    await fs.mkdir(this.projectAgentsDir, { recursive: true }).catch(() => {});
    await fs.mkdir(this.userAgentsDir, { recursive: true }).catch(() => {});
  }

  async loadProjectAgents(): Promise<AgentConfig[]> {
    return this.loadAgentsFromDirectory(this.projectAgentsDir, 'project');
  }

  async loadUserAgents(): Promise<AgentConfig[]> {
    return this.loadAgentsFromDirectory(this.userAgentsDir, 'user');
  }

  async loadAllAgents(): Promise<AgentConfig[]> {
    const [projectAgents, userAgents] = await Promise.all([
      this.loadProjectAgents(),
      this.loadUserAgents()
    ]);

    // Merge agents, project takes precedence
    const agentMap = new Map<string, AgentConfig>();
    
    // Add user agents first
    for (const agent of userAgents) {
      agentMap.set(agent.name, agent);
    }
    
    // Override with project agents
    for (const agent of projectAgents) {
      agentMap.set(agent.name, agent);
    }

    return Array.from(agentMap.values());
  }

  private async loadAgentsFromDirectory(dir: string, scope: 'project' | 'user'): Promise<AgentConfig[]> {
    const agents: AgentConfig[] = [];

    try {
      const files = await fs.readdir(dir);
      const mdFiles = files.filter(f => f.endsWith('.md'));

      for (const file of mdFiles) {
        const filepath = path.join(dir, file);
        try {
          const agent = await this.parseAgentFile(filepath);
          if (agent) {
            agents.push(this.convertToAgentConfig(agent));
          }
        } catch (error) {
          console.error(`Failed to parse agent file ${filepath}:`, error);
        }
      }
    } catch (error) {
      // Directory might not exist yet
      if ((error as any).code !== 'ENOENT') {
        console.error(`Failed to load agents from ${dir}:`, error);
      }
    }

    return agents;
  }

  async parseAgentFile(filepath: string): Promise<AgentFile | null> {
    try {
      const content = await fs.readFile(filepath, 'utf-8');
      
      // Extract YAML frontmatter
      const frontmatterMatch = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
      
      if (!frontmatterMatch) {
        console.error(`Invalid agent file format: ${filepath}`);
        return null;
      }

      const [, yamlContent, prompt] = frontmatterMatch;
      const metadata = yaml.load(yamlContent) as AgentFileData;

      const scope = filepath.includes(this.projectAgentsDir) ? 'project' : 'user';

      return {
        metadata,
        prompt: prompt.trim(),
        filepath,
        scope
      };
    } catch (error) {
      console.error(`Failed to parse agent file ${filepath}:`, error);
      return null;
    }
  }

  private convertToAgentConfig(agentFile: AgentFile): AgentConfig {
    const { metadata } = agentFile;
    
    return {
      name: metadata.name,
      description: metadata.description,
      specializedTools: metadata.tools?.split(',').map(t => t.trim()) || [],
      allowedMCPTools: metadata.mcp_tools?.split(',').map(t => t.trim()) || [],
      tokenBudget: metadata.token_budget || 8000,
      priority: metadata.priority || 5
    };
  }

  async saveAgent(agentFile: AgentFile, scope: 'project' | 'user'): Promise<string> {
    await this.ensureDirectories();
    
    const dir = scope === 'project' ? this.projectAgentsDir : this.userAgentsDir;
    const filepath = path.join(dir, `${agentFile.metadata.name}.md`);

    // Create YAML frontmatter
    const yamlData: any = {
      name: agentFile.metadata.name,
      description: agentFile.metadata.description
    };

    if (agentFile.metadata.tools) {
      yamlData.tools = agentFile.metadata.tools;
    }
    if (agentFile.metadata.mcp_tools) {
      yamlData.mcp_tools = agentFile.metadata.mcp_tools;
    }
    if (agentFile.metadata.model) {
      yamlData.model = agentFile.metadata.model;
    }
    if (agentFile.metadata.priority !== undefined) {
      yamlData.priority = agentFile.metadata.priority;
    }
    if (agentFile.metadata.token_budget !== undefined) {
      yamlData.token_budget = agentFile.metadata.token_budget;
    }

    const yamlContent = yaml.dump(yamlData);
    const fileContent = `---\n${yamlContent}---\n\n${agentFile.prompt}\n`;

    await fs.writeFile(filepath, fileContent, 'utf-8');
    return filepath;
  }

  async deleteAgent(name: string, scope: 'project' | 'user'): Promise<boolean> {
    const dir = scope === 'project' ? this.projectAgentsDir : this.userAgentsDir;
    const filepath = path.join(dir, `${name}.md`);

    try {
      await fs.unlink(filepath);
      return true;
    } catch (error) {
      if ((error as any).code === 'ENOENT') {
        return false; // File doesn't exist
      }
      throw error;
    }
  }

  async getAgent(name: string): Promise<AgentFile | null> {
    // Check project agents first
    let filepath = path.join(this.projectAgentsDir, `${name}.md`);
    let agent = await this.parseAgentFile(filepath);
    
    if (agent) {
      return agent;
    }

    // Check user agents
    filepath = path.join(this.userAgentsDir, `${name}.md`);
    return this.parseAgentFile(filepath);
  }

  async listAgents(): Promise<{ project: AgentFile[], user: AgentFile[] }> {
    const [projectFiles, userFiles] = await Promise.all([
      this.listAgentsInDirectory(this.projectAgentsDir, 'project'),
      this.listAgentsInDirectory(this.userAgentsDir, 'user')
    ]);

    return {
      project: projectFiles,
      user: userFiles
    };
  }

  private async listAgentsInDirectory(dir: string, scope: 'project' | 'user'): Promise<AgentFile[]> {
    const agents: AgentFile[] = [];

    try {
      const files = await fs.readdir(dir);
      const mdFiles = files.filter(f => f.endsWith('.md'));

      for (const file of mdFiles) {
        const filepath = path.join(dir, file);
        const agent = await this.parseAgentFile(filepath);
        if (agent) {
          agents.push(agent);
        }
      }
    } catch (error) {
      // Directory might not exist
      if ((error as any).code !== 'ENOENT') {
        console.error(`Failed to list agents in ${dir}:`, error);
      }
    }

    return agents;
  }
}

// Singleton instance
let agentLoader: AgentLoader | null = null;

export function getAgentLoader(): AgentLoader {
  if (!agentLoader) {
    agentLoader = new AgentLoader();
  }
  return agentLoader;
}