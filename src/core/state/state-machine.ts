import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import {
  SessionState,
  StateContext,
  StateTransition,
  StateHistoryEntry,
  StateSnapshot,
  StateTransitionMap,
  DefaultStateValidator,
  StateValidator
} from './state-types.js';

export interface StateMachineConfig {
  maxHistorySize?: number;
  enableSnapshots?: boolean;
  snapshotInterval?: number;
  validator?: StateValidator;
  debug?: boolean;
}

export class StateMachine extends EventEmitter {
  private context: StateContext;
  private history: StateHistoryEntry[] = [];
  private snapshots: StateSnapshot[] = [];
  private transitions: Map<string, StateTransition> = new Map();
  private validator: StateValidator;
  private config: StateMachineConfig;
  private transitionInProgress = false;
  private rollbackStack: StateSnapshot[] = [];

  constructor(sessionId: string, config: StateMachineConfig = {}) {
    super();
    this.config = {
      maxHistorySize: 100,
      enableSnapshots: true,
      snapshotInterval: 10,
      debug: false,
      ...config
    };

    this.validator = config.validator || new DefaultStateValidator();
    
    this.context = {
      sessionId,
      startTime: Date.now(),
      currentState: SessionState.IDLE,
      metadata: {}
    };

    // Take initial snapshot
    if (this.config.enableSnapshots) {
      this.takeSnapshot();
    }
  }

  // Atomic state transition with rollback capability
  async transition(event: string, payload?: any): Promise<boolean> {
    if (this.transitionInProgress) {
      throw new Error(`Transition already in progress for session ${this.context.sessionId}`);
    }

    this.transitionInProgress = true;
    const rollbackSnapshot = this.createSnapshot();
    
    try {
      const fromState = this.context.currentState;
      // Normalize event to uppercase to match StateTransitionMap
      const normalizedEvent = event.toUpperCase();
      const transitionKey = `${fromState}:${normalizedEvent}`;
      const allowedStates = StateTransitionMap[transitionKey];

      if (!allowedStates || allowedStates.length === 0) {
        throw new Error(`No valid transitions from ${fromState} with event ${event}`);
      }

      // Determine target state (can be conditional)
      const toState = await this.determineTargetState(allowedStates, normalizedEvent, payload);
      
      if (!toState) {
        throw new Error(`Could not determine target state for ${normalizedEvent} from ${fromState}`);
      }

      // Validate transition
      this.context.metadata = { ...this.context.metadata, event: normalizedEvent };
      if (!this.validator.validate(fromState, toState, this.context)) {
        throw new Error(`Invalid transition from ${fromState} to ${toState} via ${event}`);
      }

      // Execute pre-transition hooks
      await this.executePreTransitionHooks(fromState, toState, normalizedEvent, payload);

      // Perform atomic state change
      this.context.previousState = fromState;
      this.context.currentState = toState;

      // Record in history
      this.addToHistory({
        state: toState,
        timestamp: Date.now(),
        event: normalizedEvent,
        context: { ...payload }
      });

      // Execute post-transition hooks
      await this.executePostTransitionHooks(fromState, toState, normalizedEvent, payload);

      // Take snapshot if needed
      if (this.shouldTakeSnapshot()) {
        this.takeSnapshot();
      }

      // Emit state change event
      this.emit('state:changed', {
        from: fromState,
        to: toState,
        event,
        context: this.context
      });

      if (this.config.debug) {
        console.log(`[StateMachine] ${fromState} -> ${toState} (${event})`);
      }

      return true;
    } catch (error) {
      // Rollback on error
      await this.rollbackToSnapshot(rollbackSnapshot);
      this.emit('state:error', {
        error,
        event,
        context: this.context
      });
      throw error;
    } finally {
      this.transitionInProgress = false;
    }
  }

