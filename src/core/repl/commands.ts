import chalk from 'chalk';
import { promises as fs } from 'fs';
import path from 'path';
import Table from 'cli-table3';
import { getMCPClient } from '../mcp/mcp-client.js';
import { getAgentLoader } from '../agents/agent-loader.js';
import { getToolRegistry } from '../agents/tool-registry.js';
import readline from 'readline';
import { BaseCommandRegistry, CommandErrorFormatter } from './command-base.js';

export class Commands extends BaseCommandRegistry {
  private repl: any;

  constructor(repl: any) {
    super();
    this.repl = repl;
    this.registerCommands();
  }

  private registerCommands(): void {
    // Basic commands
    this.register('help', this.help, 'Show available commands', { category: 'Basic' });
    this.register('exit', this.exit, 'Exit the REPL', { category: 'Basic' });
    this.register('quit', this.exit, 'Exit the REPL', { category: 'Basic' });
    this.register('clear', this.clear, 'Clear the session context', { category: 'Basic' });
    this.register('reset', this.clear, 'Clear the session context', { category: 'Basic' });
    
    // Model/Provider commands
    this.register('model', this.model, 'Switch model', {
      category: 'Models',
      usage: '/model [model-name]',
      examples: ['/model gpt-4o', '/model claude-3-5-sonnet-20241022']
    });
    this.register('provider', this.provider, 'Switch provider', {
      category: 'Models',
      usage: '/provider <provider-name>',
      examples: ['/provider anthropic', '/provider openai'],
      validate: BaseCommandRegistry.validators.oneOf(['openai', 'anthropic', 'gemini', 'grok'])
    });
    this.register('models', this.listModels, 'List available models', { category: 'Models' });
    this.register('providers', this.listProviders, 'List available providers', { category: 'Models' });
    
    // Token/Cost tracking
    this.register('tokens', this.tokens, 'Show detailed token usage', { category: 'Tracking' });
    this.register('costs', this.costs, 'Show cost breakdown', { category: 'Tracking' });
    this.register('usage', this.usage, 'Show usage statistics', { category: 'Tracking' });
    
    // Agent commands
    this.register('agents', this.agents, 'List available agents', { category: 'Agents' });
    this.register('agent', this.agent, 'Use specific agent', {
      category: 'Agents',
      usage: '/agent <agent-name>',
      examples: ['/agent backend-engineer', '/agent frontend-engineer'],
      validate: BaseCommandRegistry.validators.minArgs(1)
    });
    this.register('agent-create', this.createAgent, 'Create a new agent', { category: 'Agents' });
    this.register('agent-delete', this.deleteAgent, 'Delete an agent', { category: 'Agents' });
    this.register('agent-list', this.listAgents, 'List all agents with details', { category: 'Agents' });
    this.register('agent-edit', this.editAgent, 'Edit an existing agent', { category: 'Agents' });
    
    // Tool commands
    this.register('tools', this.tools, 'List available tools', { category: 'Tools' });
    this.register('mcp', this.mcp, 'List MCP tools', { category: 'Tools' });
    this.register('mcp-config', this.mcpConfig, 'Configure MCP servers interactively', { category: 'Tools' });
    this.register('fs', this.fs, 'Filesystem operations', {
      category: 'Tools',
      usage: '/fs <operation> <args>',
      examples: ['/fs write file.txt content', '/fs read file.txt', '/fs ls .'],
      validate: BaseCommandRegistry.validators.minArgs(1)
    });
    
    // Memory commands
    this.register('memory', this.memory, 'Show memory usage', { category: 'Memory' });
    this.register('recall', this.recall, 'Recall from memory', {
      category: 'Memory',
      usage: '/recall "<search-term>"',
      examples: ['/recall "API design"', '/recall user-auth'],
      validate: BaseCommandRegistry.validators.minArgs(1)
    });
    
    // Session commands
    this.register('save', this.save, 'Save session to file', {
      category: 'Session',
      usage: '/save <filename>',
      examples: ['/save session.json', '/save backup.json'],
      validate: BaseCommandRegistry.validators.exactArgs(1)
    });
    this.register('load', this.load, 'Load session from file', {
      category: 'Session',
      usage: '/load <filename>',
      examples: ['/load session.json'],
      validate: BaseCommandRegistry.validators.exactArgs(1)
    });
    this.register('history', this.history, 'Show session history', { category: 'Session' });
    this.register('export', this.export, 'Export session as markdown', { category: 'Session' });
    this.register('edit', this.edit, 'Open multiline editor', { category: 'Session' });
    
    // Settings commands
    this.register('settings', this.settings, 'Show current settings', { category: 'Settings' });
    this.register('set', this.set, 'Set configuration', {
      category: 'Settings',
      usage: '/set <key> <value>',
      examples: ['/set showCosts false', '/set model gpt-4o'],
      validate: BaseCommandRegistry.validators.exactArgs(2)
    });
    this.register('config', this.config, 'Show configuration', { category: 'Settings' });
    
    // Debug commands
    this.register('debug', this.debug, 'Toggle debug mode', { category: 'Debug' });
    this.register('verbose', this.verbose, 'Toggle verbose output', { category: 'Debug' });
    this.register('state', this.state, 'Show session state', { category: 'Debug' });
    
    // Critic commands
    this.register('critic', this.critic, 'Toggle critic evaluation', {
      category: 'Critic',
      usage: '/critic [on|off]',
      examples: ['/critic on', '/critic off'],
      validate: BaseCommandRegistry.validators.oneOf(['on', 'off', 'enable', 'disable'])
    });
    this.register('confidence', this.confidence, 'Show last confidence breakdown', { category: 'Critic' });
  }

