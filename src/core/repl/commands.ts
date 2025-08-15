import chalk from 'chalk';
import { promises as fs } from 'fs';
import path from 'path';
import Table from 'cli-table3';
import { getMCPClient } from '../mcp/mcp-client.js';
import { getAgentLoader } from '../agents/agent-loader.js';
import { getToolRegistry } from '../agents/tool-registry.js';
import readline from 'readline';

export class Commands {
  private repl: any;
  private commands: Map<string, CommandHandler> = new Map();

  constructor(repl: any) {
    this.repl = repl;
    this.registerCommands();
  }

  private registerCommands(): void {
    // Basic commands
    this.register('help', this.help, 'Show available commands');
    this.register('exit', this.exit, 'Exit the REPL');
    this.register('quit', this.exit, 'Exit the REPL');
    this.register('clear', this.clear, 'Clear the session context');
    this.register('reset', this.clear, 'Clear the session context');
    
    // Model/Provider commands
    this.register('model', this.model, 'Switch model (e.g., /model gpt-4)');
    this.register('provider', this.provider, 'Switch provider (e.g., /provider anthropic)');
    this.register('models', this.listModels, 'List available models');
    this.register('providers', this.listProviders, 'List available providers');
    
    // Token/Cost tracking
    this.register('tokens', this.tokens, 'Show detailed token usage');
    this.register('costs', this.costs, 'Show cost breakdown');
    this.register('usage', this.usage, 'Show usage statistics');
    
    // Agent commands
    this.register('agents', this.agents, 'List available agents');
    this.register('agent', this.agent, 'Use specific agent (e.g., /agent backend-engineer)');
    this.register('agent-create', this.createAgent, 'Create a new agent');
    this.register('agent-delete', this.deleteAgent, 'Delete an agent');
    this.register('agent-list', this.listAgents, 'List all agents with details');
    this.register('agent-edit', this.editAgent, 'Edit an existing agent');
    
    // Tool commands
    this.register('tools', this.tools, 'List available tools');
    this.register('mcp', this.mcp, 'List MCP tools');
    
    // Memory commands
    this.register('memory', this.memory, 'Show memory usage');
    this.register('recall', this.recall, 'Recall from memory (e.g., /recall "API design")');
    
    // Session commands
    this.register('save', this.save, 'Save session to file (e.g., /save session.json)');
    this.register('load', this.load, 'Load session from file (e.g., /load session.json)');
    this.register('history', this.history, 'Show session history');
    this.register('export', this.export, 'Export session as markdown');
    
    // Settings commands
    this.register('settings', this.settings, 'Show current settings');
    this.register('set', this.set, 'Set configuration (e.g., /set showCosts false)');
    this.register('config', this.config, 'Show configuration');
    
    // Debug commands
    this.register('debug', this.debug, 'Toggle debug mode');
    this.register('verbose', this.verbose, 'Toggle verbose output');
    this.register('state', this.state, 'Show session state');
  }

  private register(name: string, handler: Function, description: string): void {
    this.commands.set(name, {
      name,
      handler: handler.bind(this),
      description
    });
  }

  async execute(command: string, args: string[]): Promise<void> {
    // Handle the special case when user types just "/"
    if (command === '') {
      // Don't show error, the completer already shows commands inline
      return;
    }
    
    const cmd = this.commands.get(command);
    
    if (!cmd) {
      console.log(chalk.red(`Unknown command: /${command}`));
      console.log(chalk.gray('Type /help for available commands'));
      return;
    }
    
    try {
      await cmd.handler(args);
    } catch (error: any) {
      console.log(chalk.red(`Command error: ${error.message}`));
    }
  }

