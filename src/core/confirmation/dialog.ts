/**
 * Confirmation dialog for Smith CLI plan mode
 * Provides user approval workflow similar to gemini CLI's ShellConfirmationDialog
 */

import { ConfirmationRequest, ConfirmationOutcome, ConfirmationOption, ConfirmationResult } from './types.js';

export class ConfirmationDialog {
  private readonly options: ConfirmationOption[] = [
    {
      label: 'Yes, proceed once',
      value: ConfirmationOutcome.ProceedOnce,
      key: 'y'
    },
    {
      label: 'Yes, proceed always for this session',
      value: ConfirmationOutcome.ProceedAlways,
      key: 'a'
    },
    {
      label: 'No, cancel (esc)',
      value: ConfirmationOutcome.Cancel,
      key: 'n'
    }
  ];

  /**
   * Show confirmation dialog and wait for user response
   */
  async show(request: ConfirmationRequest): Promise<ConfirmationResult> {
    return new Promise((resolve) => {
      this.displayPrompt(request);
      
      const handleInput = (input: string) => {
        const outcome = this.parseInput(input.toLowerCase().trim());
        if (outcome) {
          process.stdin.removeListener('data', handleInput);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          
          const result: ConfirmationResult = {
            outcome,
            timestamp: new Date()
          };
          
          // Call the original confirmation handler
          request.onConfirm(outcome);
          
          resolve(result);
        }
      };

      // Set up input handling
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on('data', handleInput);
    });
  }

  /**
   * Display the confirmation prompt
   */
  private displayPrompt(request: ConfirmationRequest): void {
    console.log('\n┌─ Smith CLI Confirmation ─────────────────────────────────────┐');
    console.log(`│ ${request.message.padEnd(58)} │`);
    
    if (request.details) {
      console.log('├──────────────────────────────────────────────────────────────┤');
      console.log(`│ ${request.details.padEnd(58)} │`);
    }

    if (request.commands && request.commands.length > 0) {
      console.log('├──────────────────────────────────────────────────────────────┤');
      console.log('│ Commands to execute:                                         │');
      request.commands.forEach(cmd => {
        const truncated = cmd.length > 54 ? cmd.substring(0, 51) + '...' : cmd;
        console.log(`│   ${truncated.padEnd(56)} │`);
      });
    }

    console.log('├──────────────────────────────────────────────────────────────┤');
    console.log('│ Do you want to proceed?                                      │');
    console.log('│                                                              │');
    
    this.options.forEach((option, index) => {
      const indicator = index === 0 ? '>' : ' ';
      const keyHint = option.key ? ` (${option.key})` : '';
      const label = `${indicator} ${option.label}${keyHint}`;
      console.log(`│ ${label.padEnd(58)} │`);
    });
    
    console.log('└──────────────────────────────────────────────────────────────┘');
    console.log('Use y/a/n or arrow keys + Enter to select:');
  }

  /**
   * Parse user input to confirmation outcome
   */
  private parseInput(input: string): ConfirmationOutcome | null {
    // Handle key shortcuts
    switch (input) {
      case 'y':
      case 'yes':
        return ConfirmationOutcome.ProceedOnce;
      case 'a':
      case 'always':
        return ConfirmationOutcome.ProceedAlways;
      case 'n':
      case 'no':
      case '\u001b': // ESC key
        return ConfirmationOutcome.Cancel;
      case '\r': // Enter key - default to proceed once
        return ConfirmationOutcome.ProceedOnce;
      default:
        return null;
    }
  }
}

/**
 * Utility function to create and show confirmation dialog
 */
export async function showConfirmation(request: ConfirmationRequest): Promise<ConfirmationResult> {
  const dialog = new ConfirmationDialog();
  return dialog.show(request);
}