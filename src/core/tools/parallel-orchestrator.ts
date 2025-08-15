import { EventEmitter } from 'events';
import { Worker } from 'worker_threads';
import pLimit from 'p-limit';

export interface ToolCall {
  id: string;
  name: string;
  parameters: any;
  dependencies?: string[];
  priority?: number;
  timeout?: number;
  retryable?: boolean;
  metadata?: any;
}

export interface ToolResult {
  id: string;
  name: string;
  result?: any;
  error?: Error;
  duration: number;
  retries: number;
  status: 'success' | 'failed' | 'timeout' | 'skipped';
}

export interface ExecutionPlan {
  tools: ToolCall[];
  dag: Map<string, Set<string>>;
  executionOrder: string[][];
  estimatedDuration?: number;
}

export interface OrchestratorConfig {
  maxConcurrency?: number;
  defaultTimeout?: number;
  enableWorkers?: boolean;
  workerPoolSize?: number;
  retryAttempts?: number;
  retryDelay?: number;
  debug?: boolean;
}

export class ParallelToolOrchestrator extends EventEmitter {
  private config: OrchestratorConfig;
  private executionQueue: Map<string, ToolCall> = new Map();
  private results: Map<string, ToolResult> = new Map();
  private inProgress: Set<string> = new Set();
  private workerPool: Worker[] = [];
  private limiter: any;

  constructor(config: OrchestratorConfig = {}) {
    super();
    this.config = {
      maxConcurrency: 5,
      defaultTimeout: 30000,
      enableWorkers: false,
      workerPoolSize: 4,
      retryAttempts: 3,
      retryDelay: 1000,
      debug: false,
      ...config
    };

    // Create concurrency limiter
    this.limiter = pLimit(this.config.maxConcurrency!);

    // Initialize worker pool if enabled
    if (this.config.enableWorkers) {
      this.initializeWorkerPool();
    }
  }

  private initializeWorkerPool(): void {
    // Worker pool initialization would go here
    // For now, we'll use direct execution
  }

  // Build execution plan from tool calls
  async buildExecutionPlan(tools: ToolCall[]): Promise<ExecutionPlan> {
    // Build dependency graph
    const dag = this.buildDAG(tools);
    
    // Detect cycles
    if (this.hasCycle(dag)) {
      throw new Error('Circular dependencies detected in tool calls');
    }

    // Calculate execution order (topological sort with parallel levels)
    const executionOrder = this.topologicalSort(tools, dag);

    // Estimate duration based on dependencies and parallelism
    const estimatedDuration = this.estimateDuration(executionOrder, tools);

    const plan: ExecutionPlan = {
      tools,
      dag,
      executionOrder,
      estimatedDuration
    };

    this.emit('plan:created', plan);
    return plan;
  }

  private buildDAG(tools: ToolCall[]): Map<string, Set<string>> {
    const dag = new Map<string, Set<string>>();

    // Initialize all nodes
    for (const tool of tools) {
      dag.set(tool.id, new Set<string>());
    }

    // Add edges based on dependencies
    for (const tool of tools) {
      if (tool.dependencies) {
        for (const dep of tool.dependencies) {
          const depSet = dag.get(dep);
          if (depSet) {
            depSet.add(tool.id);
          } else {
            throw new Error(`Dependency ${dep} not found for tool ${tool.id}`);
          }
        }
      }
    }

    return dag;
  }

  private hasCycle(dag: Map<string, Set<string>>): boolean {
    const visited = new Set<string>();
    const recursionStack = new Set<string>();

    const hasCycleDFS = (node: string): boolean => {
      visited.add(node);
      recursionStack.add(node);

      const neighbors = dag.get(node) || new Set();
      for (const neighbor of neighbors) {
        if (!visited.has(neighbor)) {
          if (hasCycleDFS(neighbor)) {
            return true;
          }
        } else if (recursionStack.has(neighbor)) {
          return true;
        }
      }

      recursionStack.delete(node);
      return false;
    };

    for (const node of dag.keys()) {
      if (!visited.has(node)) {
        if (hasCycleDFS(node)) {
          return true;
        }
      }
    }

    return false;
  }