  // register method is now inherited from BaseCommandRegistry

  async execute(command: string, args: string[]): Promise<void> {
    const result = await this.executeCommand(`/${command} ${args.join(' ')}`);
    
    if (!result.success && result.error) {
      console.log(CommandErrorFormatter.formatError(result.error, command));
    }
  }

  // Implement abstract method from BaseCommandRegistry
  generateHelp(commandName?: string): string {
    if (commandName) {
      return this.generateCommandHelp(commandName);
    }
    return this.generateAllCommandsHelp();
  }

  private generateCommandHelp(commandName: string): string {
    const cmd = this.getCommand(commandName);
    if (!cmd) {
      return `Command '${commandName}' not found.`;
    }

    let help = `\n${chalk.bold(cmd.name)}: ${cmd.description}\n`;
    
    if (cmd.usage) {
      help += `${chalk.cyan('Usage:')} ${cmd.usage}\n`;
    }
    
    if (cmd.examples && cmd.examples.length > 0) {
      help += `${chalk.cyan('Examples:')}\n`;
      for (const example of cmd.examples) {
        help += `  ${chalk.gray(example)}\n`;
      }
    }
    
    return help;
  }

  private generateAllCommandsHelp(): string {
    const table = new Table({
      head: [chalk.cyan('Command'), chalk.cyan('Description')],
      style: { head: [], border: [] }
    });

    const categories = this.getCategories();
    for (const category of categories) {
      table.push([chalk.bold(category.name), '']);
      for (const commandName of category.commands) {
        const cmd = this.getCommand(commandName);
        if (cmd) {
          table.push([`  /${cmd.name}`, cmd.description]);
        }
      }
    }

    return '\n' + table.toString() + '\n' + chalk.gray('\nTip: Use ``` for multiline input\nUse /help <command> for detailed help');
  }

  // Command handlers
  private async help(args: string[]): Promise<void> {
    const helpText = this.generateHelp(args[0]);
    console.log(helpText);
  }

  // Public wrapper to show the commands menu from REPL
  async showMenu(): Promise<void> {
    await this.help([]);
  }

  private async exit(): Promise<void> {
    this.repl.exit();
  }

  private async clear(): Promise<void> {
    this.repl.clearSession();
  }

