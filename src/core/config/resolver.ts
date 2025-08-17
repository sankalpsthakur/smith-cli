import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import * as dotenv from 'dotenv';
import { SmithConfig, loadSmithConfig } from './config.js';

export interface ConfigSource {
  type: 'env' | 'file' | 'default';
  path?: string;
  description: string;
}

export interface ResolvedConfig {
  apiKey?: string;
  baseURL?: string;
  model?: string;
  sources: ConfigSource[];
  smithConfig: SmithConfig;
}

export interface ConfigResolutionOptions {
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  verbose?: boolean;
}

export class ConfigResolver {
  private verbose: boolean = false;
  private searchPaths: string[] = [];
  
  constructor(options: { verbose?: boolean } = {}) {
    this.verbose = options.verbose || false;
  }

  /**
   * Resolve configuration from all available sources with proper precedence
   */
  async resolveConfig(options: ConfigResolutionOptions = {}): Promise<ResolvedConfig> {
    const sources: ConfigSource[] = [];
    const searchPaths = this.getConfigSearchPaths();
    
    // Load environment variables first
    this.loadEnvironmentFiles(searchPaths);
    
    // Load Smith configuration
    const smithConfig = await this.loadSmithConfigFromPaths(searchPaths);
    
    // Resolve API configuration with precedence:
    // 1. CLI args > 2. Environment vars > 3. Config files > 4. Defaults
    
    let apiKey: string | undefined;
    let baseURL: string | undefined;
    let model: string | undefined;
    
    // 1. CLI arguments (highest precedence)
    if (options.apiKey) {
      apiKey = options.apiKey;
      sources.push({ type: 'env', description: 'Command line argument --api-key' });
    }
    if (options.baseUrl) {
      baseURL = options.baseUrl;
      sources.push({ type: 'env', description: 'Command line argument --base-url' });
    }
    if (options.model) {
      model = options.model;
      sources.push({ type: 'env', description: 'Command line argument --model' });
    }
    
    // 2. Resolve model first (needed for provider detection)
    if (!model) {
      model = process.env.SMITH_MODEL || process.env.DEFAULT_MODEL || 'gemini-2.0-flash';
      sources.push({ 
        type: 'env', 
        description: 'Environment variable SMITH_MODEL or DEFAULT_MODEL or default' 
      });
    }
    
    // 3. Smith configuration file
    if (smithConfig.defaults?.model && !options.model) {
      model = smithConfig.defaults.model;
      sources.push({ 
        type: 'file', 
        description: 'Smith configuration file defaults.model' 
      });
    }
    
    // 4. Detect provider from model and set baseURL accordingly
    const providerInfo = this.detectProviderFromModel(model);
    
    // 5. Resolve API key based on provider
    if (!apiKey) {
      const envKey = this.detectApiKeyFromEnv(model);
      if (envKey.key) {
        apiKey = envKey.key;
        sources.push({ 
          type: 'env', 
          description: `Environment variable ${envKey.source}` 
        });
      }
    }
    
    // 6. Resolve baseURL with provider-aware logic
    if (!baseURL) {
      // First check for provider-specific base URL env vars
      if (providerInfo.provider === 'gemini') {
        baseURL = process.env.GOOGLE_BASE_URL || providerInfo.defaultBaseURL;
      } else if (providerInfo.provider === 'anthropic') {
        baseURL = process.env.ANTHROPIC_BASE_URL || providerInfo.defaultBaseURL;
      } else if (providerInfo.provider === 'grok' || providerInfo.provider === 'xai') {
        baseURL = process.env.XAI_BASE_URL || process.env.GROK_BASE_URL || providerInfo.defaultBaseURL;
      } else {
        baseURL = process.env.OPENAI_BASE_URL || providerInfo.defaultBaseURL;
      }
      
      if (baseURL) {
        sources.push({ 
          type: providerInfo.provider === 'gemini' ? 'default' : 'env', 
          description: `${providerInfo.provider} base URL (${baseURL.includes('env') ? 'environment' : 'default'})` 
        });
      }
    }
    
    return {
      apiKey,
      baseURL,
      model,
      sources,
      smithConfig
    };
  }
  
