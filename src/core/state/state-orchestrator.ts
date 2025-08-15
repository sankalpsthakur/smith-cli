import { EventEmitter } from 'events';
import { StateMachine, StateMachineManager } from './state-machine.js';
import { SessionState, StateContext } from './state-types.js';
import { Session } from '../session/session.js';
import { MCPManager } from '../mcp/manager.js';
import { OpenAIStreamingClient } from '../llm/openai-streaming.js';
import { StreamManager } from '../streaming/stream-manager.js';

export interface StateOrchestratorConfig {
  enableDebug?: boolean;
  autoRecover?: boolean;
  maxRetries?: number;
  stateTimeout?: number;
}

export interface StateTransitionPayload {
  session?: Session;
  mcp?: MCPManager;
  stream?: StreamManager;
  error?: Error;
  data?: any;
}

export class StateOrchestrator extends EventEmitter {
  private stateMachine: StateMachine;
  private session: Session;
  private mcpManager?: MCPManager;
  private streamManager?: StreamManager;
  private config: StateOrchestratorConfig;
  private retryCount: number = 0;
  private stateTimeouts: Map<string, NodeJS.Timeout> = new Map();

  constructor(
    session: Session,
    config: StateOrchestratorConfig = {}
  ) {
    super();
    this.session = session;
    this.config = {
      enableDebug: false,
      autoRecover: true,
      maxRetries: 3,
      stateTimeout: 300000, // 5 minutes default
      ...config
    };

    // Create state machine for this session
    const manager = StateMachineManager.getInstance();
    this.stateMachine = manager.create(session.id, {
      debug: config.enableDebug,
      enableSnapshots: true
    });

    this.setupStateHandlers();
    this.registerTransitions();
  }

  private setupStateHandlers(): void {
    // Listen to state changes
    this.stateMachine.on('state:changed', async (data) => {
      await this.handleStateChange(data);
    });

    // Handle errors
    this.stateMachine.on('state:error', async (data) => {
      await this.handleStateError(data);
    });

    // Handle terminal states
    this.stateMachine.on('state:terminal', async (data) => {
      await this.handleTerminalState(data);
    });

    // Handle max errors
    this.stateMachine.on('state:max-errors', async (data) => {
      await this.handleMaxErrors(data);
    });
  }

  private registerTransitions(): void {
    // Register custom transitions with guards and actions
    
    // IDLE -> INITIALIZING
    this.stateMachine.registerTransition({
      from: SessionState.IDLE,
      to: SessionState.INITIALIZING,
      event: 'start',
      action: async (context) => {
        await this.initializeServices();
      }
    });

    // INITIALIZING -> PLANNING (with MCP check)
    this.stateMachine.registerTransition({
      from: SessionState.INITIALIZING,
      to: SessionState.PLANNING,
      event: 'initialized',
      guard: async (context) => {
        return this.mcpManager?.isReady() ?? false;
      },
      action: async (context) => {
        await this.startPlanning();
      }
    });

    // PLANNING -> PLAN_REVIEW
    this.stateMachine.registerTransition({
      from: SessionState.PLANNING,
      to: SessionState.PLAN_REVIEW,
      event: 'plan-complete',
      action: async (context) => {
        await this.reviewPlan();
      }
    });

    // PLAN_REVIEW -> CRITIC_EVALUATION (optional)
    this.stateMachine.registerTransition({
      from: SessionState.PLAN_REVIEW,
      to: SessionState.CRITIC_EVALUATION,
      event: 'critique-requested',
      guard: async (context) => {
        return context.metadata?.enableCritic === true;
      }
    });

    // EXECUTING -> TOOL_RUNNING
    this.stateMachine.registerTransition({
      from: SessionState.EXECUTING,
      to: SessionState.TOOL_RUNNING,
      event: 'tool-invoke',
      action: async (context) => {
        this.startStateTimeout('tool-execution');
      }
    });

    // TOOL_RUNNING -> EXECUTING
    this.stateMachine.registerTransition({
      from: SessionState.TOOL_RUNNING,
      to: SessionState.EXECUTING,
      event: 'tool-complete',
      action: async (context) => {
        this.clearStateTimeout('tool-execution');
      }
    });

    // Any state -> ERROR_RECOVERY
    this.stateMachine.registerTransition({
      from: SessionState.EXECUTING,
      to: SessionState.ERROR_RECOVERY,
      event: 'error',
      action: async (context) => {
        await this.attemptRecovery(context);
      }
    });

    // ERROR_RECOVERY -> Previous state (recovery successful)
    this.stateMachine.registerTransition({
      from: SessionState.ERROR_RECOVERY,
      to: SessionState.EXECUTING,
      event: 'recovered',
      guard: async (context) => {
        return this.retryCount < this.config.maxRetries!;
      }
    });

    // Context compression trigger
    this.stateMachine.registerTransition({
      from: SessionState.EXECUTING,
      to: SessionState.COMPRESSING_CONTEXT,
      event: 'context-limit',
      action: async (context) => {
        await this.compressContext();
      }
    });
  }

