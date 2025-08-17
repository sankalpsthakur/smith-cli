import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ConfigResolver } from './resolver.js';

export interface InitConfigOptions {
  global?: boolean;
  apiKey?: string;
  provider?: 'openai' | 'google' | 'gemini';
  model?: string;
  force?: boolean;
}

export async function initConfig(options: InitConfigOptions = {}): Promise<string> {
  const configDir = options.global 
    ? path.join(os.homedir(), '.smith')
    : process.cwd();
    
  const envPath = path.join(configDir, '.env');
  const configPath = path.join(configDir, 'smith.config.json');
  
  // Create directory if it doesn't exist (for global config)
  if (options.global) {
    try {
      await fs.mkdir(configDir, { recursive: true });
    } catch (error) {
      throw new Error(`Failed to create config directory: ${error}`);
    }
  }
  
  // Check if config already exists
  const envExists = await fileExists(envPath);
  const configExists = await fileExists(configPath);
  
  if ((envExists || configExists) && !options.force) {
    throw new Error(
      `Configuration already exists in ${configDir}. Use --force to overwrite.`
    );
  }
  
  // Create .env file
  let envContent = '';
  
  if (options.apiKey) {
    if (options.provider === 'google' || options.provider === 'gemini') {
      envContent += `GOOGLE_API_KEY=${options.apiKey}\n`;
    } else {
      envContent += `OPENAI_API_KEY=${options.apiKey}\n`;
    }
  } else {
    // Create template
    envContent += `# Smith CLI Configuration\n`;
    envContent += `# Uncomment and set your API key:\n`;
    envContent += `\n`;
    envContent += `# For Google/Gemini models:\n`;
    envContent += `# GOOGLE_API_KEY=your_google_api_key_here\n`;
    envContent += `\n`;
    envContent += `# For OpenAI models:\n`;
    envContent += `# OPENAI_API_KEY=your_openai_api_key_here\n`;
    envContent += `\n`;
    envContent += `# Optional: Set default model\n`;
    envContent += `# SMITH_MODEL=${options.model || 'gemini-2.0-flash'}\n`;
  }
  
  await fs.writeFile(envPath, envContent);
  
  // Create smith.config.json
  const config = {
    defaults: {
      model: options.model || 'gemini-2.0-flash'
    },
    providers: []
  };
  
  await fs.writeFile(configPath, JSON.stringify(config, null, 2));
  
  return configDir;
}

export async function checkConfig(): Promise<{
  config: any;
  validation: { valid: boolean; errors: string[] };
  diagnostics: any;
}> {
  const resolver = new ConfigResolver({ verbose: true });
  
  const config = await resolver.resolveConfig();
  const validation = resolver.validateConfig(config);
  const diagnostics = resolver.getDiagnostics();
  
  return {
    config,
    validation,
    diagnostics
  };
}

export async function doctorConfig(): Promise<{
  issues: string[];
  suggestions: string[];
  status: 'healthy' | 'warning' | 'error';
}> {
  const issues: string[] = [];
  const suggestions: string[] = [];
  
  const { config, validation, diagnostics } = await checkConfig();
  
  // Check for common issues
  if (!validation.valid) {
    issues.push(...validation.errors);
  }
  
  if (diagnostics.envFiles.length === 0) {
    issues.push('No .env files found in search paths');
    suggestions.push('Run `smith config init` to create a configuration file');
  }
  
  if (!config.apiKey) {
    issues.push('No API key configured');
    suggestions.push('Set GOOGLE_API_KEY or OPENAI_API_KEY environment variable');
    suggestions.push('Or run `smith config init --api-key YOUR_KEY`');
  }
  
  // Check if multiple .env files exist (might cause confusion)
  if (diagnostics.envFiles.length > 1) {
    issues.push(`Multiple .env files found: ${diagnostics.envFiles.join(', ')}`);
    suggestions.push('Consider consolidating to a single .env file');
  }
  
  // Check for common misconfigurations
  if (config.model?.toLowerCase().includes('gemini') && !process.env.GOOGLE_API_KEY) {
    issues.push('Using Gemini model but GOOGLE_API_KEY not set');
    suggestions.push('Set GOOGLE_API_KEY for Gemini models');
  }
  
  if (config.model?.toLowerCase().includes('gpt') && !process.env.OPENAI_API_KEY) {
    issues.push('Using GPT model but OPENAI_API_KEY not set');
    suggestions.push('Set OPENAI_API_KEY for GPT models');
  }
  
  // Determine overall status
  let status: 'healthy' | 'warning' | 'error' = 'healthy';
  if (issues.length > 0) {
    status = validation.valid ? 'warning' : 'error';
  }
  
  return {
    issues,
    suggestions,
    status
  };
}

export async function showConfig(): Promise<void> {
  const { config, validation, diagnostics } = await checkConfig();
  
  console.log('Smith CLI Configuration\n');
  
  // Show resolved configuration
  console.log('Resolved Configuration:');
  console.log(`  Model: ${config.model || 'not set'}`);
  console.log(`  API Key: ${config.apiKey ? '[REDACTED]' : 'not set'}`);
  console.log(`  Base URL: ${config.baseURL || 'default'}`);
  console.log();
  
  // Show configuration sources
  console.log('Configuration Sources:');
  for (const source of config.sources) {
    console.log(`  - ${source.description}`);
  }
  console.log();
  
  // Show search paths
  console.log('Search Paths:');
  for (const searchPath of diagnostics.searchPaths) {
    console.log(`  - ${searchPath}`);
  }
  console.log();
  
  // Show found files
  if (diagnostics.envFiles.length > 0) {
    console.log('Found .env files:');
    for (const envFile of diagnostics.envFiles) {
      console.log(`  - ${envFile}`);
    }
    console.log();
  }
  
  if (diagnostics.configFiles.length > 0) {
    console.log('Found config files:');
    for (const configFile of diagnostics.configFiles) {
      console.log(`  - ${configFile}`);
    }
    console.log();
  }
  
  // Show validation results
  if (!validation.valid) {
    console.log('Validation Errors:');
    for (const error of validation.errors) {
      console.log(`  ❌ ${error}`);
    }
  } else {
    console.log('✅ Configuration is valid');
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}