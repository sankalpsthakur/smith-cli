#!/usr/bin/env node
import { Command } from 'commander';
import * as dotenv from 'dotenv';
import ora from 'ora';
import { createLogger } from './util/logger.js';
import { runPlanningSession } from './core/planning/planner.js';
import { runSubAgents } from './core/agents/orchestrator.js';
import { runInteractiveSession } from './core/session/session.js';
import { createOpenAIClient, OpenAIProviderOptions } from './core/llm/openai.js';
import { diagnoseProviders } from './core/diagnose/diagnose.js';

dotenv.config();

const program = new Command();
const logger = createLogger();

program
  .name('smith')
  .description('Smith CLI: planning, sub-agents, and OpenAI-compatible LLMs')
  .version('0.1.0');

program
  .command('plan')
  .description('Run Planning Mode to break down a task')
  .option('-p, --prompt <text>', 'Prompt for the planner')
  .option('--model <model>', 'Model name', process.env.OPENAI_MODEL || 'gpt-4o-mini')
  .option('--base-url <url>', 'OpenAI-compatible base URL', process.env.OPENAI_BASE_URL)
  .option('--api-key <key>', 'API key', process.env.OPENAI_API_KEY)
  .option('--dry-run', 'Run without calling the LLM (mock responses)')
  .action(async (opts) => {
    const spinner = ora('Planning...').start();
    try {
      const client = opts.dryRun ? null : createOpenAIClient(normalizeProvider(opts));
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

program
  .command('agents')
  .description('Run a sub-agents orchestration session')
  .option('-p, --prompt <text>', 'High-level goal prompt')
  .option('--model <model>', 'Model name', process.env.OPENAI_MODEL || 'gpt-4o-mini')
  .option('--base-url <url>', 'OpenAI-compatible base URL', process.env.OPENAI_BASE_URL)
  .option('--api-key <key>', 'API key', process.env.OPENAI_API_KEY)
  .option('--dry-run', 'Run without calling the LLM (mock responses)')
  .action(async (opts) => {
    const spinner = ora('Orchestrating sub-agents...').start();
    try {
      const client = opts.dryRun ? null : createOpenAIClient(normalizeProvider(opts));
      const result = await runSubAgents({
        client,
        model: opts.model,
        prompt: opts.prompt,
        dryRun: !!opts.dryRun,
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

program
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

program
  .command('session')
  .description('Interactive planning/execution with Shift+Tab toggle and MCP activation in execution mode')
  .option('-p, --prompt <text>', 'High-level goal prompt')
  .option('--model <model>', 'Model name', process.env.OPENAI_MODEL || 'gpt-4o-mini')
  .option('--base-url <url>', 'OpenAI-compatible base URL', process.env.OPENAI_BASE_URL)
  .option('--api-key <key>', 'API key', process.env.OPENAI_API_KEY)
  .option('--dry-run', 'Run without calling the LLM (mock responses)')
  .option('--mcp-config-dir <path>', 'Directory with MCP configs', process.env.MCP_CONFIG_DIR || '.claude/mcp/configs')
  .option('--auto', 'Auto-advance from planning to execution (no keypress)')
  .option('--auto-delay <ms>', 'Delay before auto-advance (ms)', (v)=>Number(v), 300)
  .action(async (opts) => {
    try {
      const client = opts.dryRun ? null : createOpenAIClient(normalizeProvider(opts));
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

program.parseAsync(process.argv);

function normalizeProvider(opts: any): OpenAIProviderOptions {
  return {
    apiKey: opts.apiKey || process.env.OPENAI_API_KEY || '',
    baseURL: opts.baseUrl || process.env.OPENAI_BASE_URL,
  };
}