  private topologicalSort(
    tools: ToolCall[],
    dag: Map<string, Set<string>>
  ): string[][] {
    const inDegree = new Map<string, number>();
    const levels: string[][] = [];

    // Calculate in-degrees
    for (const tool of tools) {
      inDegree.set(tool.id, 0);
    }

    for (const tool of tools) {
      if (tool.dependencies) {
        for (const dep of tool.dependencies) {
          inDegree.set(tool.id, (inDegree.get(tool.id) || 0) + 1);
        }
      }
    }

    // Process nodes level by level
    while (inDegree.size > 0) {
      const currentLevel: string[] = [];

      // Find all nodes with in-degree 0
      for (const [node, degree] of inDegree) {
        if (degree === 0) {
          currentLevel.push(node);
        }
      }

      if (currentLevel.length === 0 && inDegree.size > 0) {
        throw new Error('Unable to resolve dependencies - possible circular reference');
      }

      // Remove processed nodes and update in-degrees
      for (const node of currentLevel) {
        inDegree.delete(node);
        const dependents = dag.get(node) || new Set();
        
        for (const dependent of dependents) {
          const currentDegree = inDegree.get(dependent);
          if (currentDegree !== undefined) {
            inDegree.set(dependent, currentDegree - 1);
          }
        }
      }

      if (currentLevel.length > 0) {
        levels.push(currentLevel);
      }
    }

    return levels;
  }

  private estimateDuration(
    executionOrder: string[][],
    tools: ToolCall[]
  ): number {
    let totalDuration = 0;
    const toolMap = new Map(tools.map(t => [t.id, t]));

    for (const level of executionOrder) {
      // Each level executes in parallel, so take the max duration
      let levelDuration = 0;
      
      for (const toolId of level) {
        const tool = toolMap.get(toolId);
        if (tool) {
          const toolDuration = tool.timeout || this.config.defaultTimeout!;
          levelDuration = Math.max(levelDuration, toolDuration);
        }
      }
      
      totalDuration += levelDuration;
    }

    return totalDuration;
  }

  // Execute the plan
  async execute(plan: ExecutionPlan): Promise<Map<string, ToolResult>> {
    this.results.clear();
    this.inProgress.clear();

    const toolMap = new Map(plan.tools.map(t => [t.id, t]));
    const startTime = Date.now();

    this.emit('execution:start', {
      tools: plan.tools.length,
      levels: plan.executionOrder.length,
      estimatedDuration: plan.estimatedDuration
    });

    try {
      // Execute each level in sequence
      for (let levelIndex = 0; levelIndex < plan.executionOrder.length; levelIndex++) {
        const level = plan.executionOrder[levelIndex];
        
        this.emit('level:start', {
          level: levelIndex,
          tools: level
        });

        // Execute tools in parallel within each level
        const levelPromises = level.map(toolId => {
          const tool = toolMap.get(toolId);
          if (!tool) {
            return Promise.resolve();
          }

          // Use limiter to control concurrency
          return this.limiter(() => this.executeTool(tool));
        });

        // Wait for all tools in this level to complete
        await Promise.all(levelPromises);

        this.emit('level:complete', {
          level: levelIndex,
          results: level.map(id => this.results.get(id))
        });
      }

      const duration = Date.now() - startTime;
      this.emit('execution:complete', {
        duration,
        results: this.results
      });

      return this.results;

    } catch (error) {
      this.emit('execution:error', { error });
      throw error;
    }
  }

  private async executeTool(tool: ToolCall): Promise<void> {
    const startTime = Date.now();
    this.inProgress.add(tool.id);
    
    this.emit('tool:start', {
      id: tool.id,
      name: tool.name
    });

    let retries = 0;
    let lastError: Error | undefined;

    while (retries <= (tool.retryable ? this.config.retryAttempts! : 0)) {
      try {
        // Check if dependencies succeeded
        if (tool.dependencies) {
          const depsFailed = tool.dependencies.some(depId => {
            const depResult = this.results.get(depId);
            return depResult?.status === 'failed';
          });

          if (depsFailed) {
            throw new Error(`Dependencies failed for tool ${tool.id}`);
          }
        }

        // Execute with timeout
        const result = await this.executeWithTimeout(
          tool,
          tool.timeout || this.config.defaultTimeout!
        );

        // Store successful result
        this.results.set(tool.id, {
          id: tool.id,
          name: tool.name,
          result,
          duration: Date.now() - startTime,
          retries,
          status: 'success'
        });

        this.emit('tool:complete', {
          id: tool.id,
          name: tool.name,
          duration: Date.now() - startTime
        });

        break; // Success, exit retry loop

      } catch (error: any) {
        lastError = error;
        retries++;

        if (retries <= (tool.retryable ? this.config.retryAttempts! : 0)) {
          this.emit('tool:retry', {
            id: tool.id,
            name: tool.name,
            attempt: retries,
            error: error.message
          });

          // Exponential backoff
          const delay = this.config.retryDelay! * Math.pow(2, retries - 1);
          await this.delay(delay);
        }
      }
    }

    // If we got here and still have an error, the tool failed
    if (lastError) {
      this.results.set(tool.id, {
        id: tool.id,
        name: tool.name,
        error: lastError,
        duration: Date.now() - startTime,
        retries,
        status: lastError.message.includes('timeout') ? 'timeout' : 'failed'
      });

      this.emit('tool:failed', {
        id: tool.id,
        name: tool.name,
        error: lastError.message,
        retries
      });
    }

    this.inProgress.delete(tool.id);
  }

