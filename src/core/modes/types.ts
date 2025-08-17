/**
 * Mode system types for Smith CLI
 * Based on gemini CLI's ApprovalMode patterns
 */

export enum SmithMode {
  NORMAL = 'normal',
  PLAN = 'plan', 
  YOLO = 'yolo'
}

export interface ModeState {
  currentMode: SmithMode;
  lastChanged: Date;
}

export enum ConfirmationOutcome {
  ProceedOnce = 'proceed_once',
  ProceedAlways = 'proceed_always', 
  Cancel = 'cancel'
}

export interface ConfirmationRequest {
  message: string;
  details?: string;
  onConfirm: (outcome: ConfirmationOutcome) => void;
}

export interface ModeConfig {
  mode: SmithMode;
  systemPrompt: string;
  requiresConfirmation: boolean;
  displayName: string;
  displayColor?: string;
  toggleHint?: string;
}