/**
 * Unified Configuration Management System
 * Single source of truth for all environment variables, config files, and defaults
 * Eliminates duplicate environment variable parsing across the codebase
 */

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import * as dotenv from 'dotenv';
import yaml from 'js-yaml';

// ===== UNIFIED CONFIGURATION TYPES =====

export interface ProviderConfig {
  id: string;
  kind: 'openai-compatible';
  apiKeyEnv?: string;
  apiKey?: string;
  baseURL?: string;
  model?: string;
  headers?: Record<string, string>;
}

export interface SmithConfig {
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
}

export interface LoggingConfig {
  level: 'debug' | 'info' | 'warn' | 'error';
  format: 'json' | 'pretty';
  file?: string;
}

export interface ToolConfig {
  maxConcurrency: number;
  defaultTimeout: number;
  retryAttempts: number;
  enableParallelExecution: boolean;
}

export interface UnifiedConfig {
  // Core API Configuration
  apiKey?: string;
  baseURL?: string;
  model?: string;
  provider?: string;
  
  // Smith Configuration
  smithConfig: SmithConfig;
  
  // Environment Detection
  isProduction: boolean;
  isDevelopment: boolean;
  isTest: boolean;
  
  // Logging Configuration
  logging: LoggingConfig;
  
  // Tool Configuration
  tools: ToolConfig;
  
  // Path Configuration
  homeDir: string;
  configDir: string;
  cacheDir: string;
  dataDir: string;
  
  // Debug Configuration
  debug: boolean;
  verbose: boolean;
  
  // Configuration Sources (for debugging)
  sources: Array<{
    type: 'env' | 'file' | 'default' | 'cli';
    path?: string;
    description: string;
  }>;
}

export interface ConfigResolutionOptions {
  // CLI overrides
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  provider?: string;
  verbose?: boolean;
  debug?: boolean;
  
  // Search options
  cwd?: string;
  configPath?: string;
  
  // Environment
  env?: Record<string, string>;
}

// ===== ENVIRONMENT VARIABLE MAPPINGS =====

const ENV_MAPPINGS = {
  // API Keys
  apiKeys: [
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY', 
    'GOOGLE_API_KEY',
    'google_api_key', // Support lowercase
    'GEMINI_API_KEY',
    'gemini_api_key',
    'XAI_API_KEY',
    'GROK_API_KEY',
    'AZURE_OPENAI_API_KEY'
  ],
  
  // Base URLs
  baseUrls: [
    'OPENAI_BASE_URL',
    'ANTHROPIC_BASE_URL',
    'GOOGLE_BASE_URL',
    'GEMINI_BASE_URL',
    'XAI_BASE_URL',
    'GROK_BASE_URL',
    'AZURE_OPENAI_BASE_URL'
  ],
  
  // Models
  models: [
    'SMITH_MODEL',
    'DEFAULT_MODEL',
    'OPENAI_MODEL',
    'ANTHROPIC_MODEL',
    'GOOGLE_MODEL',
    'GEMINI_MODEL'
  ],
  
  // Logging
  logging: [
    'LOG_LEVEL',
    'LOG_FORMAT',
    'LOG_FILE',
    'DEBUG',
    'VERBOSE'
  ],
  
  // Development
  development: [
    'NODE_ENV',
    'ENVIRONMENT',
    'SMITH_ENV'
  ]
};

// ===== DEFAULT CONFIGURATIONS =====

const DEFAULT_CONFIG: Partial<UnifiedConfig> = {
  model: 'gemini-2.0-flash',
  provider: 'gemini',
  isProduction: false,
  isDevelopment: true,
  isTest: false,
  logging: {
    level: 'info',
    format: 'pretty'
  },
  tools: {
    maxConcurrency: 3,
    defaultTimeout: 30000,
    retryAttempts: 2,
    enableParallelExecution: true
  },
  debug: false,
  verbose: false,
  sources: []
};

export class UnifiedConfigManager {
  private static instance: UnifiedConfigManager;
  private config: UnifiedConfig | null = null;
  private searchPaths: string[] = [];
  
  private constructor() {}
  
  /**
   * Get singleton instance
   */
  static getInstance(): UnifiedConfigManager {
    if (!UnifiedConfigManager.instance) {
      UnifiedConfigManager.instance = new UnifiedConfigManager();
    }
    return UnifiedConfigManager.instance;
  }
  
