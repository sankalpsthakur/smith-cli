/**
 * Smith CLI Comprehensive Logging System
 * 
 * This module provides a complete logging and tracing solution for Smith CLI
 * with advanced features including:
 * 
 * - Distributed tracing with correlation IDs
 * - Performance-aware logging with zero-allocation hot paths
 * - Component-specific instrumentation
 * - Real-time log analysis and pattern detection
 * - Memory leak and async coordination monitoring
 * - Configurable logging levels and features
 * - Comprehensive test suite
 * 
 * Usage:
 * ```typescript
 * import { initializeLoggingSystem, getComponentLogger } from './core/tracing';
 * 
 * // Initialize the logging system
 * await initializeLoggingSystem();
 * 
 * // Use component-specific logger
 * const logger = getComponentLogger('provider');
 * logger.info('Provider request started', { provider: 'openai' });
 * ```
 */

// Core tracing infrastructure
export { 
  TraceContext, 
  TraceSpan, 
  TraceMetrics,
  getTraceManager, 
  traced 
} from './trace-context.js';

// Enhanced logging
export { 
  EnhancedLogger,
  LogEntry,
  LogLevel,
  Component,
  LoggerConfig,
  getEnhancedLogger,
  createComponentLogger,
  resetEnhancedLogger
} from './enhanced-logger.js';

// Provider instrumentation
export {
  ProviderRouterLogger,
  ProviderRequestLog,
  ProviderHealthLog,
  ProviderStreamingLog,
  getProviderRouterLogger,
  resetProviderRouterLogger
} from '../providers/enhanced-router-logger.js';

// MCP monitoring
export {
  MCPLogger,
  MCPServerLog,
  MCPToolExecutionLog,
  MCPCommunicationLog,
  MCPHealthMetrics,
  getMCPLogger,
  resetMCPLogger
} from '../mcp/mcp-logger.js';

// Event system monitoring
export {
  EventSystemMonitor,
  EventListenerInfo,
  AsyncOperationInfo,
  MemoryLeakIndicator,
  EventCoordinationIssue,
  getEventSystemMonitor,
  resetEventSystemMonitor
} from './event-monitor.js';

// Render loop instrumentation
export {
  EnhancedRenderLoop,
  RenderFrame,
  RenderStats,
  RenderMetrics,
  getEnhancedRenderLoop,
  resetEnhancedRenderLoop
} from '../repl/enhanced-render-loop.js';

// Configuration management
export {
  LoggingConfig,
  LoggingConfigManager,
  getLoggingConfigManager,
  createEnvironmentConfig,
  resetLoggingConfigManager
} from './logging-config.js';

// Log analysis
export {
  LogAnalyzer,
  LogPattern,
  CorrelationResult,
  PerformanceInsight,
  ErrorCluster,
  TrendAnalysis,
  getLogAnalyzer,
  resetLogAnalyzer
} from './log-analyzer.js';

// Test suite
export {
  LoggingTestSuite,
  TestScenario,
  TestResult,
  TestSuiteReport,
  getLoggingTestSuite,
  resetLoggingTestSuite
} from './logging-test-suite.js';

import { getLoggingConfigManager } from './logging-config.js';
import { getEnhancedLogger } from './enhanced-logger.js';
import { getTraceManager } from './trace-context.js';
import { getEventSystemMonitor } from './event-monitor.js';
import { getLogAnalyzer } from './log-analyzer.js';
import { getProviderRouterLogger } from '../providers/enhanced-router-logger.js';
import { getMCPLogger } from '../mcp/mcp-logger.js';

/**
 * Initialize the complete logging system
 */