  /**
   * Get all possible configuration search paths in order of precedence
   */
  private getConfigSearchPaths(): string[] {
    if (this.searchPaths.length > 0) {
      return this.searchPaths;
    }
    
    const paths: string[] = [];
    const cwd = process.cwd();
    const homeDir = os.homedir();
    
    // 1. Current working directory
    paths.push(cwd);
    
    // 2. Parent directories up to 3 levels
    let current = cwd;
    for (let i = 0; i < 3; i++) {
      const parent = path.dirname(current);
      if (parent === current) break; // Reached root
      paths.push(parent);
      current = parent;
    }
    
    // 3. Git root (if in a git repository)
    try {
      const gitRoot = execSync('git rev-parse --show-toplevel', {
        cwd,
        encoding: 'utf8',
        stdio: 'pipe'
      }).trim();
      
      if (gitRoot && !paths.includes(gitRoot)) {
        paths.splice(1, 0, gitRoot); // Insert after cwd but before parents
      }
    } catch {
      // Not in a git repo or git not available
    }
    
    // 4. User home directory
    if (!paths.includes(homeDir)) {
      paths.push(homeDir);
    }
    
    // 5. Smith-specific config directories
    const smithConfigDir = path.join(homeDir, '.smith');
    if (!paths.includes(smithConfigDir)) {
      paths.push(smithConfigDir);
    }
    
    // 6. XDG config directory (Linux/Unix standard)
    const xdgConfigDir = path.join(
      process.env.XDG_CONFIG_HOME || path.join(homeDir, '.config'),
      'smith'
    );
    if (!paths.includes(xdgConfigDir)) {
      paths.push(xdgConfigDir);
    }
    
    this.searchPaths = paths;
    this.log(`Configuration search paths: ${paths.join(', ')}`);
    
    return paths;
  }
  
  /**
   * Load .env files from search paths
   */
  private loadEnvironmentFiles(searchPaths: string[]): void {
    for (const dir of searchPaths) {
      const envPath = path.join(dir, '.env');
      
      try {
        if (fs.existsSync(envPath)) {
          this.log(`Loading .env from: ${envPath}`);
          dotenv.config({ path: envPath });
          
          // Also normalize some common environment variable casing issues
          this.normalizeEnvironmentVariables();
          return; // Stop after finding the first .env file
        }
      } catch (error) {
        this.log(`Failed to load .env from ${envPath}: ${error}`);
      }
    }
    
    // Still normalize even if no .env file found
    this.normalizeEnvironmentVariables();
  }
  
  /**
   * Load Smith configuration from search paths
   */
  private async loadSmithConfigFromPaths(searchPaths: string[]): Promise<SmithConfig> {
    for (const dir of searchPaths) {
      try {
        const config = await loadSmithConfig(dir);
        if (config && Object.keys(config).length > 0) {
          this.log(`Loaded Smith config from: ${dir}`);
          return config;
        }
      } catch (error) {
        this.log(`Failed to load Smith config from ${dir}: ${error}`);
      }
    }
    
    return {}; // Return empty config if none found
  }
  
  /**
   * Normalize environment variable casing and aliases
   */
  private normalizeEnvironmentVariables(): void {
    // Normalize Gemini/Google API key casing
    if (!process.env.GOOGLE_API_KEY) {
      const candidates = [
        (process.env as any).google_api_key,
        (process.env as any).GEMINI_API_KEY,
        (process.env as any).gemini_api_key
      ];
      
      for (const candidate of candidates) {
        if (candidate) {
          process.env.GOOGLE_API_KEY = candidate;
          break;
        }
      }
    }
    
    // Normalize OpenAI API key casing
    if (!process.env.OPENAI_API_KEY) {
      const candidate = (process.env as any).openai_api_key;
      if (candidate) {
        process.env.OPENAI_API_KEY = candidate;
      }
    }
  }
  
  /**
   * Detect provider from model name and return provider info
   */
  private detectProviderFromModel(model: string): { 
    provider: string; 
    defaultBaseURL: string;
  } {
    const modelLower = model.toLowerCase();
    
    // Gemini models
    if (modelLower.includes('gemini') || modelLower.includes('bison') || modelLower.includes('gecko')) {
      return {
        provider: 'gemini',
        defaultBaseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/'
      };
    }
    
    // Anthropic models
    if (modelLower.includes('claude') || modelLower.includes('anthropic')) {
      return {
        provider: 'anthropic',
        defaultBaseURL: 'https://api.anthropic.com/v1/'
      };
    }
    
    // Grok/xAI models
    if (modelLower.includes('grok') || modelLower.includes('xai')) {
      return {
        provider: 'grok',
        defaultBaseURL: 'https://api.x.ai/v1'
      };
    }
    
    // Azure OpenAI models
    if (modelLower.includes('azure')) {
      return {
        provider: 'azure',
        defaultBaseURL: process.env.AZURE_OPENAI_ENDPOINT || 'https://api.openai.com/v1'
      };
    }
    
    // Default to OpenAI for GPT models and others
    return {
      provider: 'openai',
      defaultBaseURL: 'https://api.openai.com/v1'
    };
  }
  
