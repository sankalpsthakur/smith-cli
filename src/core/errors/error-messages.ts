// No-color fallback functions  
const noColorFn = (text: string) => text;
const chalk = {
  red: noColorFn,
  yellow: noColorFn,
  gray: noColorFn,
  cyan: noColorFn,
  bold: noColorFn,
  dim: noColorFn
};

export interface ErrorSolution {
  message: string;
  solutions: string[];
}

export const ERROR_SOLUTIONS: Record<string, ErrorSolution> = {
  ECONNREFUSED: {
    message: 'Connection refused',
    solutions: [
      'Check if the service is running',
      'Verify the port number is correct',
      'Check firewall settings'
    ]
  },
  ETIMEDOUT: {
    message: 'Connection timed out',
    solutions: [
      'Check your network connection',
      'Verify the service URL is correct',
      'Try again later',
      'Increase timeout settings'
    ]
  },
  ENOTFOUND: {
    message: 'Host not found',
    solutions: [
      'Check the hostname/URL spelling',
      'Verify DNS settings',
      'Check your internet connection'
    ]
  },
  'rate limit': {
    message: 'API rate limit exceeded',
    solutions: [
      'Wait a moment before retrying',
      'Check your API usage limits',
      'Consider upgrading your API plan'
    ]
  },
  'invalid api key': {
    message: 'Invalid or missing API key',
    solutions: [
      'Check your API key in .env file',
      'Verify environment variables are set correctly',
      'Regenerate your API key if needed',
      'Run: smith config check'
    ]
  },
  'no provider': {
    message: 'No AI provider configured',
    solutions: [
      'Set at least one API key:',
      '  - OPENAI_API_KEY for OpenAI',
      '  - ANTHROPIC_API_KEY for Claude',
      '  - GOOGLE_API_KEY for Gemini',
      '  - XAI_API_KEY for Grok',
      'Add to .env file or export as environment variable'
    ]
  },
  'mcp_connection': {
    message: 'MCP server connection failed',
    solutions: [
      'Check MCP server configuration in .smith/mcp-servers.json',
      'Ensure npx is installed and working',
      'Try running with SMITH_DEBUG=1 for more details',
      'Check firewall/security settings'
    ]
  },
  'tool_not_found': {
    message: 'Tool not found',
    solutions: [
      'Run: smith tools list (to see available tools)',
      'Check if MCP servers are connected',
      'Verify tool name spelling',
      'Try: smith tools test'
    ]
  },
  'model_not_found': {
    message: 'Model not available',
    solutions: [
      'Check available models with: smith models list',
      'Verify your API key has access to this model',
      'Try a different model',
      'Check provider documentation for model names'
    ]
  }
};

export function getUserFriendlyError(error: Error | any): string {
  const errorStr = error?.message || String(error);
  const errorLower = errorStr.toLowerCase();
  
  // Find matching error pattern
  for (const [pattern, solution] of Object.entries(ERROR_SOLUTIONS)) {
    if (errorLower.includes(pattern.toLowerCase()) || error?.code === pattern) {
      return formatErrorWithSolutions(solution);
    }
  }
  
  // Default error message
  return chalk.red(`Error: ${errorStr}`);
}

function formatErrorWithSolutions(solution: ErrorSolution): string {
  const lines: string[] = [];
  
  lines.push(chalk.red(`✗ ${solution.message}`));
  lines.push('');
  lines.push(chalk.yellow('Possible solutions:'));
  
  solution.solutions.forEach(sol => {
    lines.push(chalk.gray(`  • ${sol}`));
  });
  
  return lines.join('\n');
}

export function handleProviderError(provider: string, error: any): string {
  const baseError = getUserFriendlyError(error);
  
  // Add provider-specific context
  const providerContext = chalk.dim(`Provider: ${provider}`);
  
  return `${providerContext}\n${baseError}`;
}

export function createDiagnosticCommand(): string {
  return chalk.cyan('\nRun ' + chalk.bold('smith diagnose') + ' for system diagnostics');
}