export async function initializeLoggingSystem(configPath?: string): Promise<void> {
  try {
    // Initialize configuration
    const configManager = getLoggingConfigManager();
    if (configPath) {
      // Custom config path logic would go here
    }
    await configManager.initialize();
    
    const config = configManager.getConfig();
    
    // Initialize core logging
    const logger = getEnhancedLogger();
    logger.updateConfig({
      level: config.level,
      components: config.components,
      enableTracing: config.features.tracing,
      enablePerformanceTracking: config.features.performanceTracking,
      hotPathMode: config.features.hotPathOptimization,
      outputFile: config.output.file ? config.output.filePath : undefined
    });
    
    // Initialize tracing
    if (config.features.tracing) {
      const traceManager = getTraceManager();
      // Tracing is initialized on first use
    }
    
    // Initialize event monitoring
    if (config.features.eventMonitoring) {
      const eventMonitor = getEventSystemMonitor();
      eventMonitor.startMonitoring();
    }
    
    // Initialize log analysis
    const logAnalyzer = getLogAnalyzer();
    logAnalyzer.startAnalysis();
    
    // Initialize component loggers
    if (config.features.providerInstrumentation) {
      const providerLogger = getProviderRouterLogger();
      // Provider logger is ready for use
    }
    
    if (config.features.mcpMonitoring) {
      const mcpLogger = getMCPLogger();
      // MCP logger is ready for use
    }
    
    // Setup configuration hot-reloading
    configManager.enableWatcher();
    configManager.on('reloaded', (newConfig) => {
      logger.info('Logging configuration reloaded', {
        newLevel: newConfig.level,
        featuresEnabled: Object.entries(newConfig.features)
          .filter(([, enabled]) => enabled)
          .map(([feature]) => feature)
      });
      
      // Update logger configuration
      logger.updateConfig({
        level: newConfig.level,
        components: newConfig.components,
        enableTracing: newConfig.features.tracing,
        enablePerformanceTracking: newConfig.features.performanceTracking
      });
    });
    
    logger.info('Comprehensive logging system initialized', {
      level: config.level,
      features: Object.entries(config.features)
        .filter(([, enabled]) => enabled)
        .map(([feature]) => feature),
      outputFile: config.output.filePath,
      hotReloadEnabled: true
    });
    
  } catch (error) {
    console.error('Failed to initialize logging system:', error);
    throw error;
  }
}

/**
 * Shutdown the logging system gracefully
 */
export async function shutdownLoggingSystem(): Promise<void> {
  try {
    const logger = getEnhancedLogger();
    logger.info('Shutting down logging system');
    
    // Stop monitoring components
    const eventMonitor = getEventSystemMonitor();
    eventMonitor.stopMonitoring();
    
    const logAnalyzer = getLogAnalyzer();
    logAnalyzer.stopAnalysis();
    
    // Shutdown logger
    await logger.shutdown();
    
    console.log('Logging system shutdown complete');
  } catch (error) {
    console.error('Error during logging system shutdown:', error);
  }
}

/**
 * Get component logger (convenience function)
 */
export { createComponentLogger as getComponentLogger } from './enhanced-logger.js';

/**
 * Run comprehensive logging tests
 */
export async function runLoggingTests(): Promise<void> {
  const { getLoggingTestSuite } = await import('./logging-test-suite.js');
  const testSuite = getLoggingTestSuite();
  
  const report = await testSuite.runAllTests();
  
  console.log('\n=== Logging System Test Report ===');
  console.log(`Total Tests: ${report.totalTests}`);
  console.log(`Passed: ${report.passedTests}`);
  console.log(`Failed: ${report.failedTests}`);
  console.log(`Success Rate: ${((report.passedTests / report.totalTests) * 100).toFixed(1)}%`);
  console.log(`Total Duration: ${report.totalDuration.toFixed(2)}ms`);
  
  if (report.failedTests > 0) {
    console.log('\nFailed Tests:');
    report.testResults
      .filter(r => !r.passed)
      .forEach(result => {
        console.log(`- ${result.scenario}: ${result.issues.join(', ')}`);
      });
  }
  
  if (report.recommendations.length > 0) {
    console.log('\nRecommendations:');
    report.recommendations.forEach(rec => console.log(`- ${rec}`));
  }
}

/**
 * Export analysis report
 */
export async function exportLoggingAnalysis(outputPath: string): Promise<void> {
  const logAnalyzer = getLogAnalyzer();
  await logAnalyzer.exportAnalysisReport(outputPath);
}

/**
 * Default export for convenience
 */
export default {
  initializeLoggingSystem,
  shutdownLoggingSystem,
  runLoggingTests,
  exportLoggingAnalysis,
  getComponentLogger: createComponentLogger
};