  /**
   * Initialize and resolve configuration from all sources
   */
  async initialize(options: ConfigResolutionOptions = {}): Promise<UnifiedConfig> {
    if (this.config) {
      return this.config;
    }
    
    const sources: UnifiedConfig['sources'] = [];
    const searchPaths = this.getConfigSearchPaths(options.cwd);
    
    // 1. Load environment files
    this.loadEnvironmentFiles(searchPaths, options.env);
    
    // 2. Detect environment
    const environment = this.detectEnvironment();
    
    // 3. Load Smith configuration
    const smithConfig = await this.loadSmithConfigFromPaths(searchPaths, options.configPath);
    
    // 4. Resolve all configuration values with proper precedence
    const resolved = this.resolveAllConfig(options, smithConfig, sources);
    
    // 5. Determine paths
    const paths = this.resolvePaths();
    
    // 6. Assemble final configuration
    this.config = {
      ...DEFAULT_CONFIG,
      ...resolved,
      ...environment,
      ...paths,
      smithConfig,
      sources
    } as UnifiedConfig;
    
    return this.config;
  }
  
  /**
   * Get current configuration (initialize if needed)
   */
  async getConfig(options?: ConfigResolutionOptions): Promise<UnifiedConfig> {
    if (!this.config) {
      await this.initialize(options);
    }
    return this.config!;
  }
  
  /**
   * Get a specific configuration value
   */
  async get<K extends keyof UnifiedConfig>(key: K, defaultValue?: UnifiedConfig[K]): Promise<UnifiedConfig[K]> {
    const config = await this.getConfig();
    return config[key] ?? defaultValue;
  }
  
  /**
   * Update configuration at runtime
   */
  update(updates: Partial<UnifiedConfig>): void {
    if (this.config) {
      this.config = { ...this.config, ...updates };
    }
  }
  
  /**
   * Clear cached configuration (force reload)
   */
  reset(): void {
    this.config = null;
    this.searchPaths = [];
  }
  
  /**
   * Get configuration search paths
   */
  private getConfigSearchPaths(cwd?: string): string[] {
    if (this.searchPaths.length > 0) {
      return this.searchPaths;
    }
    
    const workingDir = cwd || process.cwd();
    const homeDir = os.homedir();
    const paths: string[] = [];
    
    // 1. Current working directory
    paths.push(workingDir);
    
    // 2. Parent directories (up to 3 levels)
    let current = workingDir;
    for (let i = 0; i < 3; i++) {
      const parent = path.dirname(current);
      if (parent === current) break;
      paths.push(parent);
      current = parent;
    }
    
    // 3. Git root (if available)
    try {
      const gitRoot = execSync('git rev-parse --show-toplevel', {
        cwd: workingDir,
        encoding: 'utf8',
        stdio: 'pipe'
      }).trim();
      
      if (gitRoot && !paths.includes(gitRoot)) {
        paths.splice(1, 0, gitRoot);
      }
    } catch {
      // Not in git repo
    }
    
    // 4. User directories
    const userDirs = [
      homeDir,
      path.join(homeDir, '.smith'),
      path.join(process.env.XDG_CONFIG_HOME || path.join(homeDir, '.config'), 'smith')
    ];
    
    for (const dir of userDirs) {
      if (!paths.includes(dir)) {
        paths.push(dir);
      }
    }
    
    this.searchPaths = paths;
    return paths;
  }
  
  /**
   * Load environment files from search paths
   */
  private loadEnvironmentFiles(searchPaths: string[], envOverrides?: Record<string, string>): void {
    // Apply environment overrides first
    if (envOverrides) {
      Object.assign(process.env, envOverrides);
    }
    
    // Load .env files
    for (const dir of searchPaths) {
      const envPath = path.join(dir, '.env');
      
      try {
        if (fsSync.existsSync(envPath)) {
          dotenv.config({ path: envPath });
          break; // Stop after first .env file
        }
      } catch (error) {
        // Ignore errors
      }
    }
    
    // Normalize environment variables
    this.normalizeEnvironmentVariables();
  }
  