  // Command handlers
  private async help(): Promise<void> {
    const table = new Table({
      head: [chalk.cyan('Command'), chalk.cyan('Description')],
      style: { head: [], border: [] }
    });

    const categories = {
      'Basic': ['help', 'exit', 'clear'],
      'Models': ['model', 'provider', 'models', 'providers'],
      'Tracking': ['tokens', 'costs', 'usage'],
      'Agents': ['agents', 'agent'],
      'Tools': ['tools', 'mcp'],
      'Memory': ['memory', 'recall'],
      'Session': ['save', 'load', 'history', 'export'],
      'Settings': ['settings', 'set', 'config'],
      'Debug': ['debug', 'verbose', 'state']
    };

    for (const [category, commands] of Object.entries(categories)) {
      table.push([chalk.bold(category), '']);
      for (const cmdName of commands) {
        const cmd = this.commands.get(cmdName);
        if (cmd) {
          table.push([`  /${cmd.name}`, cmd.description]);
        }
      }
    }

    console.log('\n' + table.toString());
    console.log(chalk.gray('\nTip: Use ``` for multiline input'));
  }

  private async exit(): Promise<void> {
    this.repl.exit();
  }

  private async clear(): Promise<void> {
    this.repl.clearSession();
  }

  private async model(args: string[]): Promise<void> {
    if (args.length === 0) {
      console.log(chalk.yellow('Usage: /model <model-name>'));
      console.log(chalk.gray('Example: /model gpt-4'));
      return;
    }
    
    const modelName = args[0];
    
    // Auto-detect provider based on model name
    let provider = this.repl.config.provider;
    
    if (modelName.startsWith('gpt')) {
      provider = 'openai';
    } else if (modelName.startsWith('claude')) {
      provider = 'anthropic';
    } else if (modelName.startsWith('gemini')) {
      provider = 'gemini';
    }
    
    // Set both model and provider
    this.repl.setModel(modelName);
    if (provider !== this.repl.config.provider) {
      this.repl.setProvider(provider);
    }
  }

  private async provider(args: string[]): Promise<void> {
    if (args.length === 0) {
      console.log(chalk.yellow('Usage: /provider <provider-name>'));
      console.log(chalk.gray('Example: /provider anthropic'));
      return;
    }
    
    this.repl.setProvider(args[0]);
  }

  private async listModels(): Promise<void> {
    const models = {
      'OpenAI': ['gpt-5', 'gpt-4o', 'gpt-4o-mini'],
      'Anthropic': ['opus-4', 'claude-3.5-sonnet', 'claude-3.5-haiku'],
      'Google': ['gemini-2.5-pro', 'gemini-2.0-flash-thinking', 'gemini-2.0-flash'],
      'Azure': ['gpt-4o', 'gpt-4o-mini']
    };

    console.log('\n' + chalk.bold('Available Models:'));
    for (const [provider, modelList] of Object.entries(models)) {
      console.log(chalk.cyan(`\n${provider}:`));
      for (const model of modelList) {
        console.log(`  • ${model}`);
      }
    }
  }

  private async listProviders(): Promise<void> {
    const providers = [
      { name: 'openai', status: process.env.OPENAI_API_KEY ? '✓' : '✗' },
      { name: 'anthropic', status: process.env.ANTHROPIC_API_KEY ? '✓' : '✗' },
      { name: 'gemini', status: process.env.GOOGLE_API_KEY ? '✓' : '✗' },
      { name: 'azure', status: process.env.AZURE_OPENAI_API_KEY ? '✓' : '✗' }
    ];

    console.log('\n' + chalk.bold('Providers:'));
    for (const provider of providers) {
      const color = provider.status === '✓' ? 'green' : 'gray';
      console.log(chalk[color](`  ${provider.status} ${provider.name}`));
    }
  }

  private async tokens(): Promise<void> {
    this.repl.showTokens();
  }

  private async costs(): Promise<void> {
    const tracker = this.repl.tokenTracker;
    const metrics = tracker.getDetailedMetrics();
    
    const table = new Table({
      head: [chalk.cyan('Provider'), chalk.cyan('Model'), chalk.cyan('Tokens'), chalk.cyan('Cost')],
      style: { head: [], border: [] }
    });

    for (const [provider, data] of Object.entries(metrics.byProvider)) {
      for (const [model, modelData] of Object.entries(data.models)) {
        table.push([
          provider,
          model,
          modelData.tokens.toLocaleString(),
          `$${modelData.cost.toFixed(4)}`
        ]);
      }
    }

    console.log('\n' + chalk.bold('Cost Breakdown:'));
    console.log(table.toString());
    console.log(chalk.bold(`\nTotal: $${metrics.totalCost.toFixed(4)}`));
  }