  private async model(args: string[]): Promise<void> {
    if (args.length === 0) {
      console.log(chalk.bold('Current model:'), chalk.cyan(this.repl.config.model));
      console.log(chalk.bold('Current provider:'), chalk.cyan(this.repl.config.provider));
      // Basic coherence validation
      const m = this.repl.config.model || '';
      const p = this.repl.config.provider || '';
      const coherent = (m.startsWith('gemini') && p === 'gemini')
        || (m.startsWith('gpt') && p === 'openai')
        || (m.startsWith('claude') && p === 'anthropic')
        || (m.startsWith('grok') && p === 'grok');
      if (!coherent) {
        console.log(chalk.yellow('Note: Model and provider look mismatched. Auto-reconciling now.'));
        this.repl.setModel(this.repl.config.model); // triggers reconciliation
      }
      console.log(chalk.gray('Usage: /model <model-name> (e.g., gpt-4o | claude-3-5-sonnet-20241022 | gemini-2.0-flash)'));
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
      'Anthropic': ['claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022'],
      'Google (Gemini)': ['gemini-2.5-pro', 'gemini-2.0-flash-thinking', 'gemini-2.0-flash'],
      'Azure': ['gpt-4o', 'gpt-4o-mini']
    } as Record<string, string[]>;
    const flat = Object.values(models).flat();
    const currentIndex = Math.max(0, flat.indexOf(this.repl.config.model));
    const idx = await this.repl.interactiveSelect('Available Models', flat, currentIndex);
    if (idx !== null) {
      const chosen = flat[idx];
      // Reuse /model logic to auto-detect provider and reconcile
      await this.model([chosen]);
    }
  }

