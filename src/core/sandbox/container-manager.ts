import { EventEmitter } from 'events';
import { spawn, ChildProcess } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';

export interface ContainerConfig {
  runtime?: 'docker' | 'podman';
  image?: string;
  memory?: string;
  cpu?: string;
  timeout?: number;
  network?: 'none' | 'bridge' | 'host';
  volumes?: Array<{ host: string; container: string; readonly?: boolean }>;
  environment?: Record<string, string>;
  workdir?: string;
  user?: string;
  securityOpts?: string[];
  capabilities?: {
    add?: string[];
    drop?: string[];
  };
}

export interface ContainerResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  duration: number;
  containerId?: string;
  killed?: boolean;
}

export interface SandboxConfig extends ContainerConfig {
  autoRemove?: boolean;
  logOutput?: boolean;
  maxOutputSize?: number;
  healthCheck?: {
    interval?: number;
    timeout?: number;
    retries?: number;
  };
}

export class ContainerManager extends EventEmitter {
  private runtime: 'docker' | 'podman';
  private defaultImage: string;
  private runningContainers: Map<string, ChildProcess> = new Map();
  private containerStats: Map<string, any> = new Map();

  constructor(config: ContainerConfig = {}) {
    super();
    this.runtime = config.runtime || this.detectRuntime();
    this.defaultImage = config.image || 'alpine:latest';
  }

  private detectRuntime(): 'docker' | 'podman' {
    // Try to detect available runtime
    try {
      const dockerCheck = spawn('docker', ['--version']);
      dockerCheck.on('error', () => {});
      return 'docker';
    } catch {
      try {
        const podmanCheck = spawn('podman', ['--version']);
        podmanCheck.on('error', () => {});
        return 'podman';
      } catch {
        throw new Error('No container runtime found. Install Docker or Podman.');
      }
    }
  }

  // Execute command in sandbox
  async execute(
    command: string | string[],
    config: SandboxConfig = {}
  ): Promise<ContainerResult> {
    const containerId = `smith-sandbox-${randomUUID().slice(0, 8)}`;
    const startTime = Date.now();

    const sandboxConfig: SandboxConfig = {
      image: this.defaultImage,
      memory: '512m',
      cpu: '0.5',
      timeout: 30000,
      network: 'none',
      autoRemove: true,
      logOutput: true,
      maxOutputSize: 1024 * 1024, // 1MB
      ...config
    };

    try {
      // Build container run command
      const runArgs = this.buildRunCommand(containerId, command, sandboxConfig);
      
      this.emit('container:starting', {
        id: containerId,
        command,
        config: sandboxConfig
      });

      // Execute in container
      const result = await this.runContainer(containerId, runArgs, sandboxConfig);

      const duration = Date.now() - startTime;
      
      this.emit('container:completed', {
        id: containerId,
        duration,
        exitCode: result.exitCode
      });

      return {
        ...result,
        duration,
        containerId
      };

    } catch (error: any) {
      this.emit('container:error', {
        id: containerId,
        error: error.message
      });
      throw error;
    } finally {
      // Cleanup if needed
      if (!sandboxConfig.autoRemove) {
        await this.cleanup(containerId);
      }
    }
  }

  private buildRunCommand(
    containerId: string,
    command: string | string[],
    config: SandboxConfig
  ): string[] {
    const args: string[] = ['run'];

    // Basic flags
    args.push('--name', containerId);
    
    if (config.autoRemove) {
      args.push('--rm');
    }

    // Resource limits
    if (config.memory) {
      args.push('--memory', config.memory);
    }

    if (config.cpu) {
      args.push('--cpus', config.cpu);
    }

    // Network
    if (config.network) {
      args.push('--network', config.network);
    }

    // Security options
    args.push('--security-opt', 'no-new-privileges');
    args.push('--cap-drop', 'ALL');

    if (config.securityOpts) {
      for (const opt of config.securityOpts) {
        args.push('--security-opt', opt);
      }
    }

    // Capabilities
    if (config.capabilities?.add) {
      for (const cap of config.capabilities.add) {
        args.push('--cap-add', cap);
      }
    }

    if (config.capabilities?.drop) {
      for (const cap of config.capabilities.drop) {
        args.push('--cap-drop', cap);
      }
    }

    // User
    if (config.user) {
      args.push('--user', config.user);
    } else {
      // Run as non-root by default
      args.push('--user', '1000:1000');
    }

    // Working directory
    if (config.workdir) {
      args.push('--workdir', config.workdir);
    }

    // Environment variables
    if (config.environment) {
      for (const [key, value] of Object.entries(config.environment)) {
        args.push('--env', `${key}=${value}`);
      }
    }

    // Volumes
    if (config.volumes) {
      for (const volume of config.volumes) {
        const mode = volume.readonly ? 'ro' : 'rw';
        args.push('--volume', `${volume.host}:${volume.container}:${mode}`);
      }
    }

    // Read-only root filesystem
    args.push('--read-only');

    // Temp directories for writable space
    args.push('--tmpfs', '/tmp:rw,noexec,nosuid,size=100m');

    // Image
    args.push(config.image!);

    // Command
    if (Array.isArray(command)) {
      args.push(...command);
    } else {
      args.push('sh', '-c', command);
    }

    return args;
  }

