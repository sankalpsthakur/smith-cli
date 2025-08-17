import { promises as fs } from 'fs';
import path from 'path';
import { EventEmitter } from 'events';
import { createComponentLogger, LogLevel, Component } from './enhanced-logger.js';

/**
 * Configuration system for Smith CLI comprehensive logging
 * Supports hot-reloading, environment-based configs, and component-specific settings
 */

export interface LoggingConfig {
  // Global settings
  enabled: boolean;
  level: LogLevel;
  
  // Component-specific levels
  components: Record<Component, LogLevel>;
  
  // Feature toggles
  features: {
    tracing: boolean;
    performanceTracking: boolean;
    eventMonitoring: boolean;
    memoryLeakDetection: boolean;
    asyncCoordination: boolean;
    hotPathOptimization: boolean;
    providerInstrumentation: boolean;
    mcpMonitoring: boolean;
    renderLoopInstrumentation: boolean;
  };
  
  // Output configuration
  output: {
    console: boolean;
    file: boolean;
    filePath?: string;
    structured: boolean;
    async: boolean;
    bufferSize: number;
    flushInterval: number;
  };
  
  // Performance settings
  performance: {
    maxBufferSize: number;
    maxLogFileSize: number;
    logRotationCount: number;
    zeroCopyLogging: boolean;
    asyncWriting: boolean;
    compressionEnabled: boolean;
  };
  
  // Filtering and redaction
  filtering: {
    enableRedaction: boolean;
    sensitivePatterns: string[];
    excludePatterns: string[];
    includePatterns: string[];
    maxMessageLength: number;
  };
  
  // Monitoring thresholds
  thresholds: {
    // Performance thresholds
    slowOperationMs: number;
    highMemoryMB: number;
    highCpuPercent: number;
    
    // Event system thresholds
    maxListenersPerEmitter: number;
    maxListenersPerComponent: number;
    maxPendingPromises: number;
    listenerLeakThreshold: number;
    
    // Provider thresholds
    maxProviderLatencyMs: number;
    minProviderAvailability: number;
    maxProviderErrorRate: number;
    
    // Render thresholds
    minRenderFPS: number;
    maxFrameTimeMs: number;
    maxCacheSize: number;
    
    // MCP thresholds
    maxToolExecutionTimeMs: number;
    maxMCPServerStartupMs: number;
    mcpHealthCheckIntervalMs: number;
  };
  
  // Alerting configuration
  alerting: {
    enabled: boolean;
    channels: ('console' | 'file' | 'webhook')[];
    webhookUrl?: string;
    alertLevels: LogLevel[];
    cooldownMs: number;
    maxAlertsPerMinute: number;
  };
  
  // Development settings
  development: {
    enableDebugMode: boolean;
    verboseStackTraces: boolean;
    enableProfiler: boolean;
    enableMemorySnapshots: boolean;
    enablePerformanceProfiling: boolean;
  };
}

export class LoggingConfigManager extends EventEmitter {
  private config: LoggingConfig;
  private configPath: string;
  private watcherEnabled = false;
  private fileWatcher?: fs.FileHandle;
  private logger = createComponentLogger('global');
  
  // Default configuration
  private static DEFAULT_CONFIG: LoggingConfig = {
    enabled: true,
    level: 'info',
    
    components: {
      repl: 'debug',
      provider: 'info',
      tool: 'info',
      mcp: 'warn',
      cache: 'debug',
      render: 'trace',
      session: 'info',
      global: 'info'
    },
    
    features: {
      tracing: true,
      performanceTracking: true,
      eventMonitoring: true,
      memoryLeakDetection: true,
      asyncCoordination: true,
      hotPathOptimization: true,
      providerInstrumentation: true,
      mcpMonitoring: true,
      renderLoopInstrumentation: true
    },
    
    output: {
      console: true,
      file: false,
      filePath: '.smith/logs/smith-cli.log',
      structured: true,
      async: true,
      bufferSize: 1000,
      flushInterval: 1000
    },
    
    performance: {
      maxBufferSize: 10000,
      maxLogFileSize: 100 * 1024 * 1024, // 100MB
      logRotationCount: 5,
      zeroCopyLogging: false,
      asyncWriting: true,
      compressionEnabled: false
    },
    
    filtering: {
      enableRedaction: true,
      sensitivePatterns: [
        'sk-[a-zA-Z0-9]{32,}',
        'sk-ant-[a-zA-Z0-9]{32,}',
        'AIza[a-zA-Z0-9]{32,}',
        'xai-[a-zA-Z0-9]{32,}',
        'Bearer [a-zA-Z0-9\\-._~+/]+=*'
      ],
      excludePatterns: [],
      includePatterns: [],
      maxMessageLength: 10000
    },
    
    thresholds: {
      slowOperationMs: 1000,
      highMemoryMB: 500,
      highCpuPercent: 80,
      
      maxListenersPerEmitter: 50,
      maxListenersPerComponent: 100,
      maxPendingPromises: 1000,
      listenerLeakThreshold: 10,
      
      maxProviderLatencyMs: 10000,
      minProviderAvailability: 0.95,
      maxProviderErrorRate: 0.05,
      
      minRenderFPS: 30,
      maxFrameTimeMs: 33,
      maxCacheSize: 100 * 1024 * 1024, // 100MB
      
      maxToolExecutionTimeMs: 30000,
      maxMCPServerStartupMs: 5000,
      mcpHealthCheckIntervalMs: 30000
    },
    
    alerting: {
      enabled: false,
      channels: ['console'],
      alertLevels: ['error', 'fatal'],
      cooldownMs: 60000,
      maxAlertsPerMinute: 10
    },
    
    development: {
      enableDebugMode: false,
      verboseStackTraces: false,
      enableProfiler: false,
      enableMemorySnapshots: false,
      enablePerformanceProfiling: false
    }
  };
  