  /**
   * Normalize environment variable casing and aliases
   */
  private normalizeEnvironmentVariables(): void {
    // Google/Gemini API key normalization
    if (!process.env.GOOGLE_API_KEY) {
      const candidates = [
        process.env.google_api_key,
        process.env.GEMINI_API_KEY,
        process.env.gemini_api_key
      ];
      
      for (const candidate of candidates) {
        if (candidate) {
          process.env.GOOGLE_API_KEY = candidate;
          break;
        }
      }
    }
    
    // OpenAI API key normalization
    if (!process.env.OPENAI_API_KEY && process.env.openai_api_key) {
      process.env.OPENAI_API_KEY = process.env.openai_api_key;
    }
    
    // Debug flag normalization
    if (process.env.DEBUG && !process.env.SMITH_DEBUG) {
      process.env.SMITH_DEBUG = process.env.DEBUG;
    }
  }
  
  /**
   * Detect environment type
   */
  private detectEnvironment(): Pick<UnifiedConfig, 'isProduction' | 'isDevelopment' | 'isTest'> {
    const nodeEnv = process.env.NODE_ENV?.toLowerCase();
    const smithEnv = process.env.SMITH_ENV?.toLowerCase();
    const env = smithEnv || nodeEnv || 'development';
    
    return {
      isProduction: env === 'production',
      isDevelopment: env === 'development',
      isTest: env === 'test'
    };
  }
  
  /**
   * Load Smith configuration from search paths
   */
  private async loadSmithConfigFromPaths(searchPaths: string[], configPath?: string): Promise<SmithConfig> {
    const pathsToTry = configPath ? [path.dirname(configPath)] : searchPaths;
    
    for (const dir of pathsToTry) {
      try {
        const config = await this.loadSmithConfigFromDir(dir);
        if (config && Object.keys(config).length > 0) {
          return config;
        }
      } catch {
        // Continue to next path
      }
    }
    
    return {};
  }
  
  /**
   * Load Smith configuration from a specific directory
   */
  private async loadSmithConfigFromDir(dir: string): Promise<SmithConfig> {
    const candidates = [
      'smith.config.json',
      'smith.config.yaml',
      'smith.config.yml'
    ];
    
    for (const filename of candidates) {
      const filePath = path.join(dir, filename);
      
      try {
        const content = await fs.readFile(filePath, 'utf8');
        const parsed = filename.endsWith('.json') 
          ? JSON.parse(content) 
          : (yaml.load(content) as SmithConfig);
        
        return parsed || {};
      } catch (err: any) {
        if (err.code !== 'ENOENT') {
          // File exists but couldn't parse - return empty config
          return {};
        }
      }
    }
    
    return {};
  }
  
  /**
   * Resolve all configuration values with proper precedence
   */
  private resolveAllConfig(
    options: ConfigResolutionOptions,
    smithConfig: SmithConfig,
    sources: UnifiedConfig['sources']
  ): Partial<UnifiedConfig> {
    const resolved: Partial<UnifiedConfig> = {};
    
    // API Configuration
    resolved.apiKey = this.resolveApiKey(options, smithConfig, sources);
    resolved.baseURL = this.resolveBaseUrl(options, smithConfig, sources);
    resolved.model = this.resolveModel(options, smithConfig, sources);
    resolved.provider = this.resolveProvider(options, smithConfig, sources);
    
    // Debug Configuration
    resolved.debug = this.resolveDebug(options, sources);
    resolved.verbose = this.resolveVerbose(options, sources);
    
    // Logging Configuration
    resolved.logging = this.resolveLogging(sources);
    
    // Tool Configuration
    resolved.tools = this.resolveToolConfig(sources);
    
    return resolved;
  }
  
  /**
   * Resolve API key with precedence
   */
  private resolveApiKey(
    options: ConfigResolutionOptions,
    smithConfig: SmithConfig,
    sources: UnifiedConfig['sources']
  ): string | undefined {
    // 1. CLI argument
    if (options.apiKey) {
      sources.push({ type: 'cli', description: 'Command line --api-key' });
      return options.apiKey;
    }
    
    // 2. Environment variables (model-specific first)
    if (options.model) {
      const modelSpecificKey = this.getModelSpecificApiKey(options.model);
      if (modelSpecificKey.key) {
        sources.push({ type: 'env', description: `Environment variable ${modelSpecificKey.source}` });
        return modelSpecificKey.key;
      }
    }
    
    // 3. Generic environment variables
    for (const envVar of ENV_MAPPINGS.apiKeys) {
      const value = process.env[envVar];
      if (value) {
        sources.push({ type: 'env', description: `Environment variable ${envVar}` });
        return value;
      }
    }
    
    // 4. Smith config file
    // (Smith config doesn't typically store API keys directly for security)
    
    return undefined;
  }
  
