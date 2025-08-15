import * as readline from 'readline';
import chalk from 'chalk';
import { EventEmitter } from 'events';
import { Session, SessionManager } from '../session/enhanced-session.js';
import { EnhancedProviderRouter } from '../providers/enhanced-router.js';
import { TokenTracker } from '../tokens/tracker.js';
import { Commands } from './commands.js';
import { getMCPClient } from '../mcp/mcp-client.js';
import { MCPManager } from '../mcp/manager.js';
import { getToolRegistry } from '../agents/tool-registry.js';

export interface REPLConfig {
  prompt?: string;
  model?: string;
  provider?: string;
  showTokens?: boolean;
  showCosts?: boolean;
  showAgents?: boolean;
  multiline?: boolean;
  mode?: 'normal' | 'plan' | 'edit' | 'yolo';
}

export class InteractiveREPL extends EventEmitter {
  private rl: readline.Interface;
  private session: Session;
  private router: EnhancedProviderRouter;
  private tokenTracker: TokenTracker;
  private commands: Commands;
  private config: REPLConfig;
  private multilineBuffer: string[] = [];
  private isMultiline: boolean = false;
  private running: boolean = false;
  private exiting: boolean = false;

  constructor(config: REPLConfig = {}) {
    super();
    this.config = {
      prompt: 'smith',
      model: 'gpt-5',
      provider: 'openai',
      showTokens: true,
      showCosts: true,
      showAgents: true,
      multiline: true,
      mode: 'normal',
      ...config
    };

    // Initialize components
    this.router = new EnhancedProviderRouter();
    this.tokenTracker = new TokenTracker();
    this.commands = new Commands(this);
    
    // Create session
    const sessionManager = SessionManager.getInstance();
    this.session = sessionManager.createSession({
      model: this.config.model
    });

    // Setup readline interface
    this.rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: this.getPrompt(),
      completer: this.completer.bind(this)
    });

    this.setupHandlers();
  }

  private setupHandlers(): void {
    // Handle line input
    this.rl.on('line', async (line) => {
      await this.handleInput(line);
    });

    // Handle Ctrl+C
    this.rl.on('SIGINT', () => {
      if (this.isMultiline) {
        // Cancel multiline input
        this.multilineBuffer = [];
        this.isMultiline = false;
        console.log(chalk.yellow('\nMultiline input cancelled'));
        this.rl.setPrompt(this.getPrompt());
        this.rl.prompt();
      } else if (this.running) {
        // Cancel current operation
        console.log(chalk.yellow('\nOperation cancelled'));
        this.running = false;
        this.rl.prompt();
      } else {
        // Exit
        this.exit();
      }
    });

    // Handle close
    this.rl.on('close', () => {
      this.exit();
    });
  }

  private async handleInput(line: string): Promise<void> {
    // Check for commands
    if (line === '/') {
      // Just "/" typed - the completer will show commands
      this.rl.prompt();
      return;
    } else if (line.startsWith('/')) {
      await this.handleCommand(line);
      return;
    }

    // Handle multiline input
    if (this.config.multiline) {
      if (line === '```') {
        if (this.isMultiline) {
          // End multiline input
          this.isMultiline = false;
          const input = this.multilineBuffer.join('\n');
          this.multilineBuffer = [];
          await this.processInput(input);
        } else {
          // Start multiline input
          this.isMultiline = true;
          this.rl.setPrompt('... ');
          this.rl.prompt();
          return;
        }
      } else if (this.isMultiline) {
        // Add to multiline buffer
        this.multilineBuffer.push(line);
        this.rl.prompt();
        return;
      }
    }

    // Process single line input
    if (line.trim()) {
      await this.processInput(line);
    } else {
      this.rl.prompt();
    }
  }

  private async handleCommand(line: string): Promise<void> {
    const [command, ...args] = line.slice(1).split(' ');
    
    try {
      await this.commands.execute(command, args);
    } catch (error: any) {
      console.log(chalk.red(`Error: ${error.message}`));
    }
    
    this.rl.prompt();
  }

  private getCreativeMessage(): string {
    const messages = [
      'Contemplating the cosmos',
      'Simmering thoughts',
      'Crystallizing ideas',
      'Orchestrating neurons',
      'Synthesizing brilliance',
      'Harmonizing synapses',
      'Calibrating cognition',
      'Weaving wisdom',
      'Brewing insights',
      'Architecting answers',
      'Pondering profoundly',
      'Consulting the oracle',
      'Aligning algorithms',
      'Composing responses',
      'Distilling knowledge'
    ];
    return messages[Math.floor(Math.random() * messages.length)];
  }

  private async processInput(input: string): Promise<void> {
    this.running = true;
    const startTime = Date.now();
    
    try {
      // Detect if tools might be needed
      const mightUseTools = this.router.toolManager?.needsTools?.(input) || false;
      
      // Show appropriate thinking message
      if (mightUseTools) {
        process.stdout.write(chalk.yellow('\n⚙️  Processing (tools available)...'));
      } else {
        const message = this.getCreativeMessage();
        process.stdout.write(chalk.dim(`\n${message}...`));
      }
      
      // Add message to session
      this.session.addMessage({
        role: 'user',
        content: input
      });

      // Route through orchestrator (with smart streaming decision)
      const response = await this.router.route({
        messages: this.session.getMessages(),
        model: this.config.model,
        stream: !mightUseTools // Disable streaming if tools likely needed
      });

      // Clear the status message
      process.stdout.write('\r' + ' '.repeat(50) + '\r');

      // Stream response
      let fullResponse = '';
      let tokens = 0;
      let toolsExecuted: string[] | undefined;
      
      if (response && typeof response === 'object') {
        // Check if tools were executed
        toolsExecuted = (response as any)._toolsExecuted;
        if (toolsExecuted && toolsExecuted.length > 0) {
          console.log(chalk.dim(`\n[Tools executed: ${toolsExecuted.join(', ')}]`));
        }
        
        if (Symbol.asyncIterator in response) {
          // Streaming response
          process.stdout.write('\n');
          for await (const chunk of response) {
            if (chunk.choices?.[0]?.delta?.content) {
              const content = chunk.choices[0].delta.content;
              process.stdout.write(content);
              fullResponse += content;
            }
            if (chunk.usage) {
              tokens = chunk.usage.total_tokens || chunk.usage.totalTokens || 0;
            } else if (chunk.usageMetadata) {
              tokens = chunk.usageMetadata.totalTokenCount || 0;
            }
          }
          process.stdout.write('\n');
        } else {
          // Non-streaming response
          fullResponse = response.choices?.[0]?.message?.content || response.content || '';
          console.log('\n' + fullResponse);
          tokens = response.usage?.total_tokens || 
                  response.usage?.totalTokens || 
                  response.usageMetadata?.totalTokenCount || 
                  0;
        }
      } else {
        console.log(chalk.red('\nNo response received from provider'));
      }

      // Add response to session
      this.session.addMessage({
        role: 'assistant',
        content: fullResponse
      });

      // Update token tracking
      this.tokenTracker.addUsage({
        provider: this.config.provider!,
        model: this.config.model!,
        tokens,
        cost: this.calculateCost(tokens)
      });

      // Show metrics with tool info
      this.showMetrics(startTime, toolsExecuted);

    } catch (error: any) {
      console.log(chalk.red(`\nError: ${error.message}`));
      if (this.config.debug) {
        console.error('Stack trace:', error.stack);
      }
    } finally {
      this.running = false;
      this.rl.setPrompt(this.getPrompt());
      this.rl.prompt();
    }
  }

  private showMetrics(startTime: number, toolsExecuted?: string[]): void {
    const duration = Date.now() - startTime;
    const metrics = this.tokenTracker.getMetrics();
    const memoryStats = this.session.getMetadata('memoryStats');
    
    const parts: string[] = [];
    
    // Token usage
    if (this.config.showTokens) {
      parts.push(`Tokens: ${metrics.total.toLocaleString()}`);
    }
    
    // Cost
    if (this.config.showCosts) {
      parts.push(`Cost: $${metrics.totalCost.toFixed(4)}`);
    }
    
    // Model
    parts.push(`Model: ${this.config.model}`);
    
    // Mode display (fixing original issue)
    if (this.config.mode && this.config.mode !== 'normal') {
      parts.push(`Mode: ${this.config.mode.toUpperCase()}`);
    }
    
    // Duration
    parts.push(`${(duration / 1000).toFixed(1)}s`);
    
    // Tools info
    if (toolsExecuted && toolsExecuted.length > 0) {
      parts.push(`Tools: ${toolsExecuted.length}`);
    }
    
    // Memory usage
    if (memoryStats) {
      const memoryUsage = `${memoryStats.working}/${memoryStats.capacity}`;
      parts.push(`Memory: ${memoryUsage}`);
    }
    
    console.log(chalk.dim(`\n[${parts.join(' | ')}]`));
    
    // Show per-provider breakdown if multiple providers used
    const providerCount = Object.keys(metrics.byProvider).length;
    if (providerCount > 1 && this.config.showCosts) {
      const providerParts: string[] = [];
      for (const [provider, data] of Object.entries(metrics.byProvider)) {
        providerParts.push(
          `${provider}: ${data.tokens.toLocaleString()} ($${data.cost.toFixed(4)})`
        );
      }
      console.log(chalk.dim(`[${providerParts.join(' | ')}]`));
    }
    
    // Show agent breakdown if agents were used
    if (this.config.showAgents && Object.keys(metrics.byAgent).length > 0) {
      const agentParts: string[] = [];
      for (const [agent, tokens] of Object.entries(metrics.byAgent)) {
        if (tokens > 0) {
          agentParts.push(`${agent}: ${tokens.toLocaleString()}`);
        }
      }
      if (agentParts.length > 0) {
        console.log(chalk.dim(`[Agents: ${agentParts.join(' | ')}]`));
      }
    }
  }

  private calculateCost(tokens: number): number {
    // If no tokens reported, estimate based on character count
    if (tokens === 0) {
      // Rough estimate: 1 token ≈ 4 characters for English text
      const lastMessage = this.session.getMessages().slice(-1)[0];
      if (lastMessage) {
        tokens = Math.ceil(lastMessage.content.length / 4);
      }
    }
    
    // Cost per 1000 tokens (simplified pricing)
    const rates: Record<string, number> = {
      'gpt-4': 0.03,
      'gpt-4-turbo': 0.01,
      'gpt-3.5-turbo': 0.002,
      'claude-3-opus': 0.025,
      'claude-3-sonnet': 0.015,
      'claude-3-haiku': 0.001,
      'gemini-pro': 0.001,
      'gemini-2.0-flash': 0.0001,
      'gemini-1.5-flash': 0.0001
    };
    
    const rate = rates[this.config.model!] || 0.01;
    return (tokens / 1000) * rate;
  }

  private getPrompt(): string {
    if (this.isMultiline) {
      return chalk.cyan('... ');
    }
    
    // Show mode indicator in prompt
    const modeIndicator = this.config.mode !== 'normal' ? `[${this.config.mode}]` : '';
    const prefix = modeIndicator ? `${this.config.prompt} ${chalk.yellow(modeIndicator)}> ` : `${this.config.prompt}> `;
    return chalk.cyan(prefix);
  }

  private completer(line: string): [string[], string] {
    // Command completion - show all commands when "/" is typed
    if (line === '/') {
      // Show ALL commands when just "/" is typed
      const commands = this.commands.getAvailableCommands();
      const completions = commands.map(cmd => '/' + cmd);
      
      // Show command list inline
      if (completions.length > 0) {
        console.log(chalk.dim('\nAvailable commands:'));
        const commandGroups = {
          'Basic': ['help', 'exit', 'quit', 'clear', 'reset'],
          'Models': ['model', 'provider', 'models', 'providers'],
          'Tracking': ['tokens', 'costs', 'usage'],
          'Agents': ['agents', 'agent'],
          'Tools': ['tools', 'mcp'],
          'Session': ['save', 'load', 'history', 'export'],
          'Settings': ['settings', 'set', 'config', 'debug', 'verbose']
        };
        
        for (const [group, cmds] of Object.entries(commandGroups)) {
          const groupCmds = cmds.filter(cmd => commands.includes(cmd));
          if (groupCmds.length > 0) {
            console.log(chalk.cyan(`  ${group}:`), groupCmds.map(c => chalk.yellow('/' + c)).join(' '));
          }
        }
        console.log('');
        
        // Return for readline to handle
        return [completions, line];
      }
    } else if (line.startsWith('/')) {
      // Filter commands based on partial input
      const partial = line.slice(1);
      const commands = this.commands.getAvailableCommands();
      const hits = commands.filter(cmd => cmd.startsWith(partial));
      return [hits.map(h => '/' + h), line];
    }
    
    return [[], line];
  }

  // Public API
  async start(): Promise<void> {
    // Initialize providers FIRST to have correct status in banner
    await this.initializeProviders();
    
    // Show professional welcome banner with correct provider status
    await this.displayWelcomeBanner();
    
    // Start session  
    await this.session.start();
    
    // Show initial prompt
    this.rl.prompt();
  }
  
  private async displayWelcomeBanner(): Promise<void> {
    // Clear screen for clean start
    console.clear();
    
    // ASCII Art Logo
    console.log(chalk.cyan(`
    ███████╗███╗   ███╗██╗████████╗██╗  ██╗
    ██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║
    ███████╗██╔████╔██║██║   ██║   ███████║
    ╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║
    ███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║
    ╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝
    `));
    
    // Tagline
    console.log(chalk.dim('    Production AI Orchestrator │ v0.1.0'));
    console.log(chalk.dim('    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n'));
    
    // Dynamic status indicators
    const providers = this.getProviderStatus();
    const agents = await this.getAgentCount();
    const mcpTools = this.getMCPToolCount();
    const model = this.config.model;
    
    // Provider status
    console.log(`    ⚡ ${chalk.bold('Providers')} : ${providers}`);
    
    // Agent status  
    const agentText = agents === 0 ? 'No agents configured' : 
                      agents === 1 ? '1 specialized agent ready' : 
                      `${agents} specialized agents ready`;
    console.log(`    🎯 ${chalk.bold('Agents')}    : ${chalk.green(agentText)}`);
    
    // MCP Tools
    console.log(`    🔧 ${chalk.bold('MCP Tools')} : ${chalk.green(mcpTools)}`);
    
    // Session info with mode
    const modeStr = this.config.mode !== 'normal' ? ` [${chalk.yellow(this.config.mode?.toUpperCase())} MODE]` : '';
    console.log(`    💾 ${chalk.bold('Session')}   : ${chalk.dim('New session')} (${chalk.cyan(model)})${modeStr}\n`);
    
    // Help text
    console.log(chalk.dim('    Type ') + chalk.cyan('/') + chalk.dim(' for commands │ ') + 
                chalk.cyan('Ctrl+D') + chalk.dim(' to exit │ ') + 
                chalk.cyan('```') + chalk.dim(' for multiline\n'));
  }
  
  private getProviderStatus(): string {
    const providers = [];
    
    if (process.env.GOOGLE_API_KEY) {
      providers.push(chalk.green('Gemini ✓'));
    } else {
      providers.push(chalk.red('Gemini ✗'));
    }
    
    if (process.env.OPENAI_API_KEY) {
      providers.push(chalk.green('OpenAI ✓'));
    } else {
      providers.push(chalk.red('OpenAI ✗'));
    }
    
    if (process.env.ANTHROPIC_API_KEY) {
      providers.push(chalk.green('Claude ✓'));
    } else {
      providers.push(chalk.red('Claude ✗'));
    }
    
    if (process.env.XAI_API_KEY || process.env.GROK_API_KEY) {
      providers.push(chalk.green('Grok ✓'));
    } else {
      providers.push(chalk.red('Grok ✗'));
    }
    
    return providers.join(' │ ');
  }
  
  private async getAgentCount(): Promise<number> {
    try {
      const registry = getToolRegistry();
      const agents = await registry.getAllAgents();
      return agents.length;
    } catch {
      // Registry might not be initialized yet
      return 0;
    }
  }
  
  private getMCPToolCount(): string {
    try {
      const mcpClient = getMCPClient();
      const allTools = mcpClient.getAllTools();
      const serverStatuses = mcpClient.getServerStatuses();
      const connectedServers = Array.from(serverStatuses.values()).filter(
        status => status === 'CONNECTED'
      ).length;
      
      if (allTools.length === 0) {
        return 'No MCP tools connected';
      }
      
      return `${allTools.length} tools from ${connectedServers} server${connectedServers !== 1 ? 's' : ''}`;
    } catch {
      // MCP client might not be initialized yet
      return 'MCP initializing...';
    }
  }

  private async initializeProviders(): Promise<void> {
    // Connect MCP client to router for tool support
    try {
      const mcpManager = new MCPManager();
      await mcpManager.initialize();
      const mcpClient = getMCPClient();
      this.router.setMCPClient(mcpClient);
    } catch (error) {
      // MCP might not be configured, continue without tools
      console.log(chalk.dim('MCP tools not available'));
    }
    
    // Register OpenAI
    if (process.env.OPENAI_API_KEY) {
      await this.router.registerProvider({
        name: 'openai',
        type: 'openai',
        models: ['gpt-5', 'gpt-4o', 'gpt-4o-mini'],
        priority: 1,
        features: {
          streaming: true,
          functions: true,
          vision: true
        }
      });
    }
    
    // Register Anthropic
    if (process.env.ANTHROPIC_API_KEY) {
      await this.router.registerProvider({
        name: 'anthropic',
        type: 'anthropic',
        models: ['opus-4', 'claude-3.5-sonnet', 'claude-3.5-haiku'],
        priority: 2,
        features: {
          streaming: true,
          functions: true,  // Anthropic supports tools via OpenAI compatibility
          vision: true
        }
      });
    }
    
    // Register Gemini
    if (process.env.GOOGLE_API_KEY) {
      await this.router.registerProvider({
        name: 'gemini',
        type: 'gemini',
        models: ['gemini-2.5-pro', 'gemini-2.0-flash-thinking', 'gemini-2.0-flash'],
        priority: 3,
        features: {
          streaming: true,
          functions: true,
          vision: true
        }
      });
    }
    
    // Register Grok/xAI
    if (process.env.XAI_API_KEY || process.env.GROK_API_KEY) {
      await this.router.registerProvider({
        name: 'grok',
        type: 'grok',
        apiKey: process.env.XAI_API_KEY || process.env.GROK_API_KEY,
        models: ['grok-2', 'grok-beta'],
        priority: 4,
        features: {
          streaming: true,
          functions: true,
          vision: false
        }
      });
    }
  }

  setModel(model: string): void {
    this.config.model = model;
    console.log(chalk.green(`Model set to: ${model}`));
  }

  setProvider(provider: string): void {
    this.config.provider = provider;
    console.log(chalk.green(`Provider set to: ${provider}`));
  }

  clearSession(): void {
    this.session.setMessages([]);
    this.tokenTracker.reset();
    console.log(chalk.green('Session cleared'));
  }

  showTokens(): void {
    const metrics = this.tokenTracker.getDetailedMetrics();
    console.log('\n' + chalk.bold('Token Usage:'));
    console.log(JSON.stringify(metrics, null, 2));
  }

  exit(): void {
    if (this.exiting) return; // Prevent double exit
    this.exiting = true;
    
    console.log(chalk.cyan('\nGoodbye! 👋\n'));
    this.session.destroy();
    this.router.destroy();
    this.rl.close();
    process.exit(0);
  }
}

// Main entry point
export async function startInteractiveMode(config?: REPLConfig): Promise<void> {
  const repl = new InteractiveREPL(config);
  await repl.start();
}