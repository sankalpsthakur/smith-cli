#!/usr/bin/env node

/**
 * Optimized Smith CLI entry point with lazy loading and performance improvements
 */

import { Command } from 'commander';
import { loadLogger, loadOpenAIProvider, loadUIComponents } from './util/lazy-loader.js';

// Lightweight initialization state
let errorHandler: any = null;
let logger: any = null;
let program: Command | null = null;
let isInitialized = false;

// Store cleanup functions
const cleanupFunctions: Array<() => void | Promise<void>> = [];

// Memoized configuration resolver
let configResolver: any = null;
let resolvedConfig: any = null;

// Get or create config resolver with memoization
async function getConfigResolver() {
  if (!configResolver) {
    const { ConfigResolver } = await import('./core/config/resolver.js');
    configResolver = new ConfigResolver({ verbose: false }); // Disable verbose logging for performance
  }
  return configResolver;
}

// Memoized config resolution
async function getResolvedConfig(overrides?: any) {
  if (!resolvedConfig || overrides) {
    const resolver = await getConfigResolver();
    resolvedConfig = await resolver.resolveConfig(overrides);
  }
  return resolvedConfig;
}

// Initialize everything lazily with minimal logging
async function initialize(): Promise<void> {
  if (isInitialized) return;
  isInitialized = true;

  // Load configuration silently
  try {
    await getResolvedConfig();
  } catch (error) {
    // Silent fail - continue with startup
  }

  // Create logger only when needed
  logger = await loadLogger();

  // Initialize error handler only for non-help/version commands
  const args = process.argv.slice(2);
  const isHelpOrVersion = args.some(arg => ['--version', '-V', '--help', '-h'].includes(arg));
  
  if (!isHelpOrVersion) {
    // Suppress Node.js warnings for clean interface
    const warningListener = () => {};
    try { process.removeAllListeners('warning'); } catch {}
    process.on('warning', warningListener);
    cleanupFunctions.push(() => process.removeListener('warning', warningListener));

    // Lazy load error handler
    const { GlobalErrorHandler } = await import('./core/errors/global-handler.js');
    errorHandler = new GlobalErrorHandler();
    errorHandler.initialize();
  }
}