  private runContainer(
    containerId: string,
    args: string[],
    config: SandboxConfig
  ): Promise<ContainerResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.runtime, args);
      
      let stdout = '';
      let stderr = '';
      let killed = false;

      // Store process reference
      this.runningContainers.set(containerId, child);

      // Handle stdout
      child.stdout.on('data', (data) => {
        const chunk = data.toString();
        if (stdout.length + chunk.length <= config.maxOutputSize!) {
          stdout += chunk;
          if (config.logOutput) {
            this.emit('container:stdout', { id: containerId, data: chunk });
          }
        }
      });

      // Handle stderr
      child.stderr.on('data', (data) => {
        const chunk = data.toString();
        if (stderr.length + chunk.length <= config.maxOutputSize!) {
          stderr += chunk;
          if (config.logOutput) {
            this.emit('container:stderr', { id: containerId, data: chunk });
          }
        }
      });

      // Set timeout
      const timer = setTimeout(() => {
        killed = true;
        child.kill('SIGTERM');
        setTimeout(() => {
          if (child.killed === false) {
            child.kill('SIGKILL');
          }
        }, 5000);
      }, config.timeout!);

      // Handle completion
      child.on('close', (code) => {
        clearTimeout(timer);
        this.runningContainers.delete(containerId);
        
        resolve({
          exitCode: code || 0,
          stdout,
          stderr,
          duration: 0,
          killed
        });
      });

      // Handle errors
      child.on('error', (error) => {
        clearTimeout(timer);
        this.runningContainers.delete(containerId);
        reject(error);
      });
    });
  }

  // Create persistent sandbox environment
  async createSandbox(config: SandboxConfig = {}): Promise<Sandbox> {
    const sandbox = new Sandbox(this, config);
    await sandbox.initialize();
    return sandbox;
  }

  // Pull image if not exists
  async pullImage(image: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.runtime, ['pull', image]);
      
      child.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`Failed to pull image ${image}`));
        }
      });

      child.on('error', reject);
    });
  }

  // Build custom image
  async buildImage(dockerfile: string, tag: string): Promise<void> {
    const buildDir = path.join('/tmp', `smith-build-${randomUUID()}`);
    
    try {
      // Create build directory
      await fs.mkdir(buildDir, { recursive: true });
      
      // Write Dockerfile
      await fs.writeFile(path.join(buildDir, 'Dockerfile'), dockerfile);

      // Build image
      return new Promise((resolve, reject) => {
        const child = spawn(this.runtime, [
          'build',
          '-t', tag,
          '-f', path.join(buildDir, 'Dockerfile'),
          buildDir
        ]);

        child.on('close', (code) => {
          if (code === 0) {
            resolve();
          } else {
            reject(new Error(`Failed to build image ${tag}`));
          }
        });

        child.on('error', reject);
      });
    } finally {
      // Cleanup build directory
      await fs.rm(buildDir, { recursive: true, force: true });
    }
  }

  // Get container stats
  async getStats(containerId: string): Promise<any> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.runtime, [
        'stats',
        '--no-stream',
        '--format', 'json',
        containerId
      ]);

      let output = '';
      
      child.stdout.on('data', (data) => {
        output += data.toString();
      });

      child.on('close', (code) => {
        if (code === 0) {
          try {
            const stats = JSON.parse(output);
            this.containerStats.set(containerId, stats);
            resolve(stats);
          } catch (error) {
            reject(error);
          }
        } else {
          reject(new Error(`Failed to get stats for ${containerId}`));
        }
      });

      child.on('error', reject);
    });
  }

  // Cleanup container
  async cleanup(containerId: string): Promise<void> {
    const child = this.runningContainers.get(containerId);
    
    if (child) {
      child.kill('SIGTERM');
      this.runningContainers.delete(containerId);
    }

    // Force remove container
    return new Promise((resolve) => {
      const removeChild = spawn(this.runtime, ['rm', '-f', containerId]);
      removeChild.on('close', () => resolve());
      removeChild.on('error', () => resolve());
    });
  }

  // Cleanup all containers
  async cleanupAll(): Promise<void> {
    const promises: Promise<void>[] = [];
    
    for (const [containerId] of this.runningContainers) {
      promises.push(this.cleanup(containerId));
    }

    await Promise.all(promises);
  }

  // Destroy manager
  async destroy(): Promise<void> {
    await this.cleanupAll();
    this.removeAllListeners();
  }
}

