import * as readline from 'readline';
import { EventEmitter } from 'events';
import chalk from 'chalk';
import { Session, SessionManager } from '../session/enhanced-session.js';
import { EnhancedProviderRouter } from '../providers/enhanced-router.js';
import { TokenTracker } from '../tokens/tracker.js';
import { Commands } from './commands.js';
import { getMCPClient } from '../mcp/mcp-client.js';
import { MCPManager } from '../mcp/manager.js';
import { getToolRegistry } from '../agents/tool-registry.js';
import { runCritic } from '../critic/critic.js';
import { aggregateConfidence } from '../confidence/score.js';
import { ProviderRouter } from '../providers/router.js';
import { loadSmithConfig } from '../config/config.js';
import { ConfigResolver } from '../config/resolver.js';
import { getGlobalErrorHandler } from '../errors/global-handler.js';
import { ModeManager } from '../modes/manager.js';
import { SmithMode } from '../modes/types.js';
import { showConfirmation, ConfirmationRequest } from '../confirmation/dialog.js';
import { getRenderCache } from './render-cache.js';

export interface REPLConfig {
  prompt?: string;
  model?: string;
  provider?: string;
  showTokens?: boolean;
  showCosts?: boolean;
  showAgents?: boolean;
  multiline?: boolean;
  mode?: 'normal' | 'plan' | 'edit' | 'yolo';
  criticEnabled?: boolean;
  confidenceThreshold?: number;
  debug?: boolean;
  verbose?: boolean;
  dangerouslySkipPermissions?: boolean;
}

export class InteractiveREPL extends EventEmitter {
  private rl: readline.Interface;
  private session: Session;
  private router: EnhancedProviderRouter;
  private tokenTracker: TokenTracker;
  private commands: Commands;
  private config: REPLConfig;
  private modeManager: ModeManager;
  private multilineBuffer: string[] = [];
  private isMultiline: boolean = false;
  private running: boolean = false;
  private exiting: boolean = false;
  private inEditor: boolean = false;
  private editorWidth: number | undefined;
  private inputHistory: string[] = [];
  private historyIndexInEditor: number | null = null;
  private editorResolve?: (result: { action: 'input' | 'exit', text?: string }) => void;
  private conversationHistory: Array<{role: 'user' | 'assistant', content: string}> = [];
  private maxHistoryDisplay: number = 20; // Limit displayed messages to prevent overflow

