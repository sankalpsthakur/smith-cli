import { EventEmitter } from 'events';
import { ContainerManager, Sandbox, SandboxConfig, ContainerResult } from './container-manager.js';
import { ParallelToolOrchestrator, ToolCall } from '../tools/parallel-orchestrator.js';
import path from 'path';
import { promises as fs } from 'fs';
import crypto from 'crypto';

export interface SandboxExecutorConfig {
  enableSandbox?: boolean;
  defaultImage?: string;
  languageImages?: Record<string, string>;
  persistentSandboxes?: boolean;
  maxSandboxes?: number;
  resourceLimits?: {
    memory?: string;
    cpu?: string;
    disk?: string;
  };
  allowedCommands?: string[];
  blockedCommands?: string[];
}

export interface ExecutionContext {
  language?: string;
  dependencies?: string[];
  files?: Array<{ path: string; content: string }>;
  environment?: Record<string, string>;
  timeout?: number;
  workdir?: string;
}

export interface SandboxedToolCall extends ToolCall {
  sandbox?: boolean;
  context?: ExecutionContext;
}

export class SandboxExecutor extends EventEmitter {
  private config: Required<SandboxExecutorConfig>;
  private containerManager: ContainerManager;
  private sandboxPool: Map<string, Sandbox> = new Map();
  private executionHistory: Map<string, ContainerResult> = new Map();

  constructor(config: SandboxExecutorConfig = {}) {
    super();
    this.config = {
      enableSandbox: true,
      defaultImage: 'alpine:latest',
      languageImages: {
        javascript: 'node:18-alpine',
        python: 'python:3.11-alpine',
        ruby: 'ruby:3.2-alpine',
        go: 'golang:1.21-alpine',
        rust: 'rust:1.73-alpine',
        java: 'openjdk:17-alpine',
        shell: 'alpine:latest'
      },
      persistentSandboxes: false,
      maxSandboxes: 5,
      resourceLimits: {
        memory: '512m',
        cpu: '0.5',
        disk: '100m'
      },
      allowedCommands: [],
      blockedCommands: [
        'rm -rf /',
        'fork bomb',
        ':(){ :|:& };:',
        'dd if=/dev/zero',
        'mkfs',
        'shutdown',
        'reboot'
      ],
      ...config
    };

    this.containerManager = new ContainerManager({
      image: this.config.defaultImage
    });

    this.setupEventHandlers();
  }

  private setupEventHandlers(): void {
    this.containerManager.on('container:stdout', (data) => {
      this.emit('execution:output', data);
    });

    this.containerManager.on('container:stderr', (data) => {
      this.emit('execution:error', data);
    });

    this.containerManager.on('container:completed', (data) => {
      this.emit('execution:completed', data);
    });
  }

  // Execute tool in sandbox
  async executeToolSandboxed(tool: SandboxedToolCall): Promise<any> {
    if (!this.config.enableSandbox || tool.sandbox === false) {
      // Execute without sandbox
      return this.executeUnsandboxed(tool);
    }

    const context = tool.context || {};
    const image = this.selectImage(context.language);
    
    // Validate command
    if (!this.isCommandAllowed(tool.name)) {
      throw new Error(`Command ${tool.name} is not allowed in sandbox`);
    }

    try {
      // Prepare sandbox environment
      const sandboxDir = await this.prepareSandboxEnvironment(tool, context);
      
      // Build execution command
      const command = this.buildExecutionCommand(tool, context);
      
      // Execute in container
      const result = await this.containerManager.execute(command, {
        image,
        memory: this.config.resourceLimits.memory,
        cpu: this.config.resourceLimits.cpu,
        timeout: context.timeout || 30000,
        network: 'none',
        volumes: [{
          host: sandboxDir,
          container: '/workspace',
          readonly: false
        }],
        workdir: context.workdir || '/workspace',
        environment: context.environment
      });

      // Store execution history
      this.executionHistory.set(tool.id, result);

      // Parse and return result
      return this.parseExecutionResult(result);

    } catch (error) {
      this.emit('execution:failed', {
        tool: tool.id,
        error
      });
      throw error;
    }
  }

  private selectImage(language?: string): string {
    if (!language) {
      return this.config.defaultImage;
    }

    return this.config.languageImages[language] || this.config.defaultImage;
  }

