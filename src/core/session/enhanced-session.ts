import { EventEmitter } from 'events';
import OpenAI from 'openai';
import { StateOrchestrator } from '../state/state-orchestrator.js';
import { SessionState } from '../state/state-types.js';
import { StreamManager } from '../streaming/stream-manager.js';
import { OpenAIStreamingClient } from '../llm/openai-streaming.js';
import { MCPManager } from '../mcp/manager.js';
import { runPlanningSession } from '../planning/planner.js';
import { runCritic } from '../critic/critic.js';
import { aggregateConfidence } from '../confidence/score.js';
import { EventBus } from '../hooks/bus.js';

export interface SessionConfig {
  model?: string;
  mcp?: {
    enabled: boolean;
    configDir?: string;
  };
  streaming?: {
    enabled: boolean;
    bufferSize?: number;
  };
  critic?: {
    enabled: boolean;
    threshold?: number;
  };
  recovery?: {
    enabled: boolean;
    maxRetries?: number;
  };
  debug?: boolean;
}

export interface SessionMessage {
  role: 'system' | 'user' | 'assistant' | 'function';
  content: string;
  name?: string;
  function_call?: any;
}

export class Session extends EventEmitter {
  public readonly id: string;
  public readonly config: SessionConfig;
  private orchestrator: StateOrchestrator;
  private messages: SessionMessage[] = [];
  private streamManager?: StreamManager;
  private mcpManager?: MCPManager;
  private eventBus: EventBus;
  private metadata: Map<string, any> = new Map();
  private startTime: number;

  constructor(config: SessionConfig = {}) {
    super();
    this.id = this.generateSessionId();
    this.config = {
      model: 'gemini-2.0-flash',  // Default to gemini-2.0-flash
      mcp: { enabled: true },
      streaming: { enabled: true, bufferSize: 1000 },
      critic: { enabled: true, threshold: 0.7 },
      recovery: { enabled: true, maxRetries: 3 },
      debug: false,
      ...config
    };

    this.orchestrator = new StateOrchestrator(this, {
      enableDebug: this.config.debug,
      autoRecover: this.config.recovery?.enabled,
      maxRetries: this.config.recovery?.maxRetries
    });

    this.eventBus = new EventBus();
    this.startTime = Date.now();

    this.setupOrchestratorHandlers();
  }