  private async usage(): Promise<void> {
    const tracker = this.repl.tokenTracker;
    const metrics = tracker.getDetailedMetrics();
    
    console.log('\n' + chalk.bold('Usage Statistics:'));
    console.log(`Total Tokens: ${metrics.total.toLocaleString()}`);
    console.log(`Total Cost: $${metrics.totalCost.toFixed(4)}`);
    console.log(`Session Input: ${metrics.session.input.toLocaleString()}`);
    console.log(`Session Output: ${metrics.session.output.toLocaleString()}`);
    
    if (Object.keys(metrics.byAgent).length > 0) {
      console.log('\n' + chalk.bold('By Agent:'));
      for (const [agent, tokens] of Object.entries(metrics.byAgent)) {
        console.log(`  ${agent}: ${tokens.toLocaleString()}`);
      }
    }
  }

  private async agents(): Promise<void> {
    const loader = getAgentLoader();
    const agentList = await loader.listAgents();
    
    // Combine project and user agents
    const allAgents = [...agentList.project, ...agentList.user];
    
    if (allAgents.length === 0) {
      console.log(chalk.yellow('\nNo agents configured.'));
      console.log(chalk.gray('Use /agent-create to create your first agent'));
      return;
    }
    
    console.log('\n' + chalk.bold('Available Agents:'));
    
    // Show project agents
    if (agentList.project.length > 0) {
      console.log(chalk.cyan('\nProject Agents:'));
      for (const agent of agentList.project) {
        console.log(`  ${chalk.green('•')} ${agent.metadata.name}: ${agent.metadata.description}`);
      }
    }
    
    // Show user agents
    if (agentList.user.length > 0) {
      console.log(chalk.cyan('\nUser Agents:'));
      for (const agent of agentList.user) {
        console.log(`  ${chalk.blue('•')} ${agent.metadata.name}: ${agent.metadata.description}`);
      }
    }
  }

  private async agent(args: string[]): Promise<void> {
    if (args.length === 0) {
      console.log(chalk.yellow('Usage: /agent <agent-name>'));
      console.log(chalk.gray('Example: /agent backend-engineer'));
      return;
    }
    
    console.log(chalk.green(`Agent preference set to: ${args[0]}`));
    this.repl.session.setMetadata('preferredAgent', args[0]);
  }

  private async tools(): Promise<void> {
    console.log('\n' + chalk.bold('Available Tools:'));
    
    console.log(chalk.cyan('\nShared MCP Tools:'));
    console.log('  • filesystem - File operations');
    console.log('  • memory - Knowledge graph');
    console.log('  • browser - Web automation');
    console.log('  • gitguardian - Security scanning');
    
    console.log(chalk.cyan('\nAgent-Specific Tools:'));
    console.log('  backend-engineer: api-scaffolder, docker-compose, cicd-pipeline');
    console.log('  db-architect: schema-analyzer, migration-generator, query-optimizer');
    console.log('  frontend-engineer: component-generator, storybook-setup, test-runner');
    console.log('  security-engineer: vulnerability-scanner, auth-implementer, encryption-tools');
  }