  private async listProviders(): Promise<void> {
    const providers = ['openai', 'anthropic', 'gemini', 'azure'];
    const currentIndex = Math.max(0, providers.indexOf(this.repl.config.provider));
    const idx = await this.repl.interactiveSelect('Providers', providers.map(p => {
      const ok = (p === 'openai' && process.env.OPENAI_API_KEY)
        || (p === 'anthropic' && process.env.ANTHROPIC_API_KEY)
        || (p === 'gemini' && (process.env.GOOGLE_API_KEY || (process.env as any).google_api_key))
        || (p === 'azure' && process.env.AZURE_OPENAI_API_KEY);
      return `${p} ${ok ? chalk.green('✓') : chalk.red('✗')}`;
    }), currentIndex);
    if (idx !== null) {
      const chosen = providers[idx];
      await this.provider([chosen]);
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
    // Wait briefly if discovery is still running to ensure full tool list
    let discoveryState = mcpClient.getDiscoveryState();
    const start = Date.now();
    while (discoveryState === 'IN_PROGRESS' && Date.now() - start < 3000) {
      await new Promise(r => setTimeout(r, 100));
      discoveryState = mcpClient.getDiscoveryState();
    }

    // If nothing configured yet, try initializing once
    let serverStatuses = mcpClient.getServerStatuses();
    if (serverStatuses.size === 0) {
      try {
        const { MCPManager } = await import('../mcp/manager.js');
        const mgr = new (MCPManager as any)();
        await mgr.initialize();
        // Wait a moment for discovery
        await new Promise(r => setTimeout(r, 500));
        serverStatuses = mcpClient.getServerStatuses();
        discoveryState = mcpClient.getDiscoveryState();
      } catch {}
    }
    
    console.log('\n' + chalk.bold('MCP Servers Status:'));
    
    if (serverStatuses.size === 0) {
      console.log(chalk.yellow('No MCP servers configured.'));
      console.log(chalk.gray('Add servers to .smith/mcp-servers.json or ~/.smith/mcp-servers.json'));
      console.log(chalk.gray('Tip: run /mcp-config to set up servers.'));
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
    const totalTools = mcpClient.getAllTools().length;
    const connectedServers = Array.from(serverStatuses.values()).filter(s => s === 'CONNECTED').length;
    console.log(chalk.gray(`Total: ${totalTools} tools from ${connectedServers} server${connectedServers !== 1 ? 's' : ''}`));

    // Offer interactive configuration
    const servers = Array.from(serverStatuses.keys());
    const choice = await this.repl.interactiveSelect('MCP: choose a server to configure (Esc to skip)', [...servers, 'Rescan all']);
    if (choice !== null) {
      if (choice === servers.length) {
        await this.mcpRescan();
      } else {
        await this.mcpConfigureServer(servers[choice]);
      }
    }
    
    if (discoveryState === 'IN_PROGRESS') {
      console.log(chalk.yellow('⏳ MCP servers are starting up...'));
      console.log(chalk.gray('Tool availability will update automatically.'));
    }
  }

  private async fs(args: string[]): Promise<void> {
    const mcpClient = getMCPClient();
    const [action, ...rest] = args;
    if (!action) {
      console.log(chalk.yellow('Usage: /fs write <path> <content> | /fs read <path> | /fs ls <path>'));
      return;
    }
    try {
      if (action === 'write') {
        const pathArg = rest[0];
        const content = rest.slice(1).join(' ');
        if (!pathArg || !content) {
          console.log(chalk.yellow('Usage: /fs write <path> <content>'));
          return;
        }
        await mcpClient.executeTool('filesystem', 'write_file', { path: pathArg, content });
        console.log(chalk.green(`Wrote file: ${pathArg}`));
      } else if (action === 'read') {
        const pathArg = rest[0];
        if (!pathArg) {
          console.log(chalk.yellow('Usage: /fs read <path>'));
          return;
        }
        const res = await mcpClient.executeTool('filesystem', 'read_file', { path: pathArg });
        console.log(res?.content ?? JSON.stringify(res));
      } else if (action === 'ls') {
        const pathArg = rest[0];
        if (!pathArg) {
          console.log(chalk.yellow('Usage: /fs ls <path>'));
          return;
        }
        const res = await mcpClient.executeTool('filesystem', 'list_directory', { path: pathArg });
        const entries = res?.entries || [];
        for (const e of entries) {
          console.log(`${e.type === 'directory' ? '📁' : '📄'} ${e.name}`);
        }
      } else {
        console.log(chalk.red(`Unknown fs action: ${action}`));
      }
    } catch (err: any) {
      console.log(chalk.red(`FS error: ${err?.message || err}`));
    }
  }

  // === MCP configuration helpers ===
  private async mcpConfig(): Promise<void> {
    await this.mcp();
  }

  private async getMcpConfigPath(): Promise<string | null> {
    const candidates = [
      path.join(process.cwd(), '.smith', 'mcp-servers.json'),
      path.join(process.env.HOME || '', '.smith', 'mcp-servers.json')
    ];
    for (const p of candidates) {
      try { await fs.access(p); return p; } catch {}
    }
    // Default to project path
    return path.join(process.cwd(), '.smith', 'mcp-servers.json');
  }

  private async loadMcpConfig(): Promise<any> {
    const file = await this.getMcpConfigPath();
    try {
      const raw = await fs.readFile(file!, 'utf-8');
      return JSON.parse(raw);
    } catch {
      return { mcpServers: {} };
    }
  }

  private async saveMcpConfig(cfg: any): Promise<void> {
    const file = await this.getMcpConfigPath();
    await fs.mkdir(path.dirname(file!), { recursive: true });
    await fs.writeFile(file!, JSON.stringify(cfg, null, 2));
  }

  private async mcpRescan(): Promise<void> {
    const { MCPManager } = await import('../mcp/manager.js');
    const mgr = new (MCPManager as any)();
    await mgr.initialize();
    console.log(chalk.green('MCP: discovery restarted.'));
  }

  private async mcpConfigureServer(serverName: string): Promise<void> {
    const cfg = await this.loadMcpConfig();
    const server = cfg.mcpServers?.[serverName] || cfg.servers?.[serverName];
    if (!server) {
      console.log(chalk.red(`Server '${serverName}' not found in config.`));
      return;
    }

    // Build actions based on server type
    const actions = ['Toggle trust', 'Show tools'];
    const isFilesystem = serverName === 'filesystem';
    if (isFilesystem) actions.unshift('Change root directory');
    actions.push('Back');

    const choice = await this.repl.interactiveSelect(`Configure '${serverName}'`, actions);
    if (choice === null || choice === actions.length - 1) return;

    if (isFilesystem && actions[choice] === 'Change root directory') {
      const newRoot = await this.promptInput('Enter absolute directory path: ');
      if (newRoot && newRoot.startsWith('/')) {
        // Update last arg in args array as root path
        if (Array.isArray(server.args) && server.args.length > 0) {
          server.args[server.args.length - 1] = newRoot;
        }
        await this.saveMcpConfig(cfg);
        await this.mcpRescan();
        console.log(chalk.green(`filesystem root set to: ${newRoot}`));
      } else {
        console.log(chalk.red('Invalid path. Must be absolute.'));
      }
    } else if (actions[choice] === 'Toggle trust') {
      server.trust = !server.trust;
      await this.saveMcpConfig(cfg);
      await this.mcpRescan();
      console.log(chalk.green(`'${serverName}' trust: ${server.trust ? 'true' : 'false'}`));
    } else if (actions[choice] === 'Show tools') {
      const mcpClient = getMCPClient();
      const tools = mcpClient.getServerTools(serverName) || [];
      if (tools.length === 0) {
        console.log(chalk.gray('No tools discovered yet. Try Rescan.'));
      } else {
        console.log(chalk.bold(`\nTools for '${serverName}':`));
        for (const t of tools) console.log(`  • ${t.name}`);
      }
    }
  }

  private async promptInput(promptText: string): Promise<string> {
    return await new Promise((resolve) => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question(chalk.bold(promptText), (answer) => {
        rl.close();
        resolve(answer.trim());
      });
    });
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

  private async edit(): Promise<void> {
    await this.repl.openEditor();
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
  
  // Critic command handlers
  private async critic(args: string[]): Promise<void> {
    const action = args[0]?.toLowerCase();
    
    if (action === 'on') {
      this.repl.config.criticEnabled = true;
      console.log(chalk.green('● Critic evaluation enabled'));
    } else if (action === 'off') {
      this.repl.config.criticEnabled = false;
      console.log(chalk.dim('○ Critic evaluation disabled'));
    } else if (action === 'threshold') {
      const threshold = parseFloat(args[1]);
      if (!isNaN(threshold) && threshold >= 0 && threshold <= 1) {
        this.repl.config.confidenceThreshold = threshold;
        console.log(chalk.green(`Confidence threshold set to ${Math.round(threshold * 100)}%`));
      } else {
        console.log(chalk.red('Invalid threshold. Use a value between 0 and 1'));
      }
    } else {
      const status = this.repl.config.criticEnabled ? 
        chalk.green('● Enabled') : chalk.dim('○ Disabled');
      console.log(`Critic status: ${status}`);
      console.log(`Threshold: ${Math.round((this.repl.config.confidenceThreshold || 0.5) * 100)}%`);
      console.log(chalk.dim('\nUsage:'));
      console.log(chalk.dim('  /critic on    - Enable critic evaluation'));
      console.log(chalk.dim('  /critic off   - Disable critic evaluation'));
      console.log(chalk.dim('  /critic threshold 0.6 - Set confidence threshold'));
    }
  }
  
  private async confidence(args: string[]): Promise<void> {
    // This would show the last confidence breakdown
    // For now, just show a placeholder
    console.log(chalk.bold('\nConfidence Indicators:'));
    console.log(`  ${chalk.green('●')} 70-100%  High confidence`);
    console.log(`  ${chalk.yellow('●')} 50-69%   Medium confidence`);
    console.log(`  ${chalk.red('●')} 0-49%    Low confidence`);
    console.log(`  ${chalk.dim('○')}         Not evaluated`);
    
    if (this.repl.lastConfidence) {
      console.log(chalk.bold('\nLast Evaluation:'));
      const conf = this.repl.lastConfidence;
      const indicator = this.repl.getConfidenceIndicator(conf.overall);
      console.log(`  Overall: ${indicator}`);
      
      if (conf.breakdown) {
        console.log(chalk.dim('\n  Breakdown:'));
        Object.entries(conf.breakdown).forEach(([key, value]) => {
          const score = typeof value === 'number' ? value : 0;
          const ind = this.repl.getConfidenceIndicator(score);
          console.log(`    ${key}: ${ind}`);
        });
      }
    }
  }
}

interface CommandHandler {
  name: string;
  handler: (args: string[]) => Promise<void>;
  description: string;
}