// Create program with lazy loading
function createProgram(): Command {
  const DEFAULT_MODEL = process.env.SMITH_MODEL || process.env.DEFAULT_MODEL || 'gemini-2.0-flash';
  
  const prog = new Command();
  
  prog
    .name('smith')
    .description('Smith CLI: Production-grade AI orchestrator with specialized agents')
    .version('1.0.0')
    .argument('[query]', 'Direct query to execute')
    .option('--model <model>', 'Model to use', DEFAULT_MODEL)
    .option('--json', 'Output in JSON format')
    .option('--dangerously-skip-permissions', 'Skip all permission checks (WARNING: This bypasses all security validations)')
    .action(async (query, opts) => {
      // Show warning if dangerous mode is enabled
      if (opts.dangerouslySkipPermissions) {
        console.warn('⚠️  WARNING: Permission checks are disabled! This bypasses all security validations.');
      }
      
      if (!query) {
        // Lazy load interactive mode
        const { startInteractiveMode } = await import('./core/repl/interactive.js');
        await startInteractiveMode({
          model: opts.model,
          showTokens: true,
          showCosts: true,
          dangerouslySkipPermissions: opts.dangerouslySkipPermissions
        });
      } else {
        // Direct execution mode with lazy loading
        const { ora } = await loadUIComponents();
        const spinner = ora('Processing...').start();
        try {
          const providerConfig = await normalizeProvider(opts);
          const { createOpenAIClient } = await loadOpenAIProvider();
          const client = createOpenAIClient(providerConfig);
          
          // Use direct streaming with mode-aware system prompt
          const { ModeManager } = await import('./core/modes/manager.js');
          const { chatStream } = await import('./core/llm/openai.js');
          
          const modeManager = new ModeManager(); // Defaults to normal mode for CLI
          const systemPrompt = modeManager.getSystemPrompt();
          
          spinner.text = 'Generating response...';
          let result = '';
          
          for await (const chunk of chatStream({
            client,
            model: opts.model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: query }
            ],
            temperature: 0.3,
            dryRun: false
          })) {
            result += chunk;
          }
          spinner.stop();
          
          if (opts.json) {
            console.log(JSON.stringify({ 
              mode: modeManager.getCurrentMode(),
              response: result,
              timestamp: new Date().toISOString()
            }, null, 2));
          } else {
            console.log(result);
          }
        } catch (error) {
          spinner.fail('Execution failed');
          if (logger) logger.error({ err: error }, 'Execution error');
          process.exitCode = 1;
        }
      }
    });

  // Interactive chat command (alias)
  prog
    .command('chat')
    .description('Start interactive chat mode (default when no command given)')
    .option('--model <model>', 'Model to use', DEFAULT_MODEL)
    .option('--dangerously-skip-permissions', 'Skip all permission checks (WARNING: This bypasses all security validations)')
    .action(async (opts) => {
      // Show warning if dangerous mode is enabled
      if (opts.dangerouslySkipPermissions) {
        console.warn('⚠️  WARNING: Permission checks are disabled! This bypasses all security validations.');
      }
      
      const { startInteractiveMode } = await import('./core/repl/interactive.js');
      await startInteractiveMode({
        model: opts.model,
        showTokens: true,
        showCosts: true,
        dangerouslySkipPermissions: opts.dangerouslySkipPermissions
      });
    });

  // Run from file
  prog
    .command('run <file>')
    .description('Run commands from a file')
    .option('--model <model>', 'Model to use', DEFAULT_MODEL)
    .action(async (file, opts) => {
      const fs = await import('fs');
      const content = fs.readFileSync(file, 'utf-8');
      
      const providerConfig = await normalizeProvider(opts);
      const { createOpenAIClient } = await loadOpenAIProvider();
      const client = createOpenAIClient(providerConfig);
      
      // Use direct streaming with mode-aware system prompt
      const { ModeManager } = await import('./core/modes/manager.js');
      const { chatStream } = await import('./core/llm/openai.js');
      
      const modeManager = new ModeManager(); // Defaults to normal mode for CLI
      const systemPrompt = modeManager.getSystemPrompt();
      
      let result = '';
      for await (const chunk of chatStream({
        client,
        model: opts.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: content }
        ],
        temperature: 0.3,
        dryRun: false
      })) {
        result += chunk;
      }
      
      console.log(result);
    });

  // API server mode
  prog
    .command('serve')
    .description('Start HTTP API server')
    .option('--port <port>', 'Port to listen on', '3000')
    .option('--host <host>', 'Host to bind to', 'localhost')
    .action(async (opts) => {
      console.log(`Starting API server on ${opts.host}:${opts.port}`);
      // API implementation would go here
    });

  prog
    .command('plan')
    .description('Run Planning Mode to break down a task')
    .option('-p, --prompt <text>', 'Prompt for the planner')
    .option('--model <model>', 'Model name', DEFAULT_MODEL)
    .option('--base-url <url>', 'OpenAI-compatible base URL', process.env.OPENAI_BASE_URL)
    .option('--api-key <key>', 'API key', process.env.OPENAI_API_KEY)
    .option('--dry-run', 'Run without calling the LLM (mock responses)')
    .action(async (opts) => {
      const { ora } = await loadUIComponents();
      const spinner = ora('Planning...').start();
      try {
        const providerConfig = await normalizeProvider(opts);
        const { createOpenAIClient } = await loadOpenAIProvider();
        const client = opts.dryRun ? null : createOpenAIClient(providerConfig);
        
        const { runPlanningSession } = await import('./core/planning/planner.js');
        const plan = await runPlanningSession({
          client,
          model: opts.model,
          prompt: opts.prompt,
          dryRun: !!opts.dryRun,
        });
        spinner.succeed('Plan generated');
        if (logger) logger.info({ plan }, 'Planning results');
        console.log(JSON.stringify(plan, null, 2));
      } catch (error) {
        spinner.fail('Planning failed');
        if (logger) logger.error({ err: error }, 'Planning error');
        process.exitCode = 1;
      }
    });

  prog
    .command('agents')
    .description('Run a sub-agents orchestration session')
    .option('-p, --prompt <text>', 'High-level goal prompt')
    .option('--model <model>', 'Model name', DEFAULT_MODEL)
    .option('--base-url <url>', 'OpenAI-compatible base URL', process.env.OPENAI_BASE_URL)
    .option('--api-key <key>', 'API key', process.env.OPENAI_API_KEY)
    .option('--dry-run', 'Run without calling the LLM (mock responses)')
    .action(async (opts) => {
      const { ora } = await loadUIComponents();
      const spinner = ora('Orchestrating sub-agents...').start();
      try {
        const providerConfig = await normalizeProvider(opts);
        const { createOpenAIClient } = await loadOpenAIProvider();
        const client = opts.dryRun ? null : createOpenAIClient(providerConfig);
        
        // Use direct streaming with mode-aware system prompt
        const { ModeManager } = await import('./core/modes/manager.js');
        const { chatStream } = await import('./core/llm/openai.js');
        
        const modeManager = new ModeManager(); // Defaults to normal mode for CLI
        const systemPrompt = modeManager.getSystemPrompt();
        
        spinner.text = 'Generating response...';
        let result = '';
        
        for await (const chunk of chatStream({
          client,
          model: opts.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: opts.prompt || 'Please help me with my task.' }
          ],
          temperature: 0.3,
          dryRun: !!opts.dryRun
        })) {
          result += chunk;
        }
        
        spinner.succeed('Response generated');
        if (logger) logger.info({ result }, 'Response results');
        console.log(JSON.stringify({
          mode: modeManager.getCurrentMode(),
          response: result,
          timestamp: new Date().toISOString()
        }, null, 2));
      } catch (error) {
        spinner.fail('Sub-agents failed');
        if (logger) logger.error({ err: error }, 'Sub-agents error');
        process.exitCode = 1;
      }
    });

  prog
    .command('diagnose')
    .description('Run diagnostics for providers and configuration')
    .action(async () => {
      try {
        const { diagnoseProviders } = await import('./core/diagnose/diagnose.js');
        const res = await diagnoseProviders();
        console.log(JSON.stringify(res, null, 2));
      } catch (error) {
        if (logger) logger.error({ err: error }, 'Diagnose error');
        process.exitCode = 1;
      }
    });

  // Configuration management commands with lazy loading
  const configCmd = prog
    .command('config')
    .description('Manage Smith CLI configuration');

  configCmd
    .command('init')
    .description('Initialize Smith configuration')
    .option('--global', 'Create global configuration in ~/.smith/')
    .option('--api-key <key>', 'API key to configure')
    .option('--provider <provider>', 'Provider type (openai, google, gemini)', 'google')
    .option('--model <model>', 'Default model', 'gemini-2.0-flash')
    .option('--force', 'Overwrite existing configuration')
    .action(async (opts) => {
      try {
        const { initConfig } = await import('./core/config/commands.js');
        const configDir = await initConfig({
          global: opts.global,
          apiKey: opts.apiKey,
          provider: opts.provider,
          model: opts.model,
          force: opts.force
        });
        console.log(`✅ Configuration initialized in: ${configDir}`);
        
        if (!opts.apiKey) {
          console.log('\n📝 Next steps:');
          console.log('1. Edit the .env file to add your API key');
          console.log('2. Run `smith config check` to verify your configuration');
        }
      } catch (error) {
        console.error(`❌ Failed to initialize configuration: ${error.message}`);
        process.exitCode = 1;
      }
    });

  configCmd
    .command('check')
    .description('Check current configuration')
    .action(async () => {
      try {
        const { showConfig } = await import('./core/config/commands.js');
        await showConfig();
      } catch (error) {
        console.error(`❌ Failed to check configuration: ${error.message}`);
        process.exitCode = 1;
      }
    });

  configCmd
    .command('doctor')
    .description('Diagnose configuration issues')
    .action(async () => {
      try {
        const { doctorConfig } = await import('./core/config/commands.js');
        const { issues, suggestions, status } = await doctorConfig();
        
        console.log(`Smith CLI Configuration Doctor\n`);
        
        if (status === 'healthy') {
          console.log('✅ Configuration is healthy');
        } else {
          console.log(`${status === 'error' ? '❌' : '⚠️'} Configuration issues found:\n`);
          
          for (const issue of issues) {
            console.log(`  • ${issue}`);
          }
          
          if (suggestions.length > 0) {
            console.log('\n💡 Suggestions:');
            for (const suggestion of suggestions) {
              console.log(`  • ${suggestion}`);
            }
          }
        }
        
        if (status === 'error') {
          process.exitCode = 1;
        }
      } catch (error) {
        console.error(`❌ Failed to run configuration doctor: ${error.message}`);
        process.exitCode = 1;
      }
    });

  prog
    .command('session')
    .description('Interactive planning/execution with Shift+Tab toggle and MCP activation in execution mode')
    .option('-p, --prompt <text>', 'High-level goal prompt')
    .option('--model <model>', 'Model name', DEFAULT_MODEL)
    .option('--base-url <url>', 'OpenAI-compatible base URL', process.env.OPENAI_BASE_URL)
    .option('--api-key <key>', 'API key', process.env.OPENAI_API_KEY)
    .option('--dry-run', 'Run without calling the LLM (mock responses)')
    .option('--mcp-config-dir <path>', 'Directory with MCP configs', process.env.MCP_CONFIG_DIR || '.claude/mcp/configs')
    .option('--auto', 'Auto-advance from planning to execution (no keypress)')
    .option('--auto-delay <ms>', 'Delay before auto-advance (ms)', (v)=>Number(v), 300)
    .option('--dangerously-skip-permissions', 'Skip all permission checks (WARNING: This bypasses all security validations)')
    .action(async (opts) => {
      try {
        // Show warning if dangerous mode is enabled
        if (opts.dangerouslySkipPermissions) {
          console.warn('⚠️  WARNING: Permission checks are disabled! This bypasses all security validations.');
        }
        
        const providerConfig = await normalizeProvider(opts);
        const { createOpenAIClient } = await loadOpenAIProvider();
        const client = opts.dryRun ? null : createOpenAIClient(providerConfig);
        
        const { runInteractiveSession } = await import('./core/session/session.js');
        await runInteractiveSession({
          client,
          model: opts.model,
          prompt: opts.prompt,
          dryRun: !!opts.dryRun,
          mcpConfigDir: opts.mcpConfigDir,
          autoAdvance: !!opts.auto,
          autoDelayMs: opts.autoDelay,
          dangerouslySkipPermissions: opts.dangerouslySkipPermissions,
        });
      } catch (error) {
        if (logger) logger.error({ err: error }, 'Session error');
        process.exitCode = 1;
      }
    });

  return prog;
}