  constructor(config: REPLConfig = {}) {
    super();
    
    // Load environment variables in the background - don't await in constructor
    this.loadEnvironmentVariables();
    
    // Default to gemini-2.0-flash with proper fallback chain
    const envDefaultModel = config.model || this.getDefaultModel();
    const envDefaultProvider = config.provider || this.getDefaultProvider();

    // Start with defaults
    this.config = {
      prompt: 'smith',
      model: this.getDefaultModel(),  // Always use our default first
      provider: this.getDefaultProvider(),  // Always use our default first
      showTokens: true,
      showCosts: true,
      showAgents: true,
      multiline: true,
      mode: 'normal',
      criticEnabled: false,
      confidenceThreshold: 0.5,
      debug: false,
      verbose: false,
      dangerouslySkipPermissions: false,
      ...config  // Then let config override if explicitly provided
    };
    
    // Ensure model and provider are set correctly
    if (!config.model) {
      this.config.model = this.getDefaultModel();
    }
    if (!config.provider) {
      this.config.provider = this.getDefaultProvider();
    }

    // Reconcile model/provider coherence at startup
    this.reconcileModelProvider();

    // Initialize components
    this.router = new EnhancedProviderRouter();
    this.tokenTracker = new TokenTracker();
    this.commands = new Commands(this);
    
    // Initialize mode manager with current mode
    const initialMode = this.config.mode === 'yolo' ? SmithMode.YOLO : 
                       this.config.mode === 'plan' ? SmithMode.PLAN : 
                       SmithMode.NORMAL;
    this.modeManager = new ModeManager(initialMode);
    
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
    // Handle line input (single-line mode only). Default input handled by editor.
    this.rl.on('line', async (line) => {
      if (this.inEditor) return; // editor handles input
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

  // Simple inline multiline editor with Shift+Enter for newline and Enter to submit
  async openEditor(): Promise<{ action: 'input' | 'exit', text?: string }> {
    if (this.inEditor) return { action: 'exit' };
    
    // Return a promise that resolves with the action taken
    return new Promise<{ action: 'input' | 'exit', text?: string }>((resolve) => {
      this.inEditor = true;
      
      // Declare stdin in outer scope so it's accessible throughout the method
      const stdin: any = process.stdin;
      let wasRaw: boolean | undefined;
    
      // Add timeout protection
      const editorTimeout = setTimeout(() => {
        console.error(chalk.red('Editor initialization timeout. Exiting...'));
        process.exit(1);
      }, 5000);
      
      try {
        // Pause readline echo and hide cursor
        try { this.rl.pause(); } catch {}
        // Switch to raw mode capturing - only if TTY
        
        // Check if we're in a TTY environment
        if (!stdin.isTTY) {
          console.log(chalk.yellow('Non-interactive mode detected. Use smith --help for options.'));
          this.inEditor = false;
          clearTimeout(editorTimeout);
          process.exit(0);
          return;
        }
        
        readline.emitKeypressEvents(stdin);
        wasRaw = stdin.isRaw;
        if (stdin.isTTY && stdin.setRawMode) {
          stdin.setRawMode(true);
        }
        process.stdout.write('\x1b[?25l'); // hide cursor
        try { stdin.resume(); } catch {}
      } catch (error) {
        clearTimeout(editorTimeout);
        console.error(chalk.red('Failed to initialize editor:'), error);
        process.exit(1);
      }

      let buffer: string[] = [];
      let linesRendered = 0;
      // initialize history pointer at end (new input)
      this.historyIndexInEditor = this.inputHistory.length;

      const render = () => {
        if (linesRendered > 0) {
          readline.moveCursor(process.stdout, 0, -linesRendered);
          readline.clearScreenDown(process.stdout);
        }
        readline.cursorTo(process.stdout, 0);
        let count = 0;
        
        // Display conversation history with CACHING
        const termHeight = process.stdout.rows || 40;
        const termWidth = process.stdout.columns || 100;
        const width = this.editorWidth ?? Math.max(40, Math.min(100, termWidth - 4));
        this.editorWidth = width;
        
        // Use cache for layout calculations
        const cache = getRenderCache();
        const layout = cache.getLayout(termWidth, termHeight);
        const maxHistoryLines = layout.visibleLines;
        
        // Get recent messages to display
        const recentMessages = this.conversationHistory.slice(-this.maxHistoryDisplay);
        const historyLines: string[] = [];
        
        // Use cache for rendering messages
        for (let i = 0; i < recentMessages.length; i++) {
          const msg = recentMessages[i];
          const messageId = `msg-${i}`;
          const rendered = cache.getRenderedMessage(
            messageId,
            msg.role,
            msg.content,
            width
          );
          historyLines.push(rendered);
        }
        
        // Show only recent history that fits
        const displayLines = historyLines.slice(-maxHistoryLines);
        
        if (displayLines.length > 0) {
          process.stdout.write(chalk.dim('─── Conversation History ───') + '\n');
          count += 1;
          for (const line of displayLines) {
            process.stdout.write(line + '\n');
            count += 1;
          }
          process.stdout.write(chalk.dim('─'.repeat(28)) + '\n');
          count += 1;
          process.stdout.write('\n');
          count += 1;
        }
        
        // Display mode and compose instructions
        const displayInfo = this.modeManager.getDisplayInfo();
        const modeLabel = `Mode: ${displayInfo.name.toUpperCase()}`;
        const colorFn = displayInfo.color === 'red' ? chalk.red : 
                       displayInfo.color === 'yellow' ? chalk.yellow : 
                       chalk.cyan;
        process.stdout.write(colorFn(`${modeLabel}`) + chalk.dim(` (${displayInfo.hint})`) + "\n"); count += 1;
        process.stdout.write(chalk.bold('Compose (Enter=send, Esc=cancel)') + "\n");
        count += 1;
        
        // Display input box
        const boxLines = buffer.length > 0 ? buffer : [''];
        const hr = '┌' + '─'.repeat(width) + '┐\n';
        const mr = '└' + '─'.repeat(width) + '┘\n';
        process.stdout.write(hr); count += 1;
        for (const l of boxLines) {
          const pad = ' '.repeat(width - l.length);
          process.stdout.write('│' + l + pad + '│\n');
          count += 1;
        }
        process.stdout.write(mr); count += 1;
        linesRendered = count;
      };

      const onKeypress = async (_str: string, key: any) => {
        if (!key) return;
        
        // Handle mode toggle with Ctrl+Tab (not plain Tab, which is needed for completion)
        if (key.name === 'tab' && key.ctrl) {
          const backwards = !!key.shift;
          this.cycleMode(backwards);
          render();
          return;
        }
        
        // Handle Tab for command completion when input starts with "/"
        if (key.name === 'tab' && !key.ctrl && !key.shift) {
          const currentLine = buffer.join('\n');
          if (currentLine.startsWith('/')) {
            // Let the completer handle this
            const [completions, _partial] = this.completer(currentLine);
            if (completions.length > 0) {
              // Auto-complete with first match
              buffer[buffer.length - 1] = completions[0];
              render();
              return;
            }
          }
          // For non-command input, tab does nothing (prevents literal tab insertion)
          return;
        }
        // Handle history navigation with Up/Down arrows
        if (key.name === 'up' || key.name === 'down') {
          if (this.inputHistory.length === 0) {
            return; // nothing to navigate
          }
          if (this.historyIndexInEditor == null) {
            this.historyIndexInEditor = this.inputHistory.length;
          }
          if (key.name === 'up') {
            this.historyIndexInEditor = Math.max(0, (this.historyIndexInEditor as number) - 1);
          } else {
            this.historyIndexInEditor = Math.min(this.inputHistory.length, (this.historyIndexInEditor as number) + 1);
          }
          const idx = this.historyIndexInEditor as number;
          if (idx >= 0 && idx < this.inputHistory.length) {
            const entry = this.inputHistory[idx] ?? '';
            buffer = entry.split('\n');
          } else {
            buffer = ['']; // beyond last = new empty input
          }
          render();
          return;
        }
        // New line on Shift+Enter, Ctrl+Enter, or Ctrl+J/LineFeed
        if ((key.name === 'return' || key.name === 'enter') && (key.shift || key.ctrl || key.meta)) {
          buffer.push('');
          render();
          return;
        }
        if (key.ctrl && (key.name === 'j' || key.sequence === '\x0a')) {
          buffer.push('');
          render();
          return;
        }
        // Submit on Enter without shift
        if ((key.name === 'return' || key.name === 'enter') && !key.shift) {
          cleanup();
          const text = buffer.join('\n').trim();
          // store to history (dedupe consecutive duplicates)
          if (text.length > 0) {
            const last = this.inputHistory.length > 0 ? this.inputHistory[this.inputHistory.length - 1] : undefined;
            if (last == null || last !== text) this.inputHistory.push(text);
          }
          if (text === '/') {
            // Show command menu
            this.commands.showMenu();
            // Return to main loop
            resolve({ action: 'input', text: '/' });
            return;
          } else if (text.startsWith('/')) {
            resolve({ action: 'input', text });
          } else if (text) {
            resolve({ action: 'input', text });
          } else {
            resolve({ action: 'input', text: '' });
          }
          return;
        }
        // Cancel
        if (key.name === 'escape' || (key.name === 'c' && key.ctrl)) {
          cleanup();
          resolve({ action: 'input', text: '' });
          return;
        }
        // Backspace
        if (key.name === 'backspace') {
          if (buffer.length === 0) buffer.push('');
          const lastLine: string = buffer.length > 0 ? (buffer[buffer.length - 1] ?? '') : '';
          if ((lastLine ?? '').length > 0) buffer[buffer.length - 1] = lastLine.slice(0, -1);
          else if (buffer.length > 1) buffer.pop();
          render();
          return;
        }
        // Regular character
        if (key.sequence && key.sequence.length === 1 && !key.ctrl && !key.meta) {
          // do not insert literal tab characters
          if (key.sequence === '\t') { return; }
          // reset history pointer when typing new content
          this.historyIndexInEditor = this.inputHistory.length;
          if (buffer.length === 0) buffer.push('');
          buffer[buffer.length - 1] += key.sequence;
          render();
          return;
        }
      };

      const cleanup = () => {
        stdin.off('keypress', onKeypress);
        if (stdin.setRawMode) stdin.setRawMode(!!wasRaw);
        if (linesRendered > 0) {
          readline.moveCursor(process.stdout, 0, -linesRendered);
          readline.clearScreenDown(process.stdout);
          linesRendered = 0;
        }
        this.inEditor = false;
        process.stdout.write('\x1b[?25h'); // show cursor
        try { this.rl.resume(); } catch {}
      };

      // Initialize buffer and start rendering
      render();
      
      // Attach event listener after all functions are defined
      stdin.on('keypress', onKeypress);
    
      // Clear timeout once initialization is successful
      clearTimeout(editorTimeout);
    });
  }

  private async loadEnvironmentVariables(): Promise<void> {
    // Use the new configuration resolver for consistent environment loading
    try {
      const configResolver = new ConfigResolver({ verbose: false });
      await configResolver.resolveConfig();
    } catch (error) {
      // Fallback to minimal environment check - continue silently
    }
  }

  private getDefaultModel(): string {
    // Priority order: Gemini -> OpenAI -> Anthropic -> Grok
    // Always prefer gemini-2.0-flash if available
    if (process.env.GOOGLE_API_KEY || (process.env as any).google_api_key || (process.env as any).GEMINI_API_KEY) {
      return 'gemini-2.0-flash';
    } else if (process.env.OPENAI_API_KEY) {
      return 'gpt-4o';
    } else if (process.env.ANTHROPIC_API_KEY) {
      return 'claude-3-5-sonnet-20241022';
    } else if (process.env.XAI_API_KEY || process.env.GROK_API_KEY) {
      return 'grok-2';
    }
    // Fallback to gemini-2.0-flash even if no key (user might set it later)
    return 'gemini-2.0-flash';
  }

  private getDefaultProvider(): string {
    // Match provider to available API keys
    if (process.env.GOOGLE_API_KEY || (process.env as any).google_api_key || (process.env as any).GEMINI_API_KEY) {
      return 'gemini';
    } else if (process.env.OPENAI_API_KEY) {
      return 'openai';
    } else if (process.env.ANTHROPIC_API_KEY) {
      return 'anthropic';
    } else if (process.env.XAI_API_KEY || process.env.GROK_API_KEY) {
      return 'grok';
    }
    // Default to gemini
    return 'gemini';
  }

  private cycleMode(backwards: boolean = false): void {
    const newMode = this.modeManager.toggleMode();
    
    // Update config to keep it in sync
    this.config.mode = newMode === SmithMode.YOLO ? 'yolo' : 
                      newMode === SmithMode.PLAN ? 'plan' : 
                      'normal';
    
    // Display mode change
    const displayInfo = this.modeManager.getDisplayInfo();
    console.log(`\n${chalk.cyan('Mode changed to:')} ${chalk.bold(displayInfo.name)} ${chalk.dim('(ctrl+tab to toggle)')}`);
  }

  private async handleCommand(line: string): Promise<void> {
    const [command, ...args] = (line ?? '').slice(1).split(' ').map(s => s ?? '');
    
    try {
      await this.commands.execute(String(command), args.map(a => String(a)));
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
    const idx = Math.floor(Math.random() * messages.length);
    return messages[idx] ?? 'Thinking...';
  }

  private async requestConfirmation(input: string): Promise<boolean> {
    // Skip confirmation if dangerous mode is enabled
    if (this.config.dangerouslySkipPermissions) {
      console.log(chalk.yellow('\n⚠️  Plan mode confirmation skipped (dangerous mode enabled)'));
      return true;
    }

    const request: ConfirmationRequest = {
      message: 'Plan mode is active. This will analyze your request and may suggest actions.',
      details: `Request: ${input.length > 60 ? input.substring(0, 57) + '...' : input}`,
      onConfirm: async () => {} // Will be handled by the dialog
    };

    try {
      const result = await showConfirmation(request);
      return result.outcome !== 'cancel';
    } catch (error) {
      console.log(chalk.red('\nConfirmation failed. Proceeding...'));
      return true;
    }
  }

  private async processInput(input: string): Promise<void> {
    this.running = true;
    const startTime = Date.now();
    
    try {
      // Check for plan mode confirmation
      if (this.modeManager.requiresConfirmation()) {
        const confirmed = await this.requestConfirmation(input);
        if (!confirmed) {
          this.running = false;
          this.rl.setPrompt(this.getPrompt());
          this.rl.prompt();
          return;
        }
      }
      
      // Detect if tools might be needed
      const mightUseTools: boolean = !!this.router.mightUseTools(String(input));
      
      // Show appropriate thinking message based on mode
      const currentMode = this.modeManager.getCurrentMode();
      if (this.config.criticEnabled) {
        process.stdout.write(chalk.dim('\n○ Analyzing...'));
      } else if (mightUseTools) {
        process.stdout.write(chalk.yellow('\n⚙️  Processing (tools available)...'));
      } else if (currentMode === SmithMode.PLAN) {
        process.stdout.write(chalk.yellow('\n📋 Planning approach...'));
      } else if (currentMode === SmithMode.YOLO) {
        process.stdout.write(chalk.red('\n🚀 Executing rapidly...'));
      } else {
        const message = this.getCreativeMessage();
        process.stdout.write(chalk.dim(`\n${message}...`));
      }
      
      // Add mode-aware system prompt if needed
      const sessionMessages = this.session.getMessages();
      const modeSystemPrompt = this.modeManager.getSystemPrompt();
      
      // Check if we need to inject the mode system prompt
      const hasSystemPrompt = sessionMessages.length > 0 && sessionMessages[0].role === 'system';
      const messages = [...sessionMessages];
      
      if (!hasSystemPrompt) {
        // Add mode-aware system prompt at the beginning
        messages.unshift({
          role: 'system',
          content: modeSystemPrompt
        });
      } else {
        // Update existing system prompt to include mode awareness
        messages[0] = {
          role: 'system',
          content: modeSystemPrompt
        };
      }
      
      // Add user message to session
      this.session.addMessage({
        role: 'user',
        content: input
      });
      
      // Add user message to conversation history for display
      this.conversationHistory.push({
        role: 'user',
        content: input
      });
      
      // Add user message to messages for this request
      messages.push({
        role: 'user',
        content: input
      });

      // Route through orchestrator (with smart streaming decision)
      const response = await this.router.route({
        messages: messages,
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
        
        if (response && typeof (response as any)[Symbol.asyncIterator] === 'function') {
          // Streaming response
          process.stdout.write('\n');
          for await (const chunk of response) {
            if (chunk && (chunk as any).choices?.[0]?.delta?.content) {
              const content = chunk.choices[0].delta.content;
              process.stdout.write(content);
              fullResponse += content;
            }
            const usage = (chunk as any)?.usage;
            if (usage) {
              tokens = usage.total_tokens || usage.totalTokens || 0;
            } else if ((chunk as any)?.usageMetadata) {
              tokens = (chunk as any).usageMetadata.totalTokenCount || 0;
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
      
      // Add assistant response to conversation history for display
      this.conversationHistory.push({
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

      // Run critic if enabled
      let confidence: number | undefined;
      
      if (this.config.criticEnabled && fullResponse) {
        try {
          // Create a legacy router wrapper for critic compatibility
          const cfg = await loadSmithConfig();
          const legacyRouter = new ProviderRouter(cfg);
          
          const critic = await runCritic({
            router: legacyRouter,
            model: this.config.model!,
            target: { 
              kind: 'task', 
              content: JSON.stringify({
                input: input,
                response: fullResponse
              })
            }
          });
          
          confidence = aggregateConfidence({ critic }).overall;
          
          // Show confidence breakdown if verbose
          if (this.config.verbose && critic.breakdown) {
            console.log(chalk.dim('\nQuality Assessment:'));
            critic.breakdown.forEach(item => {
              const indicator = this.getConfidenceIndicator(item.score);
              console.log(`  ${item.name}: ${indicator}`);
            });
          }
          
          // Warn on low confidence
          if (confidence < this.config.confidenceThreshold!) {
            console.log(chalk.red(`\n⚠️  Low confidence response (${Math.round(confidence * 100)}%) - consider verifying`));
          }
        } catch (error) {
          // Critic failed, continue without confidence
          if (this.config.debug) {
            console.error('Critic error:', error);
          }
        }
      }
      
      // Show metrics with tool info and confidence
      this.showMetrics(startTime, toolsExecuted, confidence);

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

  private reconcileModelProvider(): void {
    const model = this.config.model || 'gemini-2.0-flash';
    const provider = this.config.provider || 'gemini';
    
    // Align provider based on model prefix
    if (model.startsWith('gemini') && provider !== 'gemini') {
      this.config.provider = 'gemini';
    } else if ((model.startsWith('gpt') || model.startsWith('o1')) && provider !== 'openai') {
      this.config.provider = 'openai';
    } else if (model.startsWith('claude') && provider !== 'anthropic') {
      this.config.provider = 'anthropic';
    } else if (model.startsWith('grok') && provider !== 'grok') {
      this.config.provider = 'grok';
    }

    // Align model based on provider if model clearly mismatched
    if (this.config.provider === 'gemini' && !model.startsWith('gemini')) {
      this.config.model = 'gemini-2.0-flash';  // Always default to gemini-2.0-flash
    } else if (this.config.provider === 'openai' && !model.startsWith('gpt') && !model.startsWith('o1')) {
      this.config.model = 'gpt-4o';
    } else if (this.config.provider === 'anthropic' && !model.startsWith('claude')) {
      this.config.model = 'claude-3-5-sonnet-20241022';
    } else if (this.config.provider === 'grok' && !model.startsWith('grok')) {
      this.config.model = 'grok-2';
    }
  }

  private getConfidenceIndicator(confidence: number): string {
    const percent = Math.round(confidence * 100);
    
    if (confidence >= 0.7) {
      return chalk.green(`● ${percent}%`);
    } else if (confidence >= 0.5) {
      return chalk.yellow(`● ${percent}%`);
    } else {
      return chalk.red(`● ${percent}%`);
    }
  }

  private showMetrics(startTime: number, toolsExecuted?: string[], confidence?: number): void {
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
    parts.push(`Model: ${this.config.model ?? ''}`);
    
    // Mode display (fixing original issue)
    if (this.config.mode && this.config.mode !== 'normal') {
      parts.push(`Mode: ${(this.config.mode || 'normal').toUpperCase()}`);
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
    
    // Confidence indicator
    if (confidence !== undefined) {
      parts.push(`Confidence: ${this.getConfidenceIndicator(confidence)}`);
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
    const promptLabel = this.config.prompt ?? 'smith';
    const prefix = modeIndicator ? `${promptLabel} ${chalk.yellow(modeIndicator)}> ` : `${promptLabel}> `;
    return chalk.cyan(prefix);
  }

  private completer(line: string): [string[], string] {
    // Debug logging for autocomplete
    if (this.config.debug) {
      console.error(`[COMPLETER] Input: "${line}"`);
    }
    
    // Command completion - show all commands when "/" is typed
    if (line === '/') {
      // Show ALL commands when just "/" is typed
      const commands = this.commands.getAvailableCommands();
      const completions = commands.map(cmd => '/' + cmd);
      
      if (this.config.debug) {
        console.error(`[COMPLETER] Available commands: ${commands.join(', ')}`);
        console.error(`[COMPLETER] Completions: ${completions.join(', ')}`);
      }
      
      // Render menu inline for discoverability
      this.commands.showMenu();
      // Return completions so hitting Tab cycles through
      return [completions, line];
    } else if (line.startsWith('/')) {
      // Filter commands based on partial input
      const partial = line.slice(1);
      const commands = this.commands.getAvailableCommands();
      const hits = commands.filter(cmd => cmd.startsWith(partial));
      
      if (this.config.debug) {
        console.error(`[COMPLETER] Partial: "${partial}", Hits: ${hits.join(', ')}`);
      }
      
      return [hits.map(h => '/' + h), line];
    }
    
    return [[], line];
  }

  // Public API
  async interactiveSelect(title: string, items: string[], currentIndex: number = 0): Promise<number | null> {
    // Track how many lines we render to update in-place
    let linesRendered = 0;
    const render = (index: number) => {
      // Move cursor up by previously rendered lines and clear
      if (linesRendered > 0) {
        readline.moveCursor(process.stdout, 0, -linesRendered);
        readline.clearScreenDown(process.stdout);
      }
      let count = 0;
      process.stdout.write(chalk.bold(`${title}`) + "\n");
      count += 1;
      for (let i = 0; i < items.length; i++) {
        const prefix = i === index ? chalk.cyan('>') : ' ';
        const itemText = i === index ? chalk.cyan(items[i]) : items[i];
        process.stdout.write(` ${prefix} ${itemText}\n`);
        count += 1;
      }
      process.stdout.write(chalk.dim('Use ↑/↓, Enter to select, Esc to cancel') + "\n");
      count += 1;
      linesRendered = count;
    };

    // Setup keypress handling
    const stdin: any = process.stdin;
    readline.emitKeypressEvents(stdin);
    const wasRaw = stdin.isRaw;
    if (stdin.setRawMode) stdin.setRawMode(true);

    return await new Promise<number | null>((resolve) => {
      let selected = Math.max(0, Math.min(items.length - 1, currentIndex));
      const onKeypress = (_str: string, key: any) => {
        if (!key) return;
        if (key.name === 'up') {
          selected = (selected - 1 + items.length) % items.length;
          render(selected);
        } else if (key.name === 'down') {
          selected = (selected + 1) % items.length;
          render(selected);
        } else if (key.name === 'return' || key.name === 'enter') {
          cleanup();
          resolve(selected);
        } else if (key.name === 'escape' || (key.name === 'c' && key.ctrl)) {
          cleanup();
          resolve(null);
        }
      };
      const cleanup = () => {
        stdin.off('keypress', onKeypress);
        if (stdin.setRawMode) stdin.setRawMode(!!wasRaw);
        // Clear selection UI and restore prompt line
        if (linesRendered > 0) {
          readline.moveCursor(process.stdout, 0, -linesRendered);
          readline.clearScreenDown(process.stdout);
          linesRendered = 0;
        }
      };
      stdin.on('keypress', onKeypress);
      render(selected);
    });
  }

  async start(): Promise<void> {
    // Ensure environment is fully loaded before starting
    await this.loadEnvironmentVariables();
    
    // Initialize providers immediately after loading environment
    await this.initializeProviders();
    
    // Register cleanup handler with global error handler
    const errorHandler = getGlobalErrorHandler();
    if (errorHandler) {
      errorHandler.registerCleanupHandler(async () => {
        // Restore terminal state
        if (process.stdin.isTTY && process.stdin.setRawMode) {
          try {
            process.stdin.setRawMode(false);
          } catch {
            // Ignore errors
          }
        }
        process.stdout.write('\x1b[?25h'); // Show cursor
        
        // Cleanup session
        if (this.session) {
          await this.session.end();
        }
      });
    }
    
    // Show professional welcome banner with correct provider status
    await this.displayWelcomeBanner();
    
    // Start session  
    await this.session.start();
    
    // Start editor loop - only if interactive TTY
    if (process.stdin.isTTY) {
      // Main event loop
      while (!this.exiting) {
        const result = await this.openEditor();
        
        if (result.action === 'exit') {
          break;
        }
        
        if (result.text !== undefined && result.text !== '') {
          if (result.text.startsWith('/')) {
            if (result.text === '/') {
              // Command menu was shown, continue
              continue;
            }
            await this.handleCommand(result.text);
          } else {
            await this.processInput(result.text);
          }
        }
      }
    } else {
      console.log(chalk.yellow('Non-interactive mode detected. Provide input via pipe or redirect.'));
      // For now, just exit in non-interactive mode
      process.exit(0);
    }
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
    const model = this.config.model ?? 'gemini-2.0-flash';
    
    // Provider status (after smoke test)
    let providerStatus = providers;
    try {
      const health = await this.router.pingProviders(2000);
      const parts: string[] = [];
      if ('gemini' in health) parts.push(`Gemini ${health['gemini'] ? chalk.green('✓') : chalk.red('✗')}`);
      if ('openai' in health) parts.push(`OpenAI ${health['openai'] ? chalk.green('✓') : chalk.red('✗')}`);
      if ('anthropic' in health) parts.push(`Claude ${health['anthropic'] ? chalk.green('✓') : chalk.red('✗')}`);
      if ('grok' in health) parts.push(`Grok ${health['grok'] ? chalk.green('✓') : chalk.red('✗')}`);
      if (parts.length > 0) providerStatus = parts.join(' │ ');
    } catch {}
    console.log(`    ⚡ ${chalk.bold('Providers')} : ${providerStatus}`);
    
    // Agent status  
    const agentText = agents === 0 ? 'No agents configured' : 
                      agents === 1 ? '1 specialized agent ready' : 
                      `${agents} specialized agents ready`;
    console.log(`    🎯 ${chalk.bold('Agents')}    : ${chalk.green(agentText)}`);
    
    // MCP Tools
    console.log(`    🔧 ${chalk.bold('MCP Tools')} : ${chalk.green(mcpTools)}`);
    
    // Critic status
    const criticStatus = this.config.criticEnabled ? 
      chalk.green('● Enabled') : chalk.dim('○ Disabled');
    console.log(`    📊 ${chalk.bold('Critic')}    : ${criticStatus}`);
    
    // Security warning if dangerous mode enabled
    if (this.config.dangerouslySkipPermissions) {
      console.log(`    ⚠️  ${chalk.bold('Security')}  : ${chalk.red('● PERMISSIONS DISABLED - ALL SECURITY CHECKS BYPASSED')}`);
    }
    
    // Session info with mode
    const modeStr = this.config.mode !== 'normal' ? ` [${chalk.yellow((this.config.mode || 'normal').toUpperCase())} MODE]` : '';
    console.log(`    💾 ${chalk.bold('Session')}   : ${chalk.dim('New session')} (${chalk.cyan(model)})${modeStr}\n`);
    
    // Help text
    console.log(chalk.dim('    Type ') + chalk.cyan('/') + chalk.dim(' for commands │ ') + 
                chalk.cyan('Ctrl+D') + chalk.dim(' to exit │ ') + 
                chalk.cyan('```') + chalk.dim(' for multiline\n'));
  }
  
  private getProviderStatus(): string {
    const providers = [];
    
    if (process.env.GOOGLE_API_KEY || (process.env as any).google_api_key) {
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
    let providersRegistered = 0;
    
    // Debug: Log environment variables
    if (this.config.debug) {
      console.log(chalk.dim('Environment variables check:'));
      console.log(chalk.dim(`  OPENAI_API_KEY: ${process.env.OPENAI_API_KEY ? 'Set' : 'Not set'}`));
      console.log(chalk.dim(`  ANTHROPIC_API_KEY: ${process.env.ANTHROPIC_API_KEY ? 'Set' : 'Not set'}`));
      console.log(chalk.dim(`  GOOGLE_API_KEY: ${process.env.GOOGLE_API_KEY ? 'Set' : 'Not set'}`));
      console.log(chalk.dim(`  XAI_API_KEY: ${process.env.XAI_API_KEY ? 'Set' : 'Not set'}`));
    }
    
    // Connect MCP client to router for tool support
    try {
      const mcpManager = new MCPManager();
      await mcpManager.initialize();
      const mcpClient = getMCPClient();
      
      // Wait for discovery to complete (up to 3s) with progress indicator
      const maxWaitTime = 3000; // 3 seconds - reduced from 15s for faster startup
      const startWait = Date.now();
      let lastDot = Date.now();
      
      process.stdout.write(chalk.cyan('Discovering MCP tools'));
      
      while (mcpClient.getDiscoveryState() === 'IN_PROGRESS' && Date.now() - startWait < maxWaitTime) {
        // Add a dot every second for progress indication
        if (Date.now() - lastDot > 1000) {
          process.stdout.write('.');
          lastDot = Date.now();
        }
        await new Promise(r => setTimeout(r, 50));
      }
      
      // Clear the line and show result
      process.stdout.write('\r' + ' '.repeat(50) + '\r');
      
      if (mcpClient.getDiscoveryState() === 'COMPLETED') {
        const toolCount = mcpClient.getAllTools().length;
        console.log(chalk.green(`✓ MCP tools ready (${toolCount} tools available)`));
      } else {
        console.log(chalk.yellow('⚠️  MCP discovery incomplete (some tools may be unavailable)'));
      }
      
      this.router.setMCPClient(mcpClient);
    } catch (error) {
      // MCP might not be configured, continue without tools
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.log(chalk.yellow(`⚠️  MCP tools not available: ${errorMessage}`));
      
      if (process.env.SMITH_DEBUG) {
        console.error(chalk.gray('Full error details:'), error);
      }
    }
    
    // Register Gemini FIRST (highest priority for gemini-2.0-flash)
    if (process.env.GOOGLE_API_KEY || (process.env as any).google_api_key || (process.env as any).GEMINI_API_KEY) {
      await this.router.registerProvider({
        name: 'gemini',
        type: 'gemini',
        models: ['gemini-2.0-flash', 'gemini-2.0-flash-thinking', 'gemini-2.5-pro', 'gemini-1.5-flash'],
        priority: 1, // Highest priority
        features: {
          streaming: true,
          functions: true,
          vision: true
        },
        fallbackFor: ['openai', 'anthropic', 'grok'] // Can fallback for any provider
      });
      providersRegistered++;
    }
    
    // Register OpenAI
    if (process.env.OPENAI_API_KEY) {
      await this.router.registerProvider({
        name: 'openai',
        type: 'openai',
        models: ['gpt-4o', 'gpt-4o-mini', 'gpt-3.5-turbo'],
        priority: 2,
        features: {
          streaming: true,
          functions: true,
          vision: true
        },
        fallbackFor: ['anthropic', 'grok']
      });
      providersRegistered++;
    }
    
    // Register Anthropic
    if (process.env.ANTHROPIC_API_KEY) {
      await this.router.registerProvider({
        name: 'anthropic',
        type: 'anthropic',
        models: ['claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022', 'claude-3-opus-20240229'],
        priority: 3,
        features: {
          streaming: true,
          functions: true,  // Anthropic supports tools via OpenAI compatibility
          vision: true
        },
        fallbackFor: ['grok']
      });
      providersRegistered++;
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
      providersRegistered++;
    }
    
    // Warn if no providers were registered
    if (providersRegistered === 0) {
      console.log(chalk.yellow('\n⚠️  No API keys found in environment variables.'));
      console.log(chalk.yellow('Please set one of the following:'));
      console.log(chalk.dim('  - GOOGLE_API_KEY (for Gemini - recommended)'));
      console.log(chalk.dim('  - OPENAI_API_KEY (for GPT models)'));
      console.log(chalk.dim('  - ANTHROPIC_API_KEY (for Claude)'));
      console.log(chalk.dim('  - XAI_API_KEY or GROK_API_KEY (for Grok)'));
      console.log(chalk.dim('\nYou can set them in a .env file or as environment variables.\n'));
    } else {
      // Set up fallback chain based on what's available
      this.router.strategy.fallbackEnabled = true;
    }
  }

  setModel(model: string): void {
    this.config.model = model;
    this.reconcileModelProvider();
    console.log(chalk.green(`Model set to: ${model}`));
  }

  setProvider(provider: string): void {
    this.config.provider = provider;
    this.reconcileModelProvider();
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

  private fallbackToBasicMode(): void {
    console.log(chalk.yellow('Falling back to basic input mode...'));
    this.rl.prompt();
  }

  exit(): void {
    if (this.exiting) return; // Prevent double exit
    this.exiting = true;
    
    console.log(chalk.cyan('\nGoodbye! 👋\n'));
    this.session.destroy();
    this.router.destroy();
    this.rl.close();
    
    // Call resolve to exit the editor promise
    if (this.editorResolve) {
      this.editorResolve({ action: 'exit' });
    }
    
    // Exit after a short delay to allow cleanup
    setTimeout(() => process.exit(0), 100);
  }
}

// Main entry point
export async function startInteractiveMode(config?: REPLConfig): Promise<void> {
  const repl = new InteractiveREPL(config);
  await repl.start();
}