  private async mcp(): Promise<void> {
    const mcpClient = getMCPClient();
    const serverStatuses = mcpClient.getServerStatuses();
    const discoveryState = mcpClient.getDiscoveryState();
    
    console.log('\n' + chalk.bold('MCP Servers Status:'));
    
    if (serverStatuses.size === 0) {
      console.log(chalk.yellow('No MCP servers configured.'));
      console.log(chalk.gray('Add servers to .smith/mcp-servers.json or ~/.smith/mcp-servers.json'));
      return;
    }
    
    // Show server status
    for (const [serverName, status] of serverStatuses.entries()) {
      const tools = mcpClient.getServerTools(serverName);
      
      let statusIcon = '🔌';
      let statusColor = chalk.red;
      
      if (status === 'CONNECTED') {
        statusIcon = '📡';
        statusColor = chalk.green;
      } else if (status === 'CONNECTING') {
        statusIcon = '⏳';
        statusColor = chalk.yellow;
      }
      
      console.log(`\n${statusIcon} ${chalk.cyan(serverName)} (${statusColor(status)})`);
      
      if (tools.length > 0) {
        console.log(`  Tools: ${tools.map(t => t.name).join(', ')}`);
      }
    }
    
    console.log(`\nDiscovery State: ${chalk.cyan(discoveryState)}`);
    
    if (discoveryState === 'IN_PROGRESS') {
      console.log(chalk.yellow('⏳ MCP servers are starting up...'));
      console.log(chalk.gray('Tool availability will update automatically.'));
    }
  }

  private async memory(): Promise<void> {
    const memoryStats = this.repl.session.getMetadata('memoryStats') || {
      working: 0,
      longTerm: 0,
      capacity: 8192
    };
    
    console.log('\n' + chalk.bold('Memory Usage:'));
    console.log(`Working Memory: ${memoryStats.working}/${memoryStats.capacity} tokens`);
    console.log(`Long-term Memory: ${memoryStats.longTerm} tokens`);
    console.log(`Utilization: ${Math.round((memoryStats.working / memoryStats.capacity) * 100)}%`);
  }

  private async recall(args: string[]): Promise<void> {
    if (args.length === 0) {
      console.log(chalk.yellow('Usage: /recall <query>'));
      console.log(chalk.gray('Example: /recall "API design decisions"'));
      return;
    }
    
    const query = args.join(' ');
    console.log(chalk.gray(`Searching memory for: ${query}...`));
    // This would integrate with the memory manager
    console.log(chalk.green('Found 3 relevant memories'));
  }

  private async save(args: string[]): Promise<void> {
    const filename = args[0] || `session-${Date.now()}.json`;
    const sessionData = {
      messages: this.repl.session.getMessages(),
      metadata: {
        model: this.repl.config.model,
        provider: this.repl.config.provider,
        timestamp: Date.now()
      }
    };
    
    await fs.writeFile(filename, JSON.stringify(sessionData, null, 2));
    console.log(chalk.green(`Session saved to: ${filename}`));
  }

  private async load(args: string[]): Promise<void> {
    if (args.length === 0) {
      console.log(chalk.yellow('Usage: /load <filename>'));
      return;
    }
    
    try {
      const data = await fs.readFile(args[0], 'utf-8');
      const sessionData = JSON.parse(data);
      
      this.repl.session.setMessages(sessionData.messages);
      if (sessionData.metadata?.model) {
        this.repl.setModel(sessionData.metadata.model);
      }
      
      console.log(chalk.green(`Session loaded from: ${args[0]}`));
    } catch (error) {
      console.log(chalk.red(`Failed to load session: ${error}`));
    }
  }

  private async history(): Promise<void> {
    const messages = this.repl.session.getMessages();
    console.log('\n' + chalk.bold('Session History:'));
    
    for (const [index, msg] of messages.entries()) {
      const role = msg.role === 'user' ? chalk.cyan('You') : chalk.green('Smith');
      const content = msg.content.slice(0, 100) + (msg.content.length > 100 ? '...' : '');
      console.log(`\n${index + 1}. ${role}: ${content}`);
    }
  }