  private async determineTargetState(
    allowedStates: SessionState[],
    event: string,
    payload?: any
  ): Promise<SessionState | null> {
    // If only one option, return it
    if (allowedStates.length === 1) {
      return allowedStates[0];
    }

    // Check for conditional transitions
    for (const state of allowedStates) {
      const transition = this.transitions.get(`${this.context.currentState}:${event}:${state}`);
      if (transition?.guard) {
        if (await transition.guard(this.context)) {
          return state;
        }
      }
    }

    // Return first allowed state as default
    return allowedStates[0];
  }

  private async executePreTransitionHooks(
    from: SessionState,
    to: SessionState,
    event: string,
    payload?: any
  ): Promise<void> {
    const hookKey = `${from}:${event}:${to}`;
    const transition = this.transitions.get(hookKey);
    
    if (transition?.action) {
      await transition.action(this.context);
    }

    // Global pre-transition hook
    this.emit('state:pre-transition', { from, to, event, payload });
  }

  private async executePostTransitionHooks(
    from: SessionState,
    to: SessionState,
    event: string,
    payload?: any
  ): Promise<void> {
    // Global post-transition hook
    this.emit('state:post-transition', { from, to, event, payload });

    // Check for terminal states
    if (this.isTerminalState(to)) {
      this.emit('state:terminal', { state: to, context: this.context });
    }

    // Check for error recovery eligibility
    if (to === SessionState.ERROR_RECOVERY) {
      this.handleErrorRecoveryEntry(payload);
    }
  }

  private handleErrorRecoveryEntry(payload?: any): void {
    const errorCount = (this.context.errorCount || 0) + 1;
    this.context.errorCount = errorCount;
    this.context.error = payload?.error;

    // Determine recovery strategy based on error count
    if (errorCount >= 3) {
      this.emit('state:max-errors', { 
        errorCount, 
        context: this.context 
      });
    }
  }

  private addToHistory(entry: StateHistoryEntry): void {
    this.history.push(entry);
    
    // Trim history if needed
    if (this.history.length > this.config.maxHistorySize!) {
      this.history = this.history.slice(-this.config.maxHistorySize!);
    }
  }

  private shouldTakeSnapshot(): boolean {
    if (!this.config.enableSnapshots) return false;
    
    const historyLength = this.history.length;
    const interval = this.config.snapshotInterval!;
    
    return historyLength % interval === 0;
  }

  private takeSnapshot(): void {
    const snapshot = this.createSnapshot();
    this.snapshots.push(snapshot);
    
    // Keep only last 10 snapshots
    if (this.snapshots.length > 10) {
      this.snapshots = this.snapshots.slice(-10);
    }
  }

  private createSnapshot(): StateSnapshot {
    return {
      state: this.context.currentState,
      context: { ...this.context },
      timestamp: Date.now(),
      checksum: this.generateChecksum()
    };
  }

  private generateChecksum(): string {
    // Simple checksum for state integrity
    const data = JSON.stringify({
      state: this.context.currentState,
      sessionId: this.context.sessionId,
      timestamp: Date.now()
    });
    
    return Buffer.from(data).toString('base64').slice(0, 8);
  }

  private async rollbackToSnapshot(snapshot: StateSnapshot): Promise<void> {
    this.context = { ...snapshot.context };
    this.emit('state:rollback', { snapshot });
  }

  // Public methods for state queries
  getCurrentState(): SessionState {
    return this.context.currentState;
  }

  getContext(): StateContext {
    return { ...this.context };
  }

  getHistory(limit?: number): StateHistoryEntry[] {
    if (limit) {
      return this.history.slice(-limit);
    }
    return [...this.history];
  }

  getSnapshots(): StateSnapshot[] {
    return [...this.snapshots];
  }

  isInState(state: SessionState): boolean {
    return this.context.currentState === state;
  }

  isTerminalState(state?: SessionState): boolean {
    const checkState = state || this.context.currentState;
    return [
      SessionState.COMPLETED,
      SessionState.FAILED,
      SessionState.CANCELLED
    ].includes(checkState);
  }

