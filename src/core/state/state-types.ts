export enum SessionState {
  // Initial state
  IDLE = 'IDLE',
  
  // Planning phase states
  INITIALIZING = 'INITIALIZING',
  PLANNING = 'PLANNING',
  PLAN_REVIEW = 'PLAN_REVIEW',
  CRITIC_EVALUATION = 'CRITIC_EVALUATION',
  
  // Execution phase states
  AWAITING_USER = 'AWAITING_USER',
  MCP_ACTIVATION = 'MCP_ACTIVATION',
  EXECUTING = 'EXECUTING',
  TOOL_RUNNING = 'TOOL_RUNNING',
  STREAMING = 'STREAMING',
  
  // Error and completion states
  ERROR_RECOVERY = 'ERROR_RECOVERY',
  COMPRESSING_CONTEXT = 'COMPRESSING_CONTEXT',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  CANCELLED = 'CANCELLED'
}

export interface StateContext {
  sessionId: string;
  startTime: number;
  currentState: SessionState;
  previousState?: SessionState;
  config?: any;
  plan?: any;
  tools?: any[];
  error?: Error;
  errorCount?: number;
  confidence?: number;
  tokens?: number;
  metadata?: Record<string, any>;
}

export interface StateTransition {
  from: SessionState;
  to: SessionState;
  event: string;
  guard?: (context: StateContext) => boolean;
  action?: (context: StateContext) => Promise<void>;
}

export interface StateHistoryEntry {
  state: SessionState;
  timestamp: number;
  event: string;
  context: Partial<StateContext>;
}

export interface StateSnapshot {
  state: SessionState;
  context: StateContext;
  timestamp: number;
  checksum?: string;
}

export const StateTransitionMap: Record<string, SessionState[]> = {
  // From IDLE
  [`${SessionState.IDLE}:START`]: [SessionState.INITIALIZING],
  
  // From INITIALIZING
  [`${SessionState.INITIALIZING}:INITIALIZED`]: [SessionState.PLANNING],
  [`${SessionState.INITIALIZING}:ERROR`]: [SessionState.ERROR_RECOVERY],
  
  // From PLANNING
  [`${SessionState.PLANNING}:PLAN_COMPLETE`]: [SessionState.PLAN_REVIEW],
  [`${SessionState.PLANNING}:ERROR`]: [SessionState.ERROR_RECOVERY],
  [`${SessionState.PLANNING}:CONTEXT_OVERFLOW`]: [SessionState.COMPRESSING_CONTEXT],
  
  // From PLAN_REVIEW
  [`${SessionState.PLAN_REVIEW}:APPROVED`]: [SessionState.CRITIC_EVALUATION],
  [`${SessionState.PLAN_REVIEW}:REJECTED`]: [SessionState.PLANNING],
  [`${SessionState.PLAN_REVIEW}:CANCELLED`]: [SessionState.CANCELLED],
  
  // From CRITIC_EVALUATION
  [`${SessionState.CRITIC_EVALUATION}:PASSED`]: [SessionState.AWAITING_USER],
  [`${SessionState.CRITIC_EVALUATION}:FAILED`]: [SessionState.PLANNING],
  [`${SessionState.CRITIC_EVALUATION}:ERROR`]: [SessionState.ERROR_RECOVERY],
  
  // From AWAITING_USER
  [`${SessionState.AWAITING_USER}:USER_ADVANCE`]: [SessionState.MCP_ACTIVATION],
  [`${SessionState.AWAITING_USER}:AUTO_ADVANCE`]: [SessionState.MCP_ACTIVATION],
  [`${SessionState.AWAITING_USER}:CANCELLED`]: [SessionState.CANCELLED],
  
  // From MCP_ACTIVATION
  [`${SessionState.MCP_ACTIVATION}:ACTIVATED`]: [SessionState.EXECUTING],
  [`${SessionState.MCP_ACTIVATION}:FAILED`]: [SessionState.ERROR_RECOVERY],
  
  // From EXECUTING
  [`${SessionState.EXECUTING}:TOOL_CALL`]: [SessionState.TOOL_RUNNING],
  [`${SessionState.EXECUTING}:STREAM_START`]: [SessionState.STREAMING],
  [`${SessionState.EXECUTING}:COMPLETE`]: [SessionState.COMPLETED],
  [`${SessionState.EXECUTING}:ERROR`]: [SessionState.ERROR_RECOVERY],
  [`${SessionState.EXECUTING}:CONTEXT_OVERFLOW`]: [SessionState.COMPRESSING_CONTEXT],
  
  // From TOOL_RUNNING
  [`${SessionState.TOOL_RUNNING}:TOOL_COMPLETE`]: [SessionState.EXECUTING],
  [`${SessionState.TOOL_RUNNING}:TOOL_ERROR`]: [SessionState.ERROR_RECOVERY],
  [`${SessionState.TOOL_RUNNING}:CANCELLED`]: [SessionState.CANCELLED],
  
  // From STREAMING
  [`${SessionState.STREAMING}:STREAM_COMPLETE`]: [SessionState.EXECUTING],
  [`${SessionState.STREAMING}:STREAM_ERROR`]: [SessionState.ERROR_RECOVERY],
  [`${SessionState.STREAMING}:CANCELLED`]: [SessionState.CANCELLED],
  
  // From ERROR_RECOVERY
  [`${SessionState.ERROR_RECOVERY}:RECOVERED`]: [SessionState.EXECUTING],
  [`${SessionState.ERROR_RECOVERY}:RETRY`]: [SessionState.PLANNING],
  [`${SessionState.ERROR_RECOVERY}:FAILED`]: [SessionState.FAILED],
  
  // From COMPRESSING_CONTEXT
  [`${SessionState.COMPRESSING_CONTEXT}:COMPRESSED`]: [SessionState.EXECUTING],
  [`${SessionState.COMPRESSING_CONTEXT}:FAILED`]: [SessionState.ERROR_RECOVERY],
};

export interface StateValidator {
  validate(from: SessionState, to: SessionState, context: StateContext): boolean;
}

export class DefaultStateValidator implements StateValidator {
  validate(from: SessionState, to: SessionState, context: StateContext): boolean {
    const key = `${from}:${context.metadata?.event || 'UNKNOWN'}`;
    const allowedTransitions = StateTransitionMap[key];
    
    if (!allowedTransitions) {
      return false;
    }
    
    return allowedTransitions.includes(to);
  }
}