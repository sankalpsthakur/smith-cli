// No-color fallback functions
const noColorFn = (text: string) => text;
const chalk = {
  red: noColorFn,
  yellow: noColorFn,
  gray: noColorFn,
  cyan: noColorFn,
  bold: noColorFn
};
import { getUserFriendlyError, createDiagnosticCommand } from './error-messages.js';

export class GlobalErrorHandler {
  private cleanupHandlers: Array<() => Promise<void> | void> = [];
  private isExiting = false;

  initialize(): void {

    // Register error handlers
    process.on('uncaughtException', this.handleFatalError);
    process.on('unhandledRejection', this.handleUnhandledRejection);
    
    // Register signal handlers for graceful shutdown
    process.on('SIGINT', this.gracefulShutdown);
    process.on('SIGTERM', this.gracefulShutdown);
    process.on('SIGHUP', this.gracefulShutdown);
    
    // Register exit handler
    process.on('exit', this.onExit);
  }

  registerCleanupHandler(handler: () => Promise<void> | void): void {
    this.cleanupHandlers.push(handler);
  }

  private handleFatalError = async (error: Error): Promise<void> => {
    if (this.isExiting) return;
    this.isExiting = true;

    console.error('\n' + chalk.red('═'.repeat(50)));
    console.error(chalk.red.bold('⚠️  Unexpected Error Occurred'));
    console.error(chalk.red('═'.repeat(50)));
    console.error();
    
    // Show user-friendly error message
    console.error(getUserFriendlyError(error));
    console.error();
    
    // Show stack trace in debug mode
    if (process.env.SMITH_DEBUG) {
      console.error(chalk.gray('Stack trace:'));
      console.error(chalk.gray(error.stack || error.toString()));
      console.error();
    }
    
    console.error(createDiagnosticCommand());
    console.error();

    await this.cleanup();
    process.exit(1);
  };

  private handleUnhandledRejection = async (reason: any, promise: Promise<any>): Promise<void> => {
    if (this.isExiting) return;
    
    const error = reason instanceof Error ? reason : new Error(String(reason));
    
    // Some rejections can be safely ignored
    const ignorablePatterns = [
      'ResizeObserver loop limit exceeded',
      'Non-Error promise rejection captured'
    ];
    
    const errorString = error.toString();
    if (ignorablePatterns.some(pattern => errorString.includes(pattern))) {
      return;
    }
    
    console.error('\n' + chalk.yellow('⚠️  Unhandled Promise Rejection:'));
    console.error(getUserFriendlyError(error));
    
    if (process.env.SMITH_DEBUG) {
      console.error(chalk.gray('\nRejected promise:'), promise);
      console.error(chalk.gray('Reason:'), reason);
    }
  };

  private gracefulShutdown = async (signal: string): Promise<void> => {
    if (this.isExiting) return;
    this.isExiting = true;

    console.log('\n' + chalk.cyan(`Received ${signal}, shutting down gracefully...`));
    
    await this.cleanup();
    
    console.log(chalk.green('✓ Cleanup complete'));
    process.exit(0);
  };

  private cleanup = async (): Promise<void> => {
    // Restore terminal state
    this.restoreTerminal();
    
    // Run all registered cleanup handlers
    for (const handler of this.cleanupHandlers) {
      try {
        await handler();
      } catch (error) {
        if (process.env.SMITH_DEBUG) {
          console.error(chalk.gray('Cleanup handler error:'), error);
        }
      }
    }
  };

  private restoreTerminal(): void {
    try {
      // Reset terminal colors and cursor
      process.stdout.write('\x1b[0m'); // Reset all attributes
      process.stdout.write('\x1b[?25h'); // Show cursor
      
      // Restore stdin mode
      if (process.stdin.isTTY && process.stdin.setRawMode) {
        try {
          process.stdin.setRawMode(false);
        } catch {
          // Ignore errors - terminal might already be in cooked mode
        }
        
        // Resume stdin if it was paused
        if (process.stdin.isPaused()) {
          process.stdin.resume();
        }
      }
      
      // Clear any line buffering
      if (process.stdout.isTTY) {
        process.stdout.write('\n');
      }
    } catch (error) {
      // Silently ignore terminal restoration errors
      if (process.env.SMITH_DEBUG) {
        console.error(chalk.gray('Terminal restoration error:'), error);
      }
    }
  }

  private onExit = (code: number): void => {
    // Final terminal cleanup on exit
    this.restoreTerminal();
    
    if (process.env.SMITH_DEBUG) {
      console.log(chalk.gray(`Process exiting with code ${code}`));
    }
  };

  // Method to save terminal state for restoration
  saveTerminalState(): () => void {
    const wasRaw = process.stdin.isTTY && process.stdin.isRaw;
    const cursorVisible = true; // Assume cursor is visible
    
    return () => {
      if (process.stdin.isTTY && process.stdin.setRawMode) {
        try {
          process.stdin.setRawMode(wasRaw || false);
        } catch {
          // Ignore
        }
      }
      
      if (cursorVisible) {
        process.stdout.write('\x1b[?25h'); // Show cursor
      }
    };
  }

  // Method to completely clean up and remove all listeners
  destroy(): void {
    // Remove all event listeners
    process.removeListener('uncaughtException', this.handleFatalError);
    process.removeListener('unhandledRejection', this.handleUnhandledRejection);
    process.removeListener('SIGINT', this.gracefulShutdown);
    process.removeListener('SIGTERM', this.gracefulShutdown);
    process.removeListener('SIGHUP', this.gracefulShutdown);
    process.removeListener('exit', this.onExit);
    
    // Restore terminal
    this.restoreTerminal();
    
    // Clear cleanup handlers
    this.cleanupHandlers = [];
    
    // Mark as not exiting
    this.isExiting = false;
  }
}

// Singleton instance
let globalHandler: GlobalErrorHandler | null = null;

export function initializeGlobalErrorHandler(): GlobalErrorHandler {
  if (!globalHandler) {
    globalHandler = new GlobalErrorHandler();
    globalHandler.initialize();
  }
  return globalHandler;
}

export function getGlobalErrorHandler(): GlobalErrorHandler | null {
  return globalHandler;
}