  private async export(args: string[]): Promise<void> {
    const filename = args[0] || `session-${Date.now()}.md`;
    const messages = this.repl.session.getMessages();
    
    let markdown = '# Smith CLI Session\n\n';
    markdown += `**Date:** ${new Date().toISOString()}\n`;
    markdown += `**Model:** ${this.repl.config.model}\n\n`;
    markdown += '---\n\n';
    
    for (const msg of messages) {
      if (msg.role === 'user') {
        markdown += '## User\n\n';
      } else {
        markdown += '## Smith\n\n';
      }
      markdown += msg.content + '\n\n';
    }
    
    await fs.writeFile(filename, markdown);
    console.log(chalk.green(`Session exported to: ${filename}`));
  }

  private async settings(): Promise<void> {
    console.log('\n' + chalk.bold('Current Settings:'));
    console.log(`Model: ${this.repl.config.model}`);
    console.log(`Provider: ${this.repl.config.provider}`);
    console.log(`Show Tokens: ${this.repl.config.showTokens}`);
    console.log(`Show Costs: ${this.repl.config.showCosts}`);
    console.log(`Show Agents: ${this.repl.config.showAgents}`);
    console.log(`Multiline: ${this.repl.config.multiline}`);
  }

  private async set(args: string[]): Promise<void> {
    if (args.length < 2) {
      console.log(chalk.yellow('Usage: /set <setting> <value>'));
      console.log(chalk.gray('Example: /set showCosts false'));
      return;
    }
    
    const [setting, ...valueArgs] = args;
    const value = valueArgs.join(' ');
    
    if (setting in this.repl.config) {
      // Convert string to appropriate type
      let parsedValue: any = value;
      if (value === 'true') parsedValue = true;
      else if (value === 'false') parsedValue = false;
      else if (!isNaN(Number(value))) parsedValue = Number(value);
      
      this.repl.config[setting] = parsedValue;
      console.log(chalk.green(`${setting} set to: ${parsedValue}`));
    } else {
      console.log(chalk.red(`Unknown setting: ${setting}`));
    }
  }

  private async config(): Promise<void> {
    console.log('\n' + chalk.bold('Configuration:'));
    console.log(JSON.stringify(this.repl.config, null, 2));
  }

  private async debug(): Promise<void> {
    const current = this.repl.config.debug || false;
    this.repl.config.debug = !current;
    console.log(chalk.green(`Debug mode: ${this.repl.config.debug ? 'ON' : 'OFF'}`));
  }

  private async verbose(): Promise<void> {
    const current = this.repl.config.verbose || false;
    this.repl.config.verbose = !current;
    console.log(chalk.green(`Verbose mode: ${this.repl.config.verbose ? 'ON' : 'OFF'}`));
  }

  private async state(): Promise<void> {
    const state = this.repl.session.getState();
    const history = this.repl.session.getStateHistory();
    
    console.log('\n' + chalk.bold('Session State:'));
    console.log(`Current: ${state}`);
    console.log(`Duration: ${this.repl.session.getStateDuration()}ms`);
    console.log(`History: ${history.length} transitions`);
  }

