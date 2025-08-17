/**
 * Confirmation system types for Smith CLI plan mode
 * Based on gemini CLI's confirmation patterns
 */

export enum ConfirmationOutcome {
  ProceedOnce = 'proceed_once',
  ProceedAlways = 'proceed_always',
  Cancel = 'cancel'
}

export interface ConfirmationRequest {
  message: string;
  details?: string;
  commands?: string[];
  onConfirm: (outcome: ConfirmationOutcome) => Promise<void> | void;
}

export interface ConfirmationOption {
  label: string;
  value: ConfirmationOutcome;
  key?: string;
}

export interface ConfirmationResult {
  outcome: ConfirmationOutcome;
  timestamp: Date;
}