  private isCommandAllowed(command: string): boolean {
    // Check blocked commands
    for (const blocked of this.config.blockedCommands) {
      if (command.includes(blocked)) {
        return false;
      }
    }

    // Check allowed commands if specified
    if (this.config.allowedCommands.length > 0) {
      return this.config.allowedCommands.some(allowed => 
        command.startsWith(allowed)
      );
    }

    return true;
  }

  private async prepareSandboxEnvironment(
    tool: SandboxedToolCall,
    context: ExecutionContext
  ): Promise<string> {
    const sandboxDir = path.join(
      '/tmp',
      `smith-sandbox-${crypto.randomUUID()}`
    );

    await fs.mkdir(sandboxDir, { recursive: true });

    // Write files if provided
    if (context.files) {
      for (const file of context.files) {
        const filePath = path.join(sandboxDir, file.path);
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, file.content);
      }
    }

    // Install dependencies if needed
    if (context.dependencies && context.dependencies.length > 0) {
      await this.installDependencies(sandboxDir, context);
    }

    return sandboxDir;
  }

  private async installDependencies(
    sandboxDir: string,
    context: ExecutionContext
  ): Promise<void> {
    const language = context.language || 'javascript';
    
    switch (language) {
      case 'javascript':
      case 'typescript':
        // Create package.json
        const packageJson = {
          name: 'sandbox-project',
          version: '1.0.0',
          dependencies: context.dependencies!.reduce((deps, dep) => {
            const [name, version] = dep.split('@');
            deps[name] = version || 'latest';
            return deps;
          }, {} as Record<string, string>)
        };
        
        await fs.writeFile(
          path.join(sandboxDir, 'package.json'),
          JSON.stringify(packageJson, null, 2)
        );
        break;

      case 'python':
        // Create requirements.txt
        await fs.writeFile(
          path.join(sandboxDir, 'requirements.txt'),
          context.dependencies!.join('\n')
        );
        break;

      case 'ruby':
        // Create Gemfile
        const gemfile = context.dependencies!
          .map(dep => `gem '${dep}'`)
          .join('\n');
        await fs.writeFile(
          path.join(sandboxDir, 'Gemfile'),
          `source 'https://rubygems.org'\n${gemfile}`
        );
        break;
    }
  }

  private buildExecutionCommand(
    tool: SandboxedToolCall,
    context: ExecutionContext
  ): string {
    const language = context.language || 'shell';
    
    // Build command based on language
    switch (language) {
      case 'javascript':
        return `node -e "${tool.parameters.code || ''}"`;
      
      case 'python':
        return `python -c "${tool.parameters.code || ''}"`;
      
      case 'ruby':
        return `ruby -e "${tool.parameters.code || ''}"`;
      
      case 'go':
        return `go run main.go`;
      
      case 'shell':
      default:
        return tool.parameters.command || tool.name;
    }
  }

  private parseExecutionResult(result: ContainerResult): any {
    // Try to parse JSON output
    try {
      return JSON.parse(result.stdout);
    } catch {
      // Return raw output if not JSON
      return {
        output: result.stdout,
        error: result.stderr,
        exitCode: result.exitCode,
        duration: result.duration
      };
    }
  }

  private async executeUnsandboxed(tool: ToolCall): Promise<any> {
    // Fallback to regular execution
    // This would integrate with existing tool execution logic
    return {
      warning: 'Executed without sandbox',
      tool: tool.name,
      parameters: tool.parameters
    };
  }

  // Execute multiple tools with sandboxing
  async executeTools(tools: SandboxedToolCall[]): Promise<Map<string, any>> {
    const orchestrator = new ParallelToolOrchestrator({
      maxConcurrency: 3 // Limit concurrent sandboxes
    });

    // Wrap tools with sandbox execution
    const wrappedTools = tools.map(tool => ({
      ...tool,
      execute: async () => this.executeToolSandboxed(tool)
    }));

    // Build and execute plan
    const plan = await orchestrator.buildExecutionPlan(wrappedTools);
    const results = await orchestrator.execute(plan);

    // Convert results
    const finalResults = new Map<string, any>();
    for (const [id, result] of results) {
      if (result.status === 'success') {
        finalResults.set(id, result.result);
      } else {
        finalResults.set(id, { error: result.error?.message });
      }
    }

    return finalResults;
  }

  // Get or create persistent sandbox
  async getOrCreateSandbox(
    name: string,
    config?: SandboxConfig
  ): Promise<Sandbox> {
    if (!this.config.persistentSandboxes) {
      throw new Error('Persistent sandboxes are disabled');
    }

    // Check pool
    let sandbox = this.sandboxPool.get(name);
    
    if (!sandbox) {
      // Check pool size
      if (this.sandboxPool.size >= this.config.maxSandboxes) {
        // Evict oldest sandbox
        const oldest = this.sandboxPool.keys().next().value;
        const oldSandbox = this.sandboxPool.get(oldest);
        await oldSandbox?.destroy();
        this.sandboxPool.delete(oldest);
      }

      // Create new sandbox
      sandbox = await this.containerManager.createSandbox(config);
      this.sandboxPool.set(name, sandbox);
    }

    return sandbox;
  }

  // Execute code in persistent sandbox
  async executeInSandbox(
    sandboxName: string,
    code: string,
    language: string = 'javascript'
  ): Promise<any> {
    const sandbox = await this.getOrCreateSandbox(sandboxName, {
      image: this.config.languageImages[language]
    });

    const command = this.buildExecutionCommand(
      { 
        id: crypto.randomUUID(),
        name: 'execute',
        parameters: { code }
      } as SandboxedToolCall,
      { language }
    );

    const result = await sandbox.execute(command);
    return this.parseExecutionResult(result);
  }

  // Cleanup sandboxes
  async cleanupSandboxes(): Promise<void> {
    const promises: Promise<void>[] = [];
    
    for (const sandbox of this.sandboxPool.values()) {
      promises.push(sandbox.destroy());
    }

    await Promise.all(promises);
    this.sandboxPool.clear();
  }

  // Get execution history
  getExecutionHistory(toolId?: string): ContainerResult[] | ContainerResult | undefined {
    if (toolId) {
      return this.executionHistory.get(toolId);
    }
    return Array.from(this.executionHistory.values());
  }

  // Clear history
  clearHistory(): void {
    this.executionHistory.clear();
  }

  // Destroy executor
  async destroy(): Promise<void> {
    await this.cleanupSandboxes();
    await this.containerManager.destroy();
    this.clearHistory();
    this.removeAllListeners();
  }
}

