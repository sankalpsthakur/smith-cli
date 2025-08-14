import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';

export type ProviderConfig = {
  id: string;
  kind: 'openai-compatible';
  apiKeyEnv?: string;
  apiKey?: string;
  baseURL?: string;
  model?: string;
  headers?: Record<string, string>;
};

export type SmithConfig = {
  providers?: ProviderConfig[];
  defaults?: {
    providerId?: string;
    model?: string;
  };
  hooks?: {
    plugins?: string[];
  };
  mcp?: {
    configDir?: string;
  };
};

export async function loadSmithConfig(cwd: string = process.cwd()): Promise<SmithConfig> {
  const candidates = [
    path.join(cwd, 'smith.config.json'),
    path.join(cwd, 'smith.config.yaml'),
    path.join(cwd, 'smith.config.yml'),
  ];
  for (const file of candidates) {
    try {
      const content = await fs.readFile(file, 'utf8');
      const parsed = file.endsWith('.json') ? JSON.parse(content) : (yaml.load(content) as SmithConfig);
      return parsed ?? {};
    } catch (err: any) {
      if (err?.code !== 'ENOENT') {
        // Ignore parse errors for now; return empty config
        return {};
      }
    }
  }
  return {};
}
