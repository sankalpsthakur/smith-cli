#!/usr/bin/env node

console.error('[INDEX] Module loading started');

import { Command } from 'commander';
import path from 'node:path';
import fs from 'node:fs';

console.error('[INDEX] Basic imports complete');
import { createLogger } from './util/logger.js';
import { runPlanningSession } from './core/planning/planner.js';
import { runSubAgents } from './core/agents/orchestrator.js';
import { runInteractiveSession } from './core/session/session.js';
import { createOpenAIClient, OpenAIProviderOptions } from './core/llm/openai.js';
import { diagnoseProviders } from './core/diagnose/diagnose.js';
import { startInteractiveMode } from './core/repl/interactive.js';
import { GlobalErrorHandler } from './core/errors/global-handler.js';
import { ConfigResolver } from './core/config/resolver.js';
import { initConfig, checkConfig, doctorConfig, showConfig } from './core/config/commands.js';

// Defer all initialization to inside run() function
let errorHandler: GlobalErrorHandler | null = null;
let logger: any = null;
let program: Command | null = null;
let isInitialized = false;

// Store cleanup functions
const cleanupFunctions: Array<() => void | Promise<void>> = [];

// Initialize everything lazily
async function initialize(): Promise<void> {
  console.error('[INIT] initialize() called');
  if (isInitialized) {
    console.error('[INIT] Already initialized, returning');
    return;
  }
  isInitialized = true;

  // Load configuration using the new resolver
  console.error('[INIT] Loading configuration...');
  try {
    const configResolver = new ConfigResolver({ verbose: true });
    await configResolver.resolveConfig(); // This loads environment files and normalizes variables
    console.error('[INIT] Configuration loaded successfully');
  } catch (error) {
    console.error('[INIT] Configuration loading failed:', error);
    // Continue with startup but log the error
  }

  // Create logger
  logger = createLogger();

  // Initialize error handler only for non-help/version commands
  const args = process.argv.slice(2);
  const isHelpOrVersion = args.some(arg => ['--version', '-V', '--help', '-h'].includes(arg));
  
  if (!isHelpOrVersion) {
    // Suppress Node.js warnings for clean interface
    const warningListener = () => {};
    try { process.removeAllListeners('warning'); } catch {}
    process.on('warning', warningListener);
    cleanupFunctions.push(() => process.removeListener('warning', warningListener));

    // Initialize error handler
    console.error('[INIT] Creating error handler...');
    errorHandler = new GlobalErrorHandler();
    errorHandler.initialize();
    console.error('[INIT] Error handler initialized');
  }
  console.error('[INIT] initialize() complete');
}