  canTransition(event: string): boolean {
    const normalizedEvent = event.toUpperCase();
    const key = `${this.context.currentState}:${normalizedEvent}`;
    return StateTransitionMap[key] !== undefined;
  }

  // Register custom transition handlers
  registerTransition(transition: StateTransition): void {
    const key = `${transition.from}:${transition.event}:${transition.to}`;
    this.transitions.set(key, transition);
  }

  // Context manipulation methods
  updateContext(updates: Partial<StateContext>): void {
    this.context = {
      ...this.context,
      ...updates,
      // Preserve immutable fields
      sessionId: this.context.sessionId,
      startTime: this.context.startTime,
      currentState: this.context.currentState
    };
  }

  setMetadata(key: string, value: any): void {
    if (!this.context.metadata) {
      this.context.metadata = {};
    }
    this.context.metadata[key] = value;
  }

  getMetadata(key: string): any {
    return this.context.metadata?.[key];
  }

  // State duration tracking
  getStateDuration(): number {
    const lastTransition = this.history[this.history.length - 1];
    if (!lastTransition) return 0;
    
    return Date.now() - lastTransition.timestamp;
  }

  getTotalDuration(): number {
    return Date.now() - this.context.startTime;
  }

  // Advanced features
  async waitForState(
    targetState: SessionState,
    timeout: number = 30000
  ): Promise<boolean> {
    if (this.context.currentState === targetState) {
      return true;
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.off('state:changed', handler);
        resolve(false);
      }, timeout);

      const handler = (data: any) => {
        if (data.to === targetState) {
          clearTimeout(timer);
          this.off('state:changed', handler);
          resolve(true);
        }
      };

      this.on('state:changed', handler);
    });
  }

  // Batch transition support
  async transitionBatch(transitions: Array<{ event: string; payload?: any }>): Promise<boolean[]> {
    const results: boolean[] = [];
    
    for (const { event, payload } of transitions) {
      try {
        const result = await this.transition(event, payload);
        results.push(result);
        
        if (!result) break; // Stop on first failure
      } catch (error) {
        results.push(false);
        break;
      }
    }
    
    return results;
  }

  // Export/Import for persistence
  export(): string {
    return JSON.stringify({
      context: this.context,
      history: this.history,
      snapshots: this.snapshots
    });
  }

  import(data: string): void {
    const parsed = JSON.parse(data);
    this.context = parsed.context;
    this.history = parsed.history;
    this.snapshots = parsed.snapshots;
  }

  // Cleanup
  destroy(): void {
    this.removeAllListeners();
    this.history = [];
    this.snapshots = [];
    this.transitions.clear();
  }
}

// Singleton manager for all state machines
export class StateMachineManager {
  private static instance: StateMachineManager;
  private machines: Map<string, StateMachine> = new Map();

  private constructor() {}

  static getInstance(): StateMachineManager {
    if (!StateMachineManager.instance) {
      StateMachineManager.instance = new StateMachineManager();
    }
    return StateMachineManager.instance;
  }

  create(sessionId: string, config?: StateMachineConfig): StateMachine {
    if (this.machines.has(sessionId)) {
      throw new Error(`State machine already exists for session ${sessionId}`);
    }

    const machine = new StateMachine(sessionId, config);
    this.machines.set(sessionId, machine);
    return machine;
  }

  get(sessionId: string): StateMachine | undefined {
    return this.machines.get(sessionId);
  }

  destroy(sessionId: string): void {
    const machine = this.machines.get(sessionId);
    if (machine) {
      machine.destroy();
      this.machines.delete(sessionId);
    }
  }

  getAll(): StateMachine[] {
    return Array.from(this.machines.values());
  }

  destroyAll(): void {
    for (const machine of this.machines.values()) {
      machine.destroy();
    }
    this.machines.clear();
  }
}