// Cleanup function to remove all event listeners
async function cleanup(): Promise<void> {
  // Run all cleanup functions
  for (const fn of cleanupFunctions) {
    try {
      await fn();
    } catch (error) {
      // Ignore cleanup errors
    }
  }

  // Clean up error handler using its destroy method
  if (errorHandler) {
    errorHandler.destroy();
  }

  // Clear any remaining listeners
  process.removeAllListeners('warning');
  
  // Reset initialization flag
  isInitialized = false;
  errorHandler = null;
  logger = null;
  program = null;
  cleanupFunctions.length = 0;
}

// Export async function to run the CLI
export async function run(args: string[]): Promise<void> {
  try {
    // Initialize everything
    await initialize();
    
    // Create program
    if (!program) {
      program = createProgram();
    }
    
    // Override process.argv for commander
    process.argv = ['node', 'smith', ...args];
    
    // Parse and execute using parseAsync for proper async handling
    await program.parseAsync(process.argv);
    
  } finally {
    // Always cleanup to ensure process exits
    await cleanup();
    
    // Force exit after a short delay to ensure all output is flushed
    setTimeout(() => {
      process.exit(process.exitCode || 0);
    }, 100);
  }
}

// Memoized provider normalization
const providerCache = new Map<string, any>();

async function normalizeProvider(opts: any): Promise<any> {
  const cacheKey = JSON.stringify({
    model: opts.model,
    apiKey: opts.apiKey,
    baseUrl: opts.baseUrl
  });
  
  if (providerCache.has(cacheKey)) {
    return providerCache.get(cacheKey);
  }
  
  const config = await getResolvedConfig({
    model: opts.model,
    apiKey: opts.apiKey,
    baseUrl: opts.baseUrl
  });
  
  // Validate configuration
  const configResolver = await getConfigResolver();
  const validation = configResolver.validateConfig(config);
  if (!validation.valid) {
    const errors = validation.errors.join('\n  ');
    throw new Error(`Configuration error:\n  ${errors}\n\nRun 'smith config doctor' for help.`);
  }
  
  const result = {
    apiKey: config.apiKey || '',
    baseURL: config.baseURL
  };
  
  providerCache.set(cacheKey, result);
  return result;
}