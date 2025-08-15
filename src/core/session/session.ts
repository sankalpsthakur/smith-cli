import OpenAI from 'openai';
import ora from 'ora';
import { runPlanningSession } from '../planning/planner.js';
import { runSubAgents } from '../agents/orchestrator.js';
import { loadMcpConfigs, startMcpTools, stopMcpTools } from '../mcp/manager.js';
import { loadSmithConfig } from '../config/config.js';
import { ProviderRouter } from '../providers/router.js';
import { runCritic } from '../critic/critic.js';
import { aggregateConfidence } from '../confidence/score.js';
import { EventBus } from '../hooks/bus.js';
// import { render } from 'ink';
// import React from 'react';
// import { SessionApp } from '../../ui/SessionApp.js';

export async function runInteractiveSession(params: {
  client: OpenAI | null;
  model: string;
  prompt?: string;
  dryRun?: boolean;
  mcpConfigDir?: string;
  autoAdvance?: boolean;
  autoDelayMs?: number;
}) {
  const sessionId = Math.random().toString(36).slice(2, 10);
  const cfg = await loadSmithConfig();
  const router = new ProviderRouter(cfg);
  const bus = new EventBus();
  await bus.emit({ type: 'session:start', sessionId, goal: params.prompt });
  // Phase 1: Planning (no MCP tools active; read-only mode)
  let mode: 'plan' | 'execute' = 'plan';
  const plan = await runPlanningSession({
    client: params.client,
    model: params.model,
    prompt: params.prompt,
    dryRun: params.dryRun,
  });
  let streamingLines: string[] = [];
  // const ui = render(
  //   React.createElement(SessionApp, {
  //     plan,
  //     onAdvance: () => {},
  //     streamingLines,
  //     mode: 'plan',
  //   })
  // );
  process.stdout.write('');
  await bus.emit({ type: 'plan:updated', sessionId });

  // Critic gate on plan
  const critic = await runCritic({
    router,
    model: params.model,
    target: { kind: 'plan', content: JSON.stringify(plan) },
    dryRun: params.dryRun,
  });
  const confidence = aggregateConfidence({ critic });
  process.stdout.write(`\n--- CRITIC ---\n${JSON.stringify({ critic, confidence }, null, 2)}\n`);
  await bus.emit({ type: 'critic:scored', sessionId, scope: 'plan', score: critic.overall });

  // Toggling to execution
  if (params.autoAdvance) {
    const delay = params.autoDelayMs ?? 300;
    await new Promise((r) => setTimeout(r, delay));
  } else {
    await new Promise<void>((resolve) => {
      // ui.rerender(
      //   React.createElement(SessionApp, {
      //     plan,
      //     onAdvance: resolve,
      //     streamingLines,
      //     mode: 'plan',
      //   })
      // );
      resolve();
    });
  }
  mode = 'execute';
  // ui.rerender(
  //   React.createElement(SessionApp, {
  //     plan,
  //     onAdvance: () => {},
  //     streamingLines,
  //     mode: 'execute',
  //   })
  // );

  // Phase 2: Execution (activate MCP tools now)
  const spinner = ora('Activating MCP tools for execution...').start();
  const configDir = params.mcpConfigDir || process.env.MCP_CONFIG_DIR || '.claude/mcp/configs';
  const config = await loadMcpConfigs(configDir);
  const running = await startMcpTools(config);
  spinner.succeed(`MCP tools active: ${running.length}`);
  try {
    // Stream a summary via provider router if available (mock when dry-run)
    const provider = router.get();
    const model = router.getDefaultModel(params.model);
    await provider?.stream?.({
      model,
      messages: [
        { role: 'system', content: 'You are Smith executor. Narrate progress succinctly.' },
        { role: 'user', content: `Execute the plan: ${plan.goal}. Provide a streamed status.` },
      ],
      onToken: (t) => {
        streamingLines.push(t);
        // ui.rerender(
        //   React.createElement(SessionApp, {
        //     plan,
        //     onAdvance: () => {},
        //     streamingLines,
        //     mode: 'execute',
        //   })
        // );
      },
    });
  } finally {
    stopMcpTools(running);
    await bus.emit({ type: 'session:end', sessionId, success: true });
    // ui.unmount();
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