  /**
   * Get model-specific API key
   */
  private getModelSpecificApiKey(model: string): { key?: string; source?: string } {
    const modelLower = model.toLowerCase();
    
    if (modelLower.includes('gemini') || modelLower.includes('google')) {
      if (process.env.GOOGLE_API_KEY) {
        return { key: process.env.GOOGLE_API_KEY, source: 'GOOGLE_API_KEY' };
      }
    }
    
    if (modelLower.includes('claude') || modelLower.includes('anthropic')) {
      if (process.env.ANTHROPIC_API_KEY) {
        return { key: process.env.ANTHROPIC_API_KEY, source: 'ANTHROPIC_API_KEY' };
      }
    }
    
    if (modelLower.includes('gpt') || modelLower.includes('openai')) {
      if (process.env.OPENAI_API_KEY) {
        return { key: process.env.OPENAI_API_KEY, source: 'OPENAI_API_KEY' };
      }
    }
    
    if (modelLower.includes('grok')) {
      if (process.env.XAI_API_KEY || process.env.GROK_API_KEY) {
        const key = process.env.XAI_API_KEY || process.env.GROK_API_KEY;
        const source = process.env.XAI_API_KEY ? 'XAI_API_KEY' : 'GROK_API_KEY';
        return { key, source };
      }
    }
    
    return {};
  }
  
  /**
   * Resolve other configuration values
   */
  private resolveBaseUrl(options: ConfigResolutionOptions, smithConfig: SmithConfig, sources: UnifiedConfig['sources']): string | undefined {
    if (options.baseUrl) {
      sources.push({ type: 'cli', description: 'Command line --base-url' });
      return options.baseUrl;
    }
    
    for (const envVar of ENV_MAPPINGS.baseUrls) {
      const value = process.env[envVar];
      if (value) {
        sources.push({ type: 'env', description: `Environment variable ${envVar}` });
        return value;
      }
    }
    
    return undefined;
  }
  
  private resolveModel(options: ConfigResolutionOptions, smithConfig: SmithConfig, sources: UnifiedConfig['sources']): string {
    if (options.model) {
      sources.push({ type: 'cli', description: 'Command line --model' });
      return options.model;
    }
    
    for (const envVar of ENV_MAPPINGS.models) {
      const value = process.env[envVar];
      if (value) {
        sources.push({ type: 'env', description: `Environment variable ${envVar}` });
        return value;
      }
    }
    
    if (smithConfig.defaults?.model) {
      sources.push({ type: 'file', description: 'Smith configuration defaults.model' });
      return smithConfig.defaults.model;
    }
    
    sources.push({ type: 'default', description: 'Default model' });
    return DEFAULT_CONFIG.model!;
  }
  
  private resolveProvider(options: ConfigResolutionOptions, smithConfig: SmithConfig, sources: UnifiedConfig['sources']): string {
    if (options.provider) {
      sources.push({ type: 'cli', description: 'Command line --provider' });
      return options.provider;
    }
    
    if (smithConfig.defaults?.providerId) {
      sources.push({ type: 'file', description: 'Smith configuration defaults.providerId' });
      return smithConfig.defaults.providerId;
    }
    
    sources.push({ type: 'default', description: 'Default provider' });
    return DEFAULT_CONFIG.provider!;
  }
  
  private resolveDebug(options: ConfigResolutionOptions, sources: UnifiedConfig['sources']): boolean {
    if (options.debug !== undefined) {
      sources.push({ type: 'cli', description: 'Command line --debug' });
      return options.debug;
    }
    
    if (process.env.DEBUG || process.env.SMITH_DEBUG) {
      sources.push({ type: 'env', description: 'Environment variable DEBUG or SMITH_DEBUG' });
      return true;
    }
    
    return DEFAULT_CONFIG.debug!;
  }
  