// Security policy for sandboxed execution
export class SecurityPolicy {
  private rules: Map<string, any> = new Map();

  constructor() {
    this.setDefaultRules();
  }

  private setDefaultRules(): void {
    // Network access
    this.rules.set('network.enabled', false);
    this.rules.set('network.allowedHosts', []);
    
    // File system access
    this.rules.set('filesystem.readonly', true);
    this.rules.set('filesystem.allowedPaths', ['/tmp', '/workspace']);
    
    // Resource limits
    this.rules.set('resources.maxMemory', '512m');
    this.rules.set('resources.maxCpu', '0.5');
    this.rules.set('resources.maxDisk', '100m');
    this.rules.set('resources.maxProcesses', 10);
    
    // Execution limits
    this.rules.set('execution.maxTimeout', 30000);
    this.rules.set('execution.allowedLanguages', [
      'javascript', 'python', 'shell'
    ]);
    
    // Security features
    this.rules.set('security.dropCapabilities', ['ALL']);
    this.rules.set('security.noNewPrivileges', true);
    this.rules.set('security.readOnlyRootfs', true);
  }

  getRule(key: string): any {
    return this.rules.get(key);
  }

  setRule(key: string, value: any): void {
    this.rules.set(key, value);
  }

  validateExecution(context: ExecutionContext): boolean {
    // Validate language
    const allowedLanguages = this.rules.get('execution.allowedLanguages');
    if (context.language && !allowedLanguages.includes(context.language)) {
      return false;
    }

    // Validate timeout
    const maxTimeout = this.rules.get('execution.maxTimeout');
    if (context.timeout && context.timeout > maxTimeout) {
      return false;
    }

    return true;
  }

  toContainerConfig(): Partial<SandboxConfig> {
    return {
      network: this.rules.get('network.enabled') ? 'bridge' : 'none',
      memory: this.rules.get('resources.maxMemory'),
      cpu: this.rules.get('resources.maxCpu'),
      timeout: this.rules.get('execution.maxTimeout'),
      securityOpts: ['no-new-privileges'],
      capabilities: {
        drop: this.rules.get('security.dropCapabilities')
      }
    };
  }
}