  /**
   * Detect API key from environment based on model
   */
  private detectApiKeyFromEnv(model?: string): { key?: string; source?: string } {
    if (!model) return {};
    
    const providerInfo = this.detectProviderFromModel(model);
    
    // Provider-specific API key detection
    switch (providerInfo.provider) {
      case 'gemini':
        if (process.env.GOOGLE_API_KEY) {
          return { key: process.env.GOOGLE_API_KEY, source: 'GOOGLE_API_KEY' };
        }
        if (process.env.GEMINI_API_KEY) {
          return { key: process.env.GEMINI_API_KEY, source: 'GEMINI_API_KEY' };
        }
        break;
        
      case 'anthropic':
        if (process.env.ANTHROPIC_API_KEY) {
          return { key: process.env.ANTHROPIC_API_KEY, source: 'ANTHROPIC_API_KEY' };
        }
        break;
        
      case 'grok':
        if (process.env.XAI_API_KEY) {
          return { key: process.env.XAI_API_KEY, source: 'XAI_API_KEY' };
        }
        if (process.env.GROK_API_KEY) {
          return { key: process.env.GROK_API_KEY, source: 'GROK_API_KEY' };
        }
        break;
        
      case 'azure':
        if (process.env.AZURE_OPENAI_API_KEY) {
          return { key: process.env.AZURE_OPENAI_API_KEY, source: 'AZURE_OPENAI_API_KEY' };
        }
        break;
        
      case 'openai':
      default:
        if (process.env.OPENAI_API_KEY) {
          return { key: process.env.OPENAI_API_KEY, source: 'OPENAI_API_KEY' };
        }
        break;
    }
    
    // Fallback: try any available key
    if (process.env.OPENAI_API_KEY) {
      return { key: process.env.OPENAI_API_KEY, source: 'OPENAI_API_KEY' };
    }
    if (process.env.GOOGLE_API_KEY) {
      return { key: process.env.GOOGLE_API_KEY, source: 'GOOGLE_API_KEY' };
    }
    if (process.env.ANTHROPIC_API_KEY) {
      return { key: process.env.ANTHROPIC_API_KEY, source: 'ANTHROPIC_API_KEY' };
    }
    
    return {};
  }
  
  /**
   * Validate that the resolved configuration is usable
   */
  validateConfig(config: ResolvedConfig): { valid: boolean; errors: string[]; warnings?: string[] } {
    const errors: string[] = [];
    const warnings: string[] = [];
    
    if (!config.apiKey) {
      errors.push('No API key found. Set GOOGLE_API_KEY, OPENAI_API_KEY, or other provider API key');
    }
    
    if (!config.model) {
      errors.push('No model specified. Set SMITH_MODEL environment variable or use --model flag');
    }
    
    if (!config.baseURL) {
      errors.push('No base URL configured. This should not happen - please report this issue');
    }
    
    // Validate provider/model/endpoint consistency
    if (config.model && config.baseURL && config.apiKey) {
      const providerInfo = this.detectProviderFromModel(config.model);
      
      // Check for API key mismatch
      if (providerInfo.provider === 'gemini' && config.baseURL.includes('openai.com')) {
        warnings.push(`Using Gemini model "${config.model}" but baseURL points to OpenAI. This will likely fail.`);
      }
      
      if (providerInfo.provider === 'openai' && config.baseURL.includes('googleapis.com')) {
        warnings.push(`Using OpenAI model "${config.model}" but baseURL points to Google. This will likely fail.`);
      }
      
      // Log configuration for debugging
      this.log(`Resolved configuration: provider=${providerInfo.provider}, model=${config.model}, baseURL=${config.baseURL}`);
    }
    
    return {
      valid: errors.length === 0,
      errors,
      warnings: warnings.length > 0 ? warnings : undefined
    };
  }
  
  /**
   * Get diagnostic information about configuration resolution
   */
  getDiagnostics(): { searchPaths: string[]; envFiles: string[]; configFiles: string[] } {
    const searchPaths = this.getConfigSearchPaths();
    const envFiles: string[] = [];
    const configFiles: string[] = [];
    
    for (const dir of searchPaths) {
      // Check for .env files
      const envPath = path.join(dir, '.env');
      if (fs.existsSync(envPath)) {
        envFiles.push(envPath);
      }
      
      // Check for Smith config files
      const configCandidates = [
        path.join(dir, 'smith.config.json'),
        path.join(dir, 'smith.config.yaml'),
        path.join(dir, 'smith.config.yml')
      ];
      
      for (const configPath of configCandidates) {
        if (fs.existsSync(configPath)) {
          configFiles.push(configPath);
        }
      }
    }
    
    return {
      searchPaths,
      envFiles,
      configFiles
    };
  }
  
  private log(message: string): void {
    if (this.verbose) {
      console.error(`[CONFIG] ${message}`);
    }
  }
}

// Export a default instance
export const configResolver = new ConfigResolver();