  private resolveVerbose(options: ConfigResolutionOptions, sources: UnifiedConfig['sources']): boolean {
    if (options.verbose !== undefined) {
      sources.push({ type: 'cli', description: 'Command line --verbose' });
      return options.verbose;
    }
    
    if (process.env.VERBOSE) {
      sources.push({ type: 'env', description: 'Environment variable VERBOSE' });
      return true;
    }
    
    return DEFAULT_CONFIG.verbose!;
  }
  
  private resolveLogging(sources: UnifiedConfig['sources']): LoggingConfig {
    const logging: LoggingConfig = { ...DEFAULT_CONFIG.logging! };
    
    if (process.env.LOG_LEVEL) {
      logging.level = process.env.LOG_LEVEL as LoggingConfig['level'];
      sources.push({ type: 'env', description: 'Environment variable LOG_LEVEL' });
    }
    
    if (process.env.LOG_FORMAT) {
      logging.format = process.env.LOG_FORMAT as LoggingConfig['format'];
      sources.push({ type: 'env', description: 'Environment variable LOG_FORMAT' });
    }
    
    if (process.env.LOG_FILE) {
      logging.file = process.env.LOG_FILE;
      sources.push({ type: 'env', description: 'Environment variable LOG_FILE' });
    }
    
    return logging;
  }
  
  private resolveToolConfig(sources: UnifiedConfig['sources']): ToolConfig {
    const tools: ToolConfig = { ...DEFAULT_CONFIG.tools! };
    
    if (process.env.TOOL_MAX_CONCURRENCY) {
      tools.maxConcurrency = parseInt(process.env.TOOL_MAX_CONCURRENCY, 10) || tools.maxConcurrency;
      sources.push({ type: 'env', description: 'Environment variable TOOL_MAX_CONCURRENCY' });
    }
    
    if (process.env.TOOL_DEFAULT_TIMEOUT) {
      tools.defaultTimeout = parseInt(process.env.TOOL_DEFAULT_TIMEOUT, 10) || tools.defaultTimeout;
      sources.push({ type: 'env', description: 'Environment variable TOOL_DEFAULT_TIMEOUT' });
    }
    
    return tools;
  }
  
  /**
   * Resolve path configuration
   */
  private resolvePaths(): Pick<UnifiedConfig, 'homeDir' | 'configDir' | 'cacheDir' | 'dataDir'> {
    const homeDir = os.homedir();
    const configDir = path.join(homeDir, '.smith');
    const cacheDir = path.join(homeDir, '.cache', 'smith');
    const dataDir = path.join(homeDir, '.local', 'share', 'smith');
    
    return { homeDir, configDir, cacheDir, dataDir };
  }
  
  /**
   * Validate configuration
   */
  async validateConfig(): Promise<{ valid: boolean; errors: string[] }> {
    const config = await this.getConfig();
    const errors: string[] = [];
    
    if (!config.apiKey) {
      errors.push('No API key found. Set GOOGLE_API_KEY, OPENAI_API_KEY, or another provider API key.');
    }
    
    if (!config.model) {
      errors.push('No model specified.');
    }
    
    return {
      valid: errors.length === 0,
      errors
    };
  }
  
  /**
   * Get diagnostic information
   */
  async getDiagnostics(): Promise<{
    searchPaths: string[];
    envFiles: string[];
    configFiles: string[];
    config: UnifiedConfig;
  }> {
    const config = await this.getConfig();
    const searchPaths = this.getConfigSearchPaths();
    const envFiles: string[] = [];
    const configFiles: string[] = [];
    
    for (const dir of searchPaths) {
      // Check for .env files
      const envPath = path.join(dir, '.env');
      if (fsSync.existsSync(envPath)) {
        envFiles.push(envPath);
      }
      
      // Check for Smith config files
      const configCandidates = [
        'smith.config.json',
        'smith.config.yaml',
        'smith.config.yml'
      ];
      
      for (const filename of configCandidates) {
        const configPath = path.join(dir, filename);
        if (fsSync.existsSync(configPath)) {
          configFiles.push(configPath);
        }
      }
    }
    
    return {
      searchPaths,
      envFiles,
      configFiles,
      config
    };
  }
}

// Export singleton instance
export const unifiedConfig = UnifiedConfigManager.getInstance();

// Export legacy compatibility functions
export async function loadSmithConfig(cwd?: string): Promise<SmithConfig> {
  const config = await unifiedConfig.getConfig({ cwd });
  return config.smithConfig;
}