// Persistent sandbox environment
export class Sandbox extends EventEmitter {
  private manager: ContainerManager;
  private config: SandboxConfig;
  private containerId?: string;
  private process?: ChildProcess;
  private initialized = false;

  constructor(manager: ContainerManager, config: SandboxConfig = {}) {
    super();
    this.manager = manager;
    this.config = {
      image: 'node:18-alpine',
      memory: '1g',
      cpu: '1',
      network: 'bridge',
      autoRemove: false,
      ...config
    };
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;

    this.containerId = `smith-persistent-${randomUUID().slice(0, 8)}`;
    
    // Start container in detached mode
    const args = [
      'run',
      '-d',
      '--name', this.containerId,
      '--memory', this.config.memory!,
      '--cpus', this.config.cpu!,
      '--network', this.config.network!,
      '--security-opt', 'no-new-privileges',
      '--cap-drop', 'ALL',
      '--read-only',
      '--tmpfs', '/tmp:rw,noexec,nosuid,size=200m',
      this.config.image!,
      'sh', '-c', 'while true; do sleep 1; done'
    ];

    return new Promise((resolve, reject) => {
      const child = spawn(this.manager['runtime'], args);
      
      child.on('close', (code) => {
        if (code === 0) {
          this.initialized = true;
          this.emit('sandbox:ready', { id: this.containerId });
          resolve();
        } else {
          reject(new Error('Failed to initialize sandbox'));
        }
      });

      child.on('error', reject);
    });
  }

  async execute(command: string | string[]): Promise<ContainerResult> {
    if (!this.initialized || !this.containerId) {
      throw new Error('Sandbox not initialized');
    }

    const startTime = Date.now();
    
    // Execute command in running container
    const args = ['exec', this.containerId];
    
    if (Array.isArray(command)) {
      args.push(...command);
    } else {
      args.push('sh', '-c', command);
    }

    return new Promise((resolve, reject) => {
      const child = spawn(this.manager['runtime'], args);
      
      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (data) => {
        stdout += data.toString();
      });

      child.stderr.on('data', (data) => {
        stderr += data.toString();
      });

      child.on('close', (code) => {
        resolve({
          exitCode: code || 0,
          stdout,
          stderr,
          duration: Date.now() - startTime,
          containerId: this.containerId
        });
      });

      child.on('error', reject);
    });
  }

  async copyTo(localPath: string, containerPath: string): Promise<void> {
    if (!this.containerId) {
      throw new Error('Sandbox not initialized');
    }

    return new Promise((resolve, reject) => {
      const child = spawn(this.manager['runtime'], [
        'cp',
        localPath,
        `${this.containerId}:${containerPath}`
      ]);

      child.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error('Failed to copy file to sandbox'));
        }
      });

      child.on('error', reject);
    });
  }

  async copyFrom(containerPath: string, localPath: string): Promise<void> {
    if (!this.containerId) {
      throw new Error('Sandbox not initialized');
    }

    return new Promise((resolve, reject) => {
      const child = spawn(this.manager['runtime'], [
        'cp',
        `${this.containerId}:${containerPath}`,
        localPath
      ]);

      child.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error('Failed to copy file from sandbox'));
        }
      });

      child.on('error', reject);
    });
  }

  async destroy(): Promise<void> {
    if (this.containerId) {
      await this.manager.cleanup(this.containerId);
      this.containerId = undefined;
      this.initialized = false;
    }
    this.removeAllListeners();
  }
}