  constructor(configPath?: string) {
    super();
    this.configPath = configPath || path.join(process.cwd(), '.smith', 'logging-config.json');
    this.config = { ...LoggingConfigManager.DEFAULT_CONFIG };
  }
  
  /**
   * Initialize configuration system
   */
  async initialize(): Promise<void> {
    try {
      // Load from file if exists
      await this.loadFromFile();
      
      // Apply environment overrides
      this.applyEnvironmentOverrides();
      
      // Validate configuration
      this.validateConfig();
      
      // Setup file watching for hot reload
      if (this.watcherEnabled) {
        await this.setupFileWatcher();
      }
      
      this.logger.info('Logging configuration initialized', {
        configPath: this.configPath,
        level: this.config.level,
        featuresEnabled: Object.entries(this.config.features)
          .filter(([, enabled]) => enabled)
          .map(([feature]) => feature)
      });
      
      this.emit('initialized', this.config);
    } catch (error) {
      this.logger.error('Failed to initialize logging configuration', {
        configPath: this.configPath,
        error: error instanceof Error ? error.message : String(error)
      });
      
      // Fall back to default configuration
      this.config = { ...LoggingConfigManager.DEFAULT_CONFIG };
      this.emit('initialized', this.config);
    }
  }
  
  /**
   * Load configuration from file
   */
  private async loadFromFile(): Promise<void> {
    try {
      const configData = await fs.readFile(this.configPath, 'utf-8');
      const fileConfig = JSON.parse(configData);
      
      // Deep merge with default config
      this.config = this.deepMerge(LoggingConfigManager.DEFAULT_CONFIG, fileConfig);
      
      this.logger.debug('Configuration loaded from file', {
        configPath: this.configPath,
        loadedKeys: Object.keys(fileConfig)
      });
    } catch (error) {
      if ((error as any).code === 'ENOENT') {
        // File doesn't exist, create it with default config
        await this.saveToFile();
        this.logger.info('Created default logging configuration file', {
          configPath: this.configPath
        });
      } else {
        throw error;
      }
    }
  }
  
