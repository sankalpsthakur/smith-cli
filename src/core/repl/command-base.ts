/**
 * Shared command infrastructure for REPL and CLI commands
 * Extracts common patterns for validation, error handling, and help generation
 */

export interface CommandHandler {
  name: string;
  handler: (...args: any[]) => Promise<void> | void;
  description: string;
  category?: string;
  usage?: string;
  examples?: string[];
  validate?: (args: string[]) => boolean | string;
}

export interface CommandCategory {
  name: string;
  description?: string;
  commands: string[];
}

export abstract class BaseCommandRegistry {
  protected commands: Map<string, CommandHandler> = new Map();
  protected categories: Map<string, CommandCategory> = new Map();

  /**
   * Register a command with validation and help information
   */
  protected register(
    name: string, 
    handler: Function, 
    description: string,
    options?: {
      category?: string;
      usage?: string;
      examples?: string[];
      validate?: (args: string[]) => boolean | string;
    }
  ): void {
    const commandHandler: CommandHandler = {
      name,
      handler: handler.bind(this),
      description,
      category: options?.category,
      usage: options?.usage,
      examples: options?.examples,
      validate: options?.validate
    };
    
    this.commands.set(name, commandHandler);
    
    // Add to category if specified
    if (options?.category) {
      this.addToCategory(options.category, name);
    }
  }

  /**
   * Add command to a category for organized help display
   */
  private addToCategory(categoryName: string, commandName: string): void {
    let category = this.categories.get(categoryName);
    if (!category) {
      category = { name: categoryName, commands: [] };
      this.categories.set(categoryName, category);
    }
    category.commands.push(commandName);
  }

  /**
   * Parse command line into command and arguments
   */
  protected parseCommandLine(line: string): { command: string; args: string[] } {
    if (!line.startsWith('/')) {
      throw new Error('Commands must start with /');
    }

    const parts = line.slice(1).split(' ').filter(part => part.length > 0);
    const command = parts[0] || '';
    const args = parts.slice(1);

    return { command, args };
  }

  /**
   * Validate command arguments
   */
  protected validateCommand(command: string, args: string[]): string | null {
    const cmd = this.commands.get(command);
    if (!cmd) {
      return `Unknown command: /${command}. Type /help for available commands.`;
    }

    if (cmd.validate) {
      const result = cmd.validate(args);
      if (typeof result === 'string') {
        return result;
      }
      if (result === false) {
        return `Invalid arguments for /${command}. ${cmd.usage || 'Check /help for usage.'}`;
      }
    }

    return null;
  }

  /**
   * Execute a command with error handling
   */
  async executeCommand(line: string): Promise<{ success: boolean; error?: string }> {
    try {
      const { command, args } = this.parseCommandLine(line);
      
      // Special case for empty command (just "/")
      if (command === '') {
        return { success: true };
      }

      // Validate command
      const validationError = this.validateCommand(command, args);
      if (validationError) {
        return { success: false, error: validationError };
      }

      // Execute command
      const cmd = this.commands.get(command)!;
      await cmd.handler(args);
      
      return { success: true };
    } catch (error: any) {
      return { 
        success: false, 
        error: `Command error: ${error.message || 'Unknown error'}` 
      };
    }
  }

  /**
   * Get command by name
   */
  getCommand(name: string): CommandHandler | undefined {
    return this.commands.get(name);
  }

  /**
   * Get all commands in a category
   */
  getCommandsByCategory(categoryName: string): CommandHandler[] {
    const category = this.categories.get(categoryName);
    if (!category) return [];
    
    return category.commands
      .map(name => this.commands.get(name))
      .filter((cmd): cmd is CommandHandler => cmd !== undefined);
  }

  /**
   * Get all categories
   */
  getCategories(): CommandCategory[] {
    return Array.from(this.categories.values());
  }

  /**
   * Generate help text for all commands or specific command
   */
  abstract generateHelp(commandName?: string): string;

  /**
   * Common argument validators
   */
  static validators = {
    minArgs: (min: number) => (args: string[]) => 
      args.length >= min || `Requires at least ${min} argument${min > 1 ? 's' : ''}`,
    
    exactArgs: (count: number) => (args: string[]) => 
      args.length === count || `Requires exactly ${count} argument${count > 1 ? 's' : ''}`,
    
    maxArgs: (max: number) => (args: string[]) => 
      args.length <= max || `Accepts at most ${max} argument${max > 1 ? 's' : ''}`,

    oneOf: (options: string[]) => (args: string[]) =>
      args.length === 0 || options.includes(args[0]) || 
      `First argument must be one of: ${options.join(', ')}`,

    fileExists: (argIndex: number = 0) => (args: string[]) => {
      if (args.length <= argIndex) return true; // Let other validators handle missing args
      // Note: This would need async validation in real implementation
      return true; // Simplified for now
    }
  };
}

/**
 * Error formatting utilities
 */
export class CommandErrorFormatter {
  static formatError(error: string, command?: string): string {
    // This would use chalk if available, fallback to plain text
    const red = (text: string) => text; // Simplified - would be chalk.red in real usage
    const gray = (text: string) => text; // Simplified - would be chalk.gray in real usage
    
    let formatted = red(error);
    if (command) {
      formatted += '\n' + gray(`For help with /${command}, use: /help ${command}`);
    }
    return formatted;
  }

  static formatSuccess(message: string): string {
    const green = (text: string) => text; // Simplified - would be chalk.green in real usage
    return green(message);
  }
}