  private async handleStateChange(data: any): Promise<void> {
    const { from, to, event, context } = data;

    if (this.config.enableDebug) {
      console.log(`[StateOrchestrator] ${from} -> ${to} (${event})`);
    }

    // Emit state change for UI updates
    this.emit('state:update', {
      state: to,
      previousState: from,
      event,
      sessionId: context.sessionId,
      metadata: context.metadata
    });

    // Handle specific state entries
    switch (to) {
      case SessionState.STREAMING:
        await this.handleStreamingState();
        break;
      case SessionState.MCP_ACTIVATION:
        await this.handleMCPActivation();
        break;
      case SessionState.AWAITING_USER:
        this.handleAwaitingUser();
        break;
    }
  }

  private async handleStateError(data: any): Promise<void> {
    const { error, event, context } = data;
    
    console.error(`[StateOrchestrator] Error during ${event}:`, error);

    if (this.config.autoRecover && this.retryCount < this.config.maxRetries!) {
      this.retryCount++;
      await this.stateMachine.transition('error', { error });
    } else {
      await this.stateMachine.transition('fail', { error });
    }
  }

  private async handleTerminalState(data: any): Promise<void> {
    const { state, context } = data;
    
    // Clean up resources
    this.clearAllTimeouts();
    
    if (this.streamManager) {
      await this.streamManager.closeAll();
    }

    // Emit completion event
    this.emit('session:complete', {
      state,
      sessionId: context.sessionId,
      duration: this.stateMachine.getTotalDuration(),
      history: this.stateMachine.getHistory()
    });
  }

  private async handleMaxErrors(data: any): Promise<void> {
    console.error('[StateOrchestrator] Maximum error count reached');
    await this.stateMachine.transition('fail', { 
      reason: 'max-errors-exceeded' 
    });
  }

  // Service initialization
  private async initializeServices(): Promise<void> {
    try {
      // Initialize MCP Manager if configured
      if (this.session.config?.mcp?.enabled) {
        this.mcpManager = new MCPManager();
        await this.mcpManager.initialize();
      }

      // Initialize Stream Manager
      this.streamManager = new StreamManager();
      
      // Set up OpenAI streaming client
      const streamingClient = new OpenAIStreamingClient({
        apiKey: process.env.OPENAI_API_KEY!,
        model: this.session.config?.model || 'gpt-4'
      });

      this.stateMachine.setMetadata('streamingClient', streamingClient);
      this.stateMachine.setMetadata('initialized', true);

    } catch (error) {
      throw new Error(`Service initialization failed: ${error}`);
    }
  }

  // Planning phase
  private async startPlanning(): Promise<void> {
    const planningContext = {
      userRequest: this.session.getCurrentMessage(),
      availableTools: this.mcpManager?.getAvailableTools() || [],
      sessionHistory: this.session.getHistory()
    };

    this.stateMachine.setMetadata('planningContext', planningContext);
    
    // Emit planning event for UI
    this.emit('planning:start', planningContext);
  }

  private async reviewPlan(): Promise<void> {
    const plan = this.stateMachine.getMetadata('currentPlan');
    
    if (!plan) {
      throw new Error('No plan available for review');
    }

    this.emit('plan:review', { plan });
  }

  // Streaming state handling
  private async handleStreamingState(): Promise<void> {
    const streamingClient = this.stateMachine.getMetadata('streamingClient');
    
    if (!streamingClient) {
      throw new Error('Streaming client not initialized');
    }

    const stream = await this.streamManager!.createStream({
      messages: this.session.getMessages(),
      model: this.session.config?.model || 'gpt-4',
      stream: true,
      stream_options: { include_usage: true }
    }, {
      sessionId: this.session.id,
      bufferSize: 1000,
      backpressureThreshold: 0.8
    });

    // Handle stream events
    stream.on('token', (token: string) => {
      this.emit('stream:token', { token, sessionId: this.session.id });
    });

    stream.on('complete', async (content: string) => {
      await this.stateMachine.transition('stream-complete', { content });
    });

    stream.on('error', async (error: Error) => {
      await this.stateMachine.transition('error', { error });
    });
  }