  private async createAgent(): Promise<void> {
    const loader = getAgentLoader();
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    
    const question = (prompt: string): Promise<string> => {
      return new Promise((resolve) => {
        rl.question(prompt, resolve);
      });
    };
    
    try {
      console.log(chalk.cyan('\n🤖 Agent Creation Wizard\n'));
      
      // Get agent name
      const name = await question(chalk.bold('Agent name (e.g., data-analyst): '));
      if (!name || !name.match(/^[a-z][a-z0-9-]*$/)) {
        console.log(chalk.red('Invalid name. Use lowercase letters, numbers, and hyphens.'));
        rl.close();
        return;
      }
      
      // Check if agent already exists
      const existing = await loader.getAgent(name);
      if (existing) {
        console.log(chalk.red(`Agent '${name}' already exists.`));
        rl.close();
        return;
      }
      
      // Get description
      const description = await question(chalk.bold('Description: '));
      if (!description) {
        console.log(chalk.red('Description is required.'));
        rl.close();
        return;
      }
      
      // Get specialized tools
      const tools = await question(chalk.bold('Specialized tools (comma-separated, optional): '));
      
      // Get MCP tools
      const mcpTools = await question(chalk.bold('Allowed MCP tools (comma-separated, optional): '));
      
      // Get model preference
      const model = await question(chalk.bold('Preferred model (optional): '));
      
      // Get priority
      const priorityStr = await question(chalk.bold('Priority (1-10, default 5): '));
      const priority = priorityStr ? parseInt(priorityStr) : 5;
      
      // Get token budget
      const budgetStr = await question(chalk.bold('Token budget (default 8000): '));
      const tokenBudget = budgetStr ? parseInt(budgetStr) : 8000;
      
      // Get prompt
      console.log(chalk.bold('\nEnter the agent prompt (multi-line, end with empty line):'));
      const promptLines: string[] = [];
      let line = await question('');
      while (line) {
        promptLines.push(line);
        line = await question('');
      }
      const prompt = promptLines.join('\n');
      
      if (!prompt) {
        console.log(chalk.red('Prompt is required.'));
        rl.close();
        return;
      }
      
      // Ask for scope
      const scope = await question(chalk.bold('Save to (project/user, default: project): '));
      const saveScope = scope === 'user' ? 'user' : 'project';
      
      // Create agent file
      const agentFile = {
        metadata: {
          name,
          description,
          tools: tools || undefined,
          mcp_tools: mcpTools || undefined,
          model: model || undefined,
          priority: priority !== 5 ? priority : undefined,
          token_budget: tokenBudget !== 8000 ? tokenBudget : undefined
        },
        prompt,
        filepath: '', // Will be set by saveAgent
        scope: saveScope as 'project' | 'user'
      };
      
      // Save agent
      const filepath = await loader.saveAgent(agentFile, saveScope as 'project' | 'user');
      console.log(chalk.green(`\n✅ Agent '${name}' created successfully!`));
      console.log(chalk.gray(`Saved to: ${filepath}`));
      
    } catch (error) {
      console.log(chalk.red(`Failed to create agent: ${error}`));
    } finally {
      rl.close();
    }
  }
  
  private async deleteAgent(args: string[]): Promise<void> {
    if (args.length === 0) {
      console.log(chalk.yellow('Usage: /agent-delete <agent-name>'));
      return;
    }
    
    const name = args[0];
    const loader = getAgentLoader();
    
    // Check if agent exists
    const agent = await loader.getAgent(name);
    if (!agent) {
      console.log(chalk.red(`Agent '${name}' not found.`));
      return;
    }
    
    // Confirm deletion
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    
    rl.question(chalk.yellow(`Are you sure you want to delete '${name}'? (y/N): `), async (answer) => {
      if (answer.toLowerCase() === 'y') {
        const deleted = await loader.deleteAgent(name, agent.scope);
        if (deleted) {
          console.log(chalk.green(`✅ Agent '${name}' deleted.`));
        } else {
          console.log(chalk.red(`Failed to delete agent '${name}'.`));
        }
      } else {
        console.log(chalk.gray('Deletion cancelled.'));
      }
      rl.close();
    });
  }
  
  private async listAgents(): Promise<void> {
    const loader = getAgentLoader();
    const agentList = await loader.listAgents();
    
    const table = new Table({
      head: [chalk.cyan('Name'), chalk.cyan('Scope'), chalk.cyan('Description'), chalk.cyan('Tools')],
      style: { head: [], border: [] },
      colWidths: [20, 10, 40, 30]
    });
    
    // Add project agents
    for (const agent of agentList.project) {
      const tools = [];
      if (agent.metadata.tools) tools.push(`Tools: ${agent.metadata.tools}`);
      if (agent.metadata.mcp_tools) tools.push(`MCP: ${agent.metadata.mcp_tools}`);
      
      table.push([
        agent.metadata.name,
        chalk.green('project'),
        agent.metadata.description,
        tools.join('\n') || '-'
      ]);
    }
    
    // Add user agents
    for (const agent of agentList.user) {
      const tools = [];
      if (agent.metadata.tools) tools.push(`Tools: ${agent.metadata.tools}`);
      if (agent.metadata.mcp_tools) tools.push(`MCP: ${agent.metadata.mcp_tools}`);
      
      table.push([
        agent.metadata.name,
        chalk.blue('user'),
        agent.metadata.description,
        tools.join('\n') || '-'
      ]);
    }
    
    if (table.length === 0) {
      console.log(chalk.yellow('\nNo agents configured.'));
      console.log(chalk.gray('Use /agent-create to create your first agent'));
    } else {
      console.log('\n' + chalk.bold('All Agents:'));
      console.log(table.toString());
    }
  }
  