  private async executeWithTimeout(
    tool: ToolCall,
    timeout: number
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Tool ${tool.name} timed out after ${timeout}ms`));
      }, timeout);

      // Simulate tool execution (replace with actual tool execution)
      this.performToolExecution(tool)
        .then(result => {
          clearTimeout(timer);
          resolve(result);
        })
        .catch(error => {
          clearTimeout(timer);
          reject(error);
        });
    });
  }

  private async performToolExecution(tool: ToolCall): Promise<any> {
    // This would be replaced with actual tool execution logic
    // For now, simulate with a delay
    await this.delay(Math.random() * 1000);
    
    if (Math.random() > 0.9 && tool.retryable) {
      throw new Error(`Simulated error for tool ${tool.name}`);
    }

    return {
      toolId: tool.id,
      result: `Result for ${tool.name}`,
      timestamp: Date.now()
    };
  }

  // Adaptive execution based on results
  async executeAdaptive(tools: ToolCall[]): Promise<Map<string, ToolResult>> {
    const plan = await this.buildExecutionPlan(tools);
    const results = new Map<string, ToolResult>();

    for (const level of plan.executionOrder) {
      const levelTools = level.map(id => 
        tools.find(t => t.id === id)!
      ).filter(Boolean);

      // Analyze previous results to adapt execution
      const adaptedTools = this.adaptExecution(levelTools, results);
      
      // Execute adapted tools
      const levelPlan = await this.buildExecutionPlan(adaptedTools);
      const levelResults = await this.execute(levelPlan);

      // Merge results
      for (const [id, result] of levelResults) {
        results.set(id, result);
      }

      // Check if we should continue based on results
      if (this.shouldStopExecution(results)) {
        this.emit('execution:early-stop', { reason: 'critical-failure' });
        break;
      }
    }

    return results;
  }

  private adaptExecution(
    tools: ToolCall[],
    previousResults: Map<string, ToolResult>
  ): ToolCall[] {
    return tools.map(tool => {
      // Increase timeout for tools that previously timed out
      const prevResult = previousResults.get(tool.id);
      if (prevResult?.status === 'timeout') {
        return {
          ...tool,
          timeout: (tool.timeout || this.config.defaultTimeout!) * 2
        };
      }

      // Skip tools whose dependencies failed
      if (tool.dependencies) {
        const depsFailed = tool.dependencies.some(depId => {
          const depResult = previousResults.get(depId);
          return depResult?.status === 'failed';
        });

        if (depsFailed) {
          return { ...tool, skip: true } as any;
        }
      }

      return tool;
    }).filter((tool: any) => !tool.skip);
  }

  private shouldStopExecution(results: Map<string, ToolResult>): boolean {
    // Stop if critical tools failed
    const criticalFailures = Array.from(results.values()).filter(
      r => r.status === 'failed' && r.metadata?.critical
    );

    return criticalFailures.length > 0;
  }

  // Utility methods
  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Public API
  getResults(): Map<string, ToolResult> {
    return new Map(this.results);
  }

  getInProgress(): string[] {
    return Array.from(this.inProgress);
  }

  isExecuting(): boolean {
    return this.inProgress.size > 0;
  }

  async cancelExecution(): Promise<void> {
    // Cancel all in-progress tools
    for (const toolId of this.inProgress) {
      this.results.set(toolId, {
        id: toolId,
        name: '',
        duration: 0,
        retries: 0,
        status: 'skipped'
      });
    }
    this.inProgress.clear();
    this.emit('execution:cancelled');
  }

  // Cleanup
  destroy(): void {
    this.cancelExecution();
    this.results.clear();
    this.executionQueue.clear();
    this.removeAllListeners();
    
    // Clean up worker pool
    for (const worker of this.workerPool) {
      worker.terminate();
    }
    this.workerPool = [];
  }
}