  // MCP activation handling
  private async handleMCPActivation(): Promise<void> {
    const toolCall = this.stateMachine.getMetadata('pendingToolCall');
    
    if (!toolCall || !this.mcpManager) {
      throw new Error('No tool call pending or MCP not initialized');
    }

    try {
      const result = await this.mcpManager.executeTool(
        toolCall.name,
        toolCall.parameters
      );

      await this.stateMachine.transition('tool-complete', { result });
    } catch (error) {
      await this.stateMachine.transition('tool-error', { error });
    }
  }

  // User interaction
  private handleAwaitingUser(): void {
    this.emit('user:input-required', {
      sessionId: this.session.id,
      prompt: this.stateMachine.getMetadata('userPrompt')
    });
  }

  // Recovery mechanisms
  private async attemptRecovery(context: StateContext): Promise<void> {
    const error = context.metadata?.error;
    
    if (!error) return;

    // Determine recovery strategy based on error type
    if (error.message?.includes('rate limit')) {
      // Rate limit recovery: exponential backoff
      const delay = Math.min(1000 * Math.pow(2, this.retryCount), 60000);
      await this.delay(delay);
    } else if (error.message?.includes('context length')) {
      // Context length recovery: trigger compression
      await this.stateMachine.transition('context-limit');
      return;
    } else if (error.message?.includes('timeout')) {
      // Timeout recovery: reset and retry
      this.clearAllTimeouts();
    }

    // Attempt to return to previous state
    if (context.previousState && context.previousState !== SessionState.ERROR_RECOVERY) {
      await this.stateMachine.transition('recovered');
    }
  }

  // Context compression
  private async compressContext(): Promise<void> {
    const messages = this.session.getMessages();
    const compressor = this.stateMachine.getMetadata('contextCompressor');
    
    if (!compressor) {
      console.warn('No context compressor available');
      await this.stateMachine.transition('compression-skipped');
      return;
    }

    try {
      const compressed = await compressor.compress(messages);
      this.session.setMessages(compressed);
      await this.stateMachine.transition('compression-complete');
    } catch (error) {
      await this.stateMachine.transition('compression-failed', { error });
    }
  }

  // Timeout management
  private startStateTimeout(key: string): void {
    this.clearStateTimeout(key);
    
    const timeout = setTimeout(async () => {
      await this.stateMachine.transition('timeout', {
        timeoutKey: key,
        state: this.stateMachine.getCurrentState()
      });
    }, this.config.stateTimeout!);

    this.stateTimeouts.set(key, timeout);
  }

  private clearStateTimeout(key: string): void {
    const timeout = this.stateTimeouts.get(key);
    if (timeout) {
      clearTimeout(timeout);
      this.stateTimeouts.delete(key);
    }
  }

  private clearAllTimeouts(): void {
    for (const timeout of this.stateTimeouts.values()) {
      clearTimeout(timeout);
    }
    this.stateTimeouts.clear();
  }

  // Utility methods
  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Public API
  async start(): Promise<void> {
    await this.stateMachine.transition('START');
  }

  async stop(): Promise<void> {
    const currentState = this.stateMachine.getCurrentState();
    
    if (!this.stateMachine.isTerminalState()) {
      await this.stateMachine.transition('cancel');
    }
  }

  async pause(): Promise<void> {
    const currentState = this.stateMachine.getCurrentState();
    
    if (currentState === SessionState.EXECUTING || 
        currentState === SessionState.STREAMING) {
      await this.stateMachine.transition('pause');
    }
  }

  async resume(): Promise<void> {
    const currentState = this.stateMachine.getCurrentState();
    
    if (currentState === SessionState.AWAITING_USER) {
      await this.stateMachine.transition('resume');
    }
  }

  getState(): SessionState {
    return this.stateMachine.getCurrentState();
  }

  getStateHistory(): any[] {
    return this.stateMachine.getHistory();
  }

  getStateDuration(): number {
    return this.stateMachine.getStateDuration();
  }

  isActive(): boolean {
    return !this.stateMachine.isTerminalState();
  }

  // Cleanup
  destroy(): void {
    this.clearAllTimeouts();
    this.removeAllListeners();
    
    const manager = StateMachineManager.getInstance();
    manager.destroy(this.session.id);
  }
}