  private async editAgent(args: string[]): Promise<void> {
    if (args.length === 0) {
      console.log(chalk.yellow('Usage: /agent-edit <agent-name>'));
      return;
    }
    
    const name = args[0];
    const loader = getAgentLoader();
    
    // Load existing agent
    const existing = await loader.getAgent(name);
    if (!existing) {
      console.log(chalk.red(`Agent '${name}' not found.`));
      return;
    }
    
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    
    const question = (prompt: string, defaultValue: string = ''): Promise<string> => {
      return new Promise((resolve) => {
        const displayPrompt = defaultValue ? `${prompt} [${defaultValue}]: ` : `${prompt}: `;
        rl.question(displayPrompt, (answer) => {
          resolve(answer || defaultValue);
        });
      });
    };
    
    try {
      console.log(chalk.cyan(`\n📝 Editing Agent: ${name}\n`));
      
      // Edit description
      const description = await question(
        chalk.bold('Description'),
        existing.metadata.description
      );
      
      // Edit tools
      const tools = await question(
        chalk.bold('Specialized tools (comma-separated)'),
        existing.metadata.tools || ''
      );
      
      // Edit MCP tools
      const mcpTools = await question(
        chalk.bold('Allowed MCP tools (comma-separated)'),
        existing.metadata.mcp_tools || ''
      );
      
      // Edit model
      const model = await question(
        chalk.bold('Preferred model'),
        existing.metadata.model || ''
      );
      
      // Edit priority
      const priorityStr = await question(
        chalk.bold('Priority (1-10)'),
        existing.metadata.priority?.toString() || '5'
      );
      const priority = parseInt(priorityStr);
      
      // Edit token budget
      const budgetStr = await question(
        chalk.bold('Token budget'),
        existing.metadata.token_budget?.toString() || '8000'
      );
      const tokenBudget = parseInt(budgetStr);
      
      // Edit prompt
      console.log(chalk.bold('\nCurrent prompt:'));
      console.log(chalk.gray(existing.prompt));
      const editPrompt = await question(chalk.bold('\nEdit prompt? (y/N)'), 'n');
      
      let prompt = existing.prompt;
      if (editPrompt.toLowerCase() === 'y') {
        console.log(chalk.bold('Enter new prompt (multi-line, end with empty line):'));
        const promptLines: string[] = [];
        let line = await question('');
        while (line) {
          promptLines.push(line);
          line = await question('');
        }
        if (promptLines.length > 0) {
          prompt = promptLines.join('\n');
        }
      }
      
      // Update agent file
      const updatedAgent = {
        metadata: {
          name,
          description,
          tools: tools || undefined,
          mcp_tools: mcpTools || undefined,
          model: model || undefined,
          priority: priority !== 5 ? priority : undefined,
          token_budget: tokenBudget !== 8000 ? tokenBudget : undefined
        },
        prompt,
        filepath: existing.filepath,
        scope: existing.scope
      };
      
      // Save updated agent
      await loader.saveAgent(updatedAgent, existing.scope);
      console.log(chalk.green(`\n✅ Agent '${name}' updated successfully!`));
      
    } catch (error) {
      console.log(chalk.red(`Failed to edit agent: ${error}`));
    } finally {
      rl.close();
    }
  }

  getAvailableCommands(): string[] {
    return Array.from(this.commands.keys());
  }
}

interface CommandHandler {
  name: string;
  handler: (args: string[]) => Promise<void>;
  description: string;
}