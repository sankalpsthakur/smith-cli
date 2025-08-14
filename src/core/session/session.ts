import OpenAI from 'openai';
import ora from 'ora';
import { runPlanningSession } from '../planning/planner.js';
import { runSubAgents } from '../agents/orchestrator.js';
import { loadMcpConfigs, startMcpTools, stopMcpTools } from '../mcp/manager.js';

export async function runInteractiveSession(params: {
  client: OpenAI | null;
  model: string;
  prompt?: string;
  dryRun?: boolean;
  mcpConfigDir?: string;
  autoAdvance?: boolean;
  autoDelayMs?: number;
}) {
  // Phase 1: Planning (no MCP tools active; read-only mode)
  let mode: 'plan' | 'execute' = 'plan';
  const plan = await runPlanningSession({
    client: params.client,
    model: params.model,
    prompt: params.prompt,
    dryRun: params.dryRun,
  });
  process.stdout.write(`\n--- PLAN ---\n${JSON.stringify(plan, null, 2)}\n`);

  // Toggling to execution
  if (params.autoAdvance) {
    const delay = params.autoDelayMs ?? 300;
    await new Promise((r) => setTimeout(r, delay));
  } else {
    process.stdout.write('\nPress Shift+Tab to switch to execution...\n');
    await waitForShiftTab();
  }
  mode = 'execute';

  // Phase 2: Execution (activate MCP tools now)
  const spinner = ora('Activating MCP tools for execution...').start();
  const configDir = params.mcpConfigDir || process.env.MCP_CONFIG_DIR || '.claude/mcp/configs';
  const config = await loadMcpConfigs(configDir);
  const running = await startMcpTools(config);
  spinner.succeed(`MCP tools active: ${running.length}`);
  try {
    const result = await runSubAgents({
      client: params.client,
      model: params.model,
      prompt: plan.goal,
      dryRun: params.dryRun,
    });
    process.stdout.write(`\n--- EXECUTION RESULT ---\n${JSON.stringify(result, null, 2)}\n`);
  } finally {
    stopMcpTools(running);
  }
}

function waitForShiftTab(): Promise<void> {
  return new Promise((resolve) => {
    const onData = (chunk: Buffer) => {
      // Detect Shift+Tab escape sequence: ESC [ Z
      const s = chunk.toString('utf8');
      if (s.includes('\u001b[Z')) {
        process.stdin.off('data', onData);
        process.stdin.setRawMode?.(false);
        process.stdin.pause();
        resolve();
      }
    };
    process.stdin.resume();
    process.stdin.setRawMode?.(true);
    process.stdin.on('data', onData);
  });
}