  private generateSessionId(): string {
    return `session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  private setupOrchestratorHandlers(): void {
    // State updates
    this.orchestrator.on('state:update', (data) => {
      this.emit('state:changed', data);
      this.eventBus.emit({
        type: 'state:transition',
        sessionId: this.id,
        ...data
      });
    });

    // Planning events
    this.orchestrator.on('planning:start', (data) => {
      this.emit('planning:started', data);
    });

    this.orchestrator.on('plan:review', async (data) => {
      if (this.config.critic?.enabled) {
        await this.runCriticEvaluation(data.plan);
      }
    });

    // Streaming events
    this.orchestrator.on('stream:token', (data) => {
      this.emit('token', data.token);
    });

    // User input required
    this.orchestrator.on('user:input-required', (data) => {
      this.emit('input:required', data);
    });

    // Session completion
    this.orchestrator.on('session:complete', (data) => {
      this.handleSessionComplete(data);
    });
  }

  // Initialize and start the session
  async start(initialPrompt?: string): Promise<void> {
    try {
      await this.eventBus.emit({
        type: 'session:start',
        sessionId: this.id,
        prompt: initialPrompt
      });

      if (initialPrompt) {
        this.addMessage({
          role: 'user',
          content: initialPrompt
        });
      }

      // Initialize services
      if (this.config.streaming?.enabled) {
        this.streamManager = new StreamManager();
      }

      if (this.config.mcp?.enabled) {
        this.mcpManager = new MCPManager();
        await this.mcpManager.initialize();
      }

      // Start the state machine
      await this.orchestrator.start();

    } catch (error) {
      console.error('[Session] Failed to start:', error);
      this.emit('error', error);
      throw error;
    }
  }

  // Process a user message
  async processMessage(content: string): Promise<void> {
    const currentState = this.orchestrator.getState();

    // Check if we're in a valid state to accept messages
    if (!this.canAcceptMessage(currentState)) {
      throw new Error(`Cannot accept message in state: ${currentState}`);
    }

    this.addMessage({
      role: 'user',
      content
    });

    // Transition based on current state
    switch (currentState) {
      case SessionState.IDLE:
        await this.orchestrator.start();
        break;
      case SessionState.AWAITING_USER:
        await this.continueExecution();
        break;
      case SessionState.PLAN_REVIEW:
        await this.handlePlanResponse(content);
        break;
      default:
        console.warn(`Unexpected state for message processing: ${currentState}`);
    }
  }

  private canAcceptMessage(state: SessionState): boolean {
    return [
      SessionState.IDLE,
      SessionState.AWAITING_USER,
      SessionState.PLAN_REVIEW,
      SessionState.CRITIC_EVALUATION
    ].includes(state);
  }

  // Continue execution after user input
  private async continueExecution(): Promise<void> {
    const state = this.orchestrator.getState();
    
    if (state === SessionState.AWAITING_USER) {
      await this.orchestrator.resume();
    }
  }

  // Handle plan approval/rejection
  private async handlePlanResponse(response: string): Promise<void> {
    const approved = response.toLowerCase().includes('yes') || 
                    response.toLowerCase().includes('approve');

    if (approved) {
      this.emit('plan:approved');
      // Continue to execution
      await this.transitionToExecution();
    } else {
      this.emit('plan:rejected');
      // Return to planning
      await this.restartPlanning();
    }
  }

  // Run critic evaluation
  private async runCriticEvaluation(plan: any): Promise<void> {
    if (!this.config.critic?.enabled) {
      return;
    }

    try {
      const critic = await runCritic({
        router: this.metadata.get('router'),
        model: this.config.model!,
        target: { kind: 'plan', content: JSON.stringify(plan) },
        dryRun: false
      });

      const confidence = aggregateConfidence({ critic });
      
      this.emit('critic:evaluated', {
        critic,
        confidence,
        passed: confidence.overall >= (this.config.critic.threshold || 0.7)
      });

      await this.eventBus.emit({
        type: 'critic:scored',
        sessionId: this.id,
        scope: 'plan',
        score: critic.overall
      });

    } catch (error) {
      console.error('[Session] Critic evaluation failed:', error);
      this.emit('critic:failed', error);
    }
  }

  // Transition to execution phase
  private async transitionToExecution(): Promise<void> {
    // Activate MCP tools if configured
    if (this.config.mcp?.enabled && this.mcpManager) {
      const tools = await this.mcpManager.getAvailableTools();
      this.emit('mcp:activated', { tools });
    }

    // Start execution
    this.emit('execution:started');
  }

  // Restart planning
  private async restartPlanning(): Promise<void> {
    // Clear previous plan
    this.metadata.delete('currentPlan');
    
    // Return to planning state
    this.emit('planning:restarted');
  }

  // Handle session completion
  private handleSessionComplete(data: any): void {
    const duration = Date.now() - this.startTime;
    
    this.emit('complete', {
      sessionId: this.id,
      state: data.state,
      duration,
      messages: this.messages.length,
      history: data.history
    });

    this.eventBus.emit({
      type: 'session:end',
      sessionId: this.id,
      success: data.state === SessionState.COMPLETED,
      duration
    });
  }

  // Stream a response
  async streamResponse(messages?: SessionMessage[]): Promise<string> {
    if (!this.config.streaming?.enabled) {
      throw new Error('Streaming is not enabled');
    }

    const streamingClient = new OpenAIStreamingClient({
      apiKey: process.env.OPENAI_API_KEY!,
      model: this.config.model!
    });

    const messagesToSend = messages || this.messages;
    let fullContent = '';

    const stream = await streamingClient.streamCompletion({
      messages: messagesToSend as any,
      model: this.config.model!
    });

    for await (const chunk of stream) {
      fullContent += chunk;
      this.emit('token', chunk);
    }

    this.addMessage({
      role: 'assistant',
      content: fullContent
    });

    return fullContent;
  }

  // Message management
  addMessage(message: SessionMessage): void {
    this.messages.push(message);
    this.emit('message:added', message);
  }

  getMessages(): SessionMessage[] {
    return [...this.messages];
  }

  setMessages(messages: SessionMessage[]): void {
    this.messages = messages;
    this.emit('messages:updated', messages);
  }

  getCurrentMessage(): string | undefined {
    const lastUserMessage = this.messages
      .filter(m => m.role === 'user')
      .pop();
    return lastUserMessage?.content;
  }

  getHistory(): SessionMessage[] {
    return this.messages.slice(0, -1);
  }

  // State queries
  getState(): SessionState {
    return this.orchestrator.getState();
  }

  getStateHistory(): any[] {
    return this.orchestrator.getStateHistory();
  }

  getStateDuration(): number {
    return this.orchestrator.getStateDuration();
  }

  isActive(): boolean {
    return this.orchestrator.isActive();
  }

  // Control methods
  async pause(): Promise<void> {
    await this.orchestrator.pause();
    this.emit('paused');
  }

  async resume(): Promise<void> {
    await this.orchestrator.resume();
    this.emit('resumed');
  }

  async stop(): Promise<void> {
    await this.orchestrator.stop();
    this.emit('stopped');
  }

  // Metadata management
  setMetadata(key: string, value: any): void {
    this.metadata.set(key, value);
  }

  getMetadata(key: string): any {
    return this.metadata.get(key);
  }

  // Cleanup
  async destroy(): Promise<void> {
    try {
      // Stop the session if active
      if (this.isActive()) {
        await this.stop();
      }

      // Clean up managers
      if (this.streamManager) {
        await this.streamManager.closeAll();
      }

      if (this.mcpManager) {
        await this.mcpManager.cleanup();
      }

      // Clean up orchestrator
      this.orchestrator.destroy();

      // Clear data
      this.messages = [];
      this.metadata.clear();

      // Remove all listeners
      this.removeAllListeners();

    } catch (error) {
      console.error('[Session] Error during cleanup:', error);
    }
  }
}

// Session factory for managing multiple sessions
export class SessionManager {
  private static instance: SessionManager;
  private sessions: Map<string, Session> = new Map();

  private constructor() {}

  static getInstance(): SessionManager {
    if (!SessionManager.instance) {
      SessionManager.instance = new SessionManager();
    }
    return SessionManager.instance;
  }

  createSession(config?: SessionConfig): Session {
    const session = new Session(config);
    this.sessions.set(session.id, session);
    return session;
  }

  getSession(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  async destroySession(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (session) {
      await session.destroy();
      this.sessions.delete(id);
    }
  }

  getActiveSessions(): Session[] {
    return Array.from(this.sessions.values()).filter(s => s.isActive());
  }

  async destroyAll(): Promise<void> {
    for (const session of this.sessions.values()) {
      await session.destroy();
    }
    this.sessions.clear();
  }
}