  /**
   * Save configuration to file
   */
  async saveToFile(): Promise<void> {
    try {
      // Ensure directory exists
      const configDir = path.dirname(this.configPath);
      await fs.mkdir(configDir, { recursive: true });
      
      // Write configuration
      const configData = JSON.stringify(this.config, null, 2);
      await fs.writeFile(this.configPath, configData, 'utf-8');
      
      this.logger.debug('Configuration saved to file', {
        configPath: this.configPath
      });
    } catch (error) {
      this.logger.error('Failed to save configuration to file', {
        configPath: this.configPath,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
  
  /**
   * Apply environment variable overrides
   */
  private applyEnvironmentOverrides(): void {
    // Global level
    if (process.env.SMITH_LOG_LEVEL) {
      this.config.level = process.env.SMITH_LOG_LEVEL as LogLevel;
    }
    
    // Enable/disable logging
    if (process.env.SMITH_LOGGING_ENABLED !== undefined) {
      this.config.enabled = process.env.SMITH_LOGGING_ENABLED === 'true';
    }
    
    // Component-specific levels
    const componentEnvPrefix = 'SMITH_LOG_COMPONENT_';
    Object.keys(process.env).forEach(key => {
      if (key.startsWith(componentEnvPrefix)) {
        const component = key.substring(componentEnvPrefix.length).toLowerCase() as Component;
        if (component in this.config.components) {
          this.config.components[component] = process.env[key] as LogLevel;
        }
      }
    });
    
    // Feature toggles
    const features = [
      'SMITH_ENABLE_TRACING',
      'SMITH_ENABLE_PERF_TRACKING',
      'SMITH_ENABLE_EVENT_MONITORING',
      'SMITH_ENABLE_MEMORY_LEAK_DETECTION',
      'SMITH_ENABLE_HOT_PATH_LOGGING'
    ];
    
    features.forEach(envVar => {
      if (process.env[envVar] !== undefined) {
        const featureName = envVar.replace('SMITH_ENABLE_', '').toLowerCase();
        const camelCaseFeature = featureName.replace(/_([a-z])/g, (g) => g[1].toUpperCase());
        
        if (camelCaseFeature in this.config.features) {
          (this.config.features as any)[camelCaseFeature] = process.env[envVar] === 'true';
        }
      }
    });
    
    // Output settings
    if (process.env.SMITH_LOG_FILE) {
      this.config.output.file = true;
      this.config.output.filePath = process.env.SMITH_LOG_FILE;
    }
    
    if (process.env.SMITH_LOG_CONSOLE !== undefined) {
      this.config.output.console = process.env.SMITH_LOG_CONSOLE === 'true';
    }
    
    // Development mode
    if (process.env.SMITH_DEBUG === 'true') {
      this.config.development.enableDebugMode = true;
      this.config.development.verboseStackTraces = true;
      this.config.level = 'debug';
    }
    
    this.logger.debug('Applied environment overrides', {
      appliedVars: Object.keys(process.env).filter(key => key.startsWith('SMITH_'))
    });
  }
  
  /**
   * Validate configuration
   */
  private validateConfig(): void {
    const validLevels: LogLevel[] = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
    
    // Validate global level
    if (!validLevels.includes(this.config.level)) {
      this.logger.warn('Invalid global log level, using default', {
        invalid: this.config.level,
        default: 'info'
      });
      this.config.level = 'info';
    }
    
    // Validate component levels
    Object.entries(this.config.components).forEach(([component, level]) => {
      if (!validLevels.includes(level)) {
        this.logger.warn('Invalid component log level, using global default', {
          component,
          invalid: level,
          default: this.config.level
        });
        this.config.components[component as Component] = this.config.level;
      }
    });
    
    // Validate numeric thresholds
    const numericFields = [
      'thresholds.slowOperationMs',
      'thresholds.maxProviderLatencyMs',
      'output.bufferSize',
      'performance.maxBufferSize'
    ];
    
    numericFields.forEach(field => {
      const value = this.getNestedValue(this.config, field);
      if (typeof value !== 'number' || value < 0) {
        this.logger.warn('Invalid numeric configuration value', {
          field,
          value,
          type: typeof value
        });
      }
    });
  }
  
  /**
   * Setup file watcher for hot reload
   */
  private async setupFileWatcher(): Promise<void> {
    try {
      const { watch } = await import('fs');
      
      watch(this.configPath, { persistent: false }, async (eventType) => {
        if (eventType === 'change') {
          try {
            await this.reload();
          } catch (error) {
            this.logger.error('Failed to reload configuration', {
              error: error instanceof Error ? error.message : String(error)
            });
          }
        }
      });
      
      this.logger.debug('File watcher setup for configuration hot reload', {
        configPath: this.configPath
      });
    } catch (error) {
      this.logger.warn('Failed to setup configuration file watcher', {
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
  
  /**
   * Reload configuration from file
   */
  async reload(): Promise<void> {
    const oldConfig = { ...this.config };
    
    try {
      await this.loadFromFile();
      this.applyEnvironmentOverrides();
      this.validateConfig();
      
      this.logger.info('Configuration reloaded', {
        configPath: this.configPath,
        changes: this.getConfigChanges(oldConfig, this.config)
      });
      
      this.emit('reloaded', this.config, oldConfig);
    } catch (error) {
      this.logger.error('Failed to reload configuration, keeping current config', {
        error: error instanceof Error ? error.message : String(error)
      });
      
      // Restore old config
      this.config = oldConfig;
    }
  }
  
  /**
   * Update configuration programmatically
   */
  updateConfig(updates: Partial<LoggingConfig>): void {
    const oldConfig = { ...this.config };
    
    this.config = this.deepMerge(this.config, updates);
    this.validateConfig();
    
    this.logger.info('Configuration updated programmatically', {
      updates: Object.keys(updates),
      changes: this.getConfigChanges(oldConfig, this.config)
    });
    
    this.emit('updated', this.config, oldConfig);
  }
  
  /**
   * Get current configuration
   */
  getConfig(): Readonly<LoggingConfig> {
    return Object.freeze({ ...this.config });
  }
  
  /**
   * Get configuration for specific component
   */
  getComponentConfig(component: Component): {
    level: LogLevel;
    enabled: boolean;
    features: LoggingConfig['features'];
    thresholds: LoggingConfig['thresholds'];
  } {
    return {
      level: this.config.components[component] || this.config.level,
      enabled: this.config.enabled,
      features: { ...this.config.features },
      thresholds: { ...this.config.thresholds }
    };
  }
  
  /**
   * Enable file watcher
   */
  enableWatcher(): void {
    this.watcherEnabled = true;
  }
  
  /**
   * Disable file watcher
   */
  disableWatcher(): void {
    this.watcherEnabled = false;
  }
  
  /**
   * Utility methods
   */
  private deepMerge(target: any, source: any): any {
    const result = { ...target };
    
    Object.keys(source).forEach(key => {
      if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
        result[key] = this.deepMerge(target[key] || {}, source[key]);
      } else {
        result[key] = source[key];
      }
    });
    
    return result;
  }
  
  private getNestedValue(obj: any, path: string): any {
    return path.split('.').reduce((current, key) => current?.[key], obj);
  }
  
  private getConfigChanges(oldConfig: LoggingConfig, newConfig: LoggingConfig): string[] {
    const changes: string[] = [];
    
    // Simple comparison for now - could be enhanced with deep diff
    if (oldConfig.level !== newConfig.level) {
      changes.push(`level: ${oldConfig.level} → ${newConfig.level}`);
    }
    
    if (oldConfig.enabled !== newConfig.enabled) {
      changes.push(`enabled: ${oldConfig.enabled} → ${newConfig.enabled}`);
    }
    
    Object.entries(newConfig.features).forEach(([feature, enabled]) => {
      if (oldConfig.features[feature as keyof typeof oldConfig.features] !== enabled) {
        changes.push(`features.${feature}: ${!enabled} → ${enabled}`);
      }
    });
    
    return changes;
  }
}

// Singleton instance
let configManagerInstance: LoggingConfigManager | null = null;

export function getLoggingConfigManager(): LoggingConfigManager {
  if (!configManagerInstance) {
    configManagerInstance = new LoggingConfigManager();
  }
  return configManagerInstance;
}

export function resetLoggingConfigManager(): void {
  if (configManagerInstance) {
    configManagerInstance.removeAllListeners();
  }
  configManagerInstance = null;
}

/**
 * Environment-based configuration factory
 */
export function createEnvironmentConfig(): Partial<LoggingConfig> {
  const isDevelopment = process.env.NODE_ENV === 'development';
  const isProduction = process.env.NODE_ENV === 'production';
  const isTest = process.env.NODE_ENV === 'test';
  
  if (isDevelopment) {
    return {
      level: 'debug',
      development: {
        enableDebugMode: true,
        verboseStackTraces: true,
        enableProfiler: true,
        enableMemorySnapshots: false,
        enablePerformanceProfiling: true
      },
      output: {
        console: true,
        file: true,
        structured: false // More readable in development
      }
    };
  }
  
  if (isProduction) {
    return {
      level: 'warn',
      components: {
        repl: 'info',
        provider: 'warn',
        tool: 'warn',
        mcp: 'error',
        cache: 'warn',
        render: 'error',
        session: 'warn',
        global: 'warn'
      },
      features: {
        tracing: true,
        performanceTracking: true,
        eventMonitoring: false,
        memoryLeakDetection: true,
        asyncCoordination: false,
        hotPathOptimization: true,
        providerInstrumentation: true,
        mcpMonitoring: true,
        renderLoopInstrumentation: false
      },
      output: {
        console: false,
        file: true,
        structured: true
      },
      alerting: {
        enabled: true,
        channels: ['file'],
        alertLevels: ['error', 'fatal']
      }
    };
  }
  
  if (isTest) {
    return {
      level: 'error',
      output: {
        console: false,
        file: false,
        structured: true
      },
      features: {
        tracing: false,
        performanceTracking: false,
        eventMonitoring: false,
        memoryLeakDetection: false,
        asyncCoordination: false,
        hotPathOptimization: false,
        providerInstrumentation: false,
        mcpMonitoring: false,
        renderLoopInstrumentation: false
      }
    };
  }
  
  return {};
}