// Create program lazily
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
    .action(async (query, opts) => {
    
    if (!query) {
      // No query provided - start interactive mode (like claude/qwen/gemini)
      await startInteractiveMode({
        model: opts.model,
        showTokens: true,
        showCosts: true
      });
    } else {
      // Direct execution mode
      const { default: ora } = await import('ora');
      const spinner = ora('Processing...').start();
      try {
        // Use smart client that auto-detects provider
        const providerConfig = await normalizeProvider(opts);
        const client = createOpenAIClient(providerConfig);
        const result = await runSubAgents({
          client,
          model: opts.model,
          prompt: query,
          dryRun: false,
          progressCallback: (agent, turn, totalTurns) => {
            spinner.text = `Processing: ${agent} (Round ${turn}/${totalTurns})`;
          }
        });
        spinner.stop();
        
        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(result);
        }
      } catch (error) {
        spinner.fail('Execution failed');
        logger.error({ err: error }, 'Execution error');
        process.exitCode = 1;
      }
    }
  });

  // Interactive chat command (alias)
  prog
    .command('chat')
    .description('Start interactive chat mode (default when no command given)')
    .option('--model <model>', 'Model to use', DEFAULT_MODEL)
    .action(async (opts) => {
    await startInteractiveMode({
      model: opts.model,
      showTokens: true,
      showCosts: true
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
    const client = createOpenAIClient(providerConfig);
    const result = await runSubAgents({
      client,
      model: opts.model,
      prompt: content,
      dryRun: false,
    });
    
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
    const { default: ora } = await import('ora');
    const spinner = ora('Planning...').start();
    try {
      const providerConfig = await normalizeProvider(opts);
      const client = opts.dryRun ? null : createOpenAIClient(providerConfig);
      const plan = await runPlanningSession({
        client,
        model: opts.model,
        prompt: opts.prompt,
        dryRun: !!opts.dryRun,
      });
      spinner.succeed('Plan generated');
      logger.info({ plan }, 'Planning results');
      console.log(JSON.stringify(plan, null, 2));
    } catch (error) {
      spinner.fail('Planning failed');
      logger.error({ err: error }, 'Planning error');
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
    const { default: ora } = await import('ora');
    const spinner = ora('Orchestrating sub-agents...').start();
    try {
      const providerConfig = await normalizeProvider(opts);
      const client = opts.dryRun ? null : createOpenAIClient(providerConfig);
      const result = await runSubAgents({
        client,
        model: opts.model,
        prompt: opts.prompt,
        dryRun: !!opts.dryRun,
        progressCallback: (agent, turn, totalTurns) => {
          spinner.text = `${agent} thinking... (Round ${turn}/${totalTurns})`;
        }
      });
      spinner.succeed('Sub-agents run complete');
      logger.info({ result }, 'Sub-agents results');
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      spinner.fail('Sub-agents failed');
      logger.error({ err: error }, 'Sub-agents error');
      process.exitCode = 1;
    }
  });

  prog
    .command('diagnose')
  .description('Run diagnostics for providers and configuration')
  .action(async () => {
    try {
      const res = await diagnoseProviders();
      console.log(JSON.stringify(res, null, 2));
    } catch (error) {
      logger.error({ err: error }, 'Diagnose error');
      process.exitCode = 1;
    }
  });

  // Configuration management commands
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
  .action(async (opts) => {
    try {
      const providerConfig = await normalizeProvider(opts);
      const client = opts.dryRun ? null : createOpenAIClient(providerConfig);
      await runInteractiveSession({
        client,
        model: opts.model,
        prompt: opts.prompt,
        dryRun: !!opts.dryRun,
        mcpConfigDir: opts.mcpConfigDir,
        autoAdvance: !!opts.auto,
        autoDelayMs: opts.autoDelay,
      });
    } catch (error) {
      logger.error({ err: error }, 'Session error');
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

// Export for testing and external use
// Note: Provider system exports removed temporarily while debugging

// Export async function to run the CLI
export async function run(args: string[]): Promise<void> {
  console.error('[RUN] Function started with args:', args);
  try {
    // Initialize everything
    console.error('[RUN] Calling initialize()...');
    await initialize();
    console.error('[RUN] Initialize complete');
    
    // Create program
    if (!program) {
      console.error('[RUN] Creating program...');
      program = createProgram();
      console.error('[RUN] Program created');
    }
    
    // Override process.argv for commander
    process.argv = ['node', 'smith', ...args];
    console.error('[RUN] process.argv set to:', process.argv);
    
    // Parse and execute using parseAsync for proper async handling
    console.error('[RUN] Calling parseAsync...');
    await program.parseAsync(process.argv);
    console.error('[RUN] parseAsync completed');
    
  } finally {
    // Always cleanup to ensure process exits
    await cleanup();
    
    // Force exit after a short delay to ensure all output is flushed
    setTimeout(() => {
      process.exit(process.exitCode || 0);
    }, 100);
  }
}

async function normalizeProvider(opts: any): Promise<OpenAIProviderOptions> {
  const configResolver = new ConfigResolver();
  const config = await configResolver.resolveConfig({
    model: opts.model,
    apiKey: opts.apiKey,
    baseUrl: opts.baseUrl
  });
  
  // Validate configuration
  const validation = configResolver.validateConfig(config);
  if (!validation.valid) {
    const errors = validation.errors.join('\n  ');
    throw new Error(`Configuration error:\n  ${errors}\n\nRun 'smith config doctor' for help.`);
  }
  
  return {
    apiKey: config.apiKey || '',
    baseURL: config.baseURL
  };
}

console.error('[INDEX] Module loading complete');
