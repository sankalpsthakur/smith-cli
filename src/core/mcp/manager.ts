import { ChildProcess, spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import yaml from 'js-yaml';
import { createLogger } from '../../util/logger.js';

const logger = createLogger();

export type McpTool = {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
};

export type McpConfig = {
  tools: McpTool[];
};

export type RunningMcp = {
  tool: McpTool;
  proc: ChildProcess;
};

export async function loadMcpConfigs(configDir: string): Promise<McpConfig> {
  try {
    const files = await fs.readdir(configDir);
    const configs: McpConfig[] = [];
    for (const file of files) {
      if (!file.endsWith('.json') && !file.endsWith('.yml') && !file.endsWith('.yaml')) continue;
      const content = await fs.readFile(resolve(configDir, file), 'utf8');
      const parsed = file.endsWith('.json') ? JSON.parse(content) : (yaml.load(content) as McpConfig);
      if (parsed?.tools?.length) configs.push(parsed);
    }
    return { tools: configs.flatMap((c) => c.tools) };
  } catch (err) {
    logger.warn({ err }, 'Failed to load MCP configs (continuing without MCP)');
    return { tools: [] };
  }
}

export async function startMcpTools(config: McpConfig): Promise<RunningMcp[]> {
  const running: RunningMcp[] = [];
  for (const tool of config.tools) {
    try {
      const proc = spawn(tool.command, tool.args ?? [], {
        env: { ...process.env, ...(tool.env ?? {}) },
        cwd: tool.cwd ?? process.cwd(),
        stdio: 'pipe',
      });
      wireLogs(proc, tool.name);
      running.push({ tool, proc });
      logger.info({ tool: tool.name, pid: proc.pid }, 'Started MCP tool');
    } catch (err) {
      logger.error({ err, tool }, 'Failed to start MCP tool');
    }
  }
  return running;
}

export function stopMcpTools(running: RunningMcp[]) {
  for (const r of running) {
    try {
      r.proc.kill('SIGTERM');
      logger.info({ tool: r.tool.name }, 'Stopped MCP tool');
    } catch (err) {
      logger.warn({ err, tool: r.tool.name }, 'Failed to stop MCP tool');
    }
  }
}

function wireLogs(proc: ChildProcess, name: string) {
  proc.stdout?.on('data', (d) => logger.info({ name }, d.toString().trim()));
  proc.stderr?.on('data', (d) => logger.error({ name }, d.toString().trim()));
}
