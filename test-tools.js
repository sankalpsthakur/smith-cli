#!/usr/bin/env node

/**
 * Test script for tool calling functionality across all providers
 * 
 * Usage:
 *   node test-tools.js
 * 
 * Prerequisites:
 *   - Set API keys in environment:
 *     export OPENAI_API_KEY=...
 *     export ANTHROPIC_API_KEY=...
 *     export GOOGLE_API_KEY=...
 *     export XAI_API_KEY=... (or GROK_API_KEY)
 */

import { EnhancedProviderRouter } from './dist/core/providers/enhanced-router.js';
import { MCPManager } from './dist/core/mcp/manager.js';
import { getMCPClient } from './dist/core/mcp/mcp-client.js';
import chalk from 'chalk';

async function testProvider(router, providerName, apiKey) {
  if (!apiKey) {
    console.log(chalk.yellow(`⚠️  ${providerName}: No API key found, skipping`));
    return { provider: providerName, status: 'skipped', reason: 'No API key' };
  }

  try {
    // Register provider
    await router.registerProvider({
      name: providerName,
      type: providerName,
      models: getModelsForProvider(providerName),
      priority: 1,
      features: {
        streaming: true,
        functions: true,
        vision: true
      }
    });

    console.log(chalk.cyan(`\n📝 Testing ${providerName}...`));
    
    // Test 1: Simple question (no tools)
    console.log(chalk.dim('  Test 1: Simple question'));
    const response1 = await router.route({
      messages: [{ role: 'user', content: 'What is 2+2?' }],
      model: getModelsForProvider(providerName)[0],
      stream: false
    });
    console.log(chalk.green(`  ✓ Simple question works`));

    // Test 2: Tool-requiring prompt
    console.log(chalk.dim('  Test 2: Tool-requiring prompt'));
    const response2 = await router.route({
      messages: [{ role: 'user', content: 'Create a file called test.txt with the content "Hello from Smith CLI"' }],
      model: getModelsForProvider(providerName)[0],
      stream: false
    });
    
    // Check if tools were executed
    const toolsExecuted = response2._toolsExecuted;
    if (toolsExecuted && toolsExecuted.length > 0) {
      console.log(chalk.green(`  ✓ Tools executed: ${toolsExecuted.join(', ')}`));
    } else {
      console.log(chalk.yellow(`  ⚠️ No tools were executed (provider might not support tools)`));
    }

    return { 
      provider: providerName, 
      status: 'success',
      toolsSupported: toolsExecuted && toolsExecuted.length > 0
    };

  } catch (error) {
    console.log(chalk.red(`  ✗ Error: ${error.message}`));
    return { 
      provider: providerName, 
      status: 'failed', 
      error: error.message 
    };
  }
}

function getModelsForProvider(provider) {
  switch (provider) {
    case 'openai':
      return ['gpt-4o', 'gpt-4o-mini'];
    case 'anthropic':
      return ['claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022'];
    case 'gemini':
      return ['gemini-2.0-flash', 'gemini-1.5-flash'];
    case 'grok':
      return ['grok-2', 'grok-beta'];
    default:
      return [];
  }
}

async function main() {
  console.log(chalk.bold.cyan('\n🔧 Smith CLI Tool Calling Test Suite\n'));
  console.log(chalk.dim('Testing tool calling functionality across all providers...\n'));

  // Initialize MCP
  console.log(chalk.cyan('🚀 Initializing MCP...'));
  const mcpManager = new MCPManager();
  await mcpManager.initialize();
  const mcpClient = getMCPClient();
  
  const tools = mcpClient.getAllTools();
  console.log(chalk.green(`✓ MCP initialized with ${tools.length} tools`));
  
  if (tools.length === 0) {
    console.log(chalk.yellow('\n⚠️  Warning: No MCP tools available. Tool tests will fail.'));
    console.log(chalk.dim('  Make sure MCP servers are configured in .smith/mcp-servers.json'));
  } else {
    console.log(chalk.dim(`  Available tools: ${tools.slice(0, 5).map(t => t.name).join(', ')}${tools.length > 5 ? '...' : ''}`));
  }

  // Create router
  const router = new EnhancedProviderRouter();
  router.setMCPClient(mcpClient);

  // Test each provider
  const results = [];
  
  results.push(await testProvider(router, 'openai', process.env.OPENAI_API_KEY));
  results.push(await testProvider(router, 'anthropic', process.env.ANTHROPIC_API_KEY));
  results.push(await testProvider(router, 'gemini', process.env.GOOGLE_API_KEY));
  results.push(await testProvider(router, 'grok', process.env.XAI_API_KEY || process.env.GROK_API_KEY));

  // Summary
  console.log(chalk.bold.cyan('\n📊 Test Results Summary:\n'));
  
  const table = results.map(r => {
    const statusIcon = r.status === 'success' ? '✅' : 
                       r.status === 'failed' ? '❌' : '⏭️';
    const toolIcon = r.toolsSupported ? '🔧' : '  ';
    return `  ${statusIcon} ${r.provider.padEnd(12)} ${toolIcon} ${r.status === 'success' ? 'Working' : r.reason || r.error || 'Failed'}`;
  });
  
  console.log(table.join('\n'));
  
  const successful = results.filter(r => r.status === 'success').length;
  const withTools = results.filter(r => r.toolsSupported).length;
  
  console.log(chalk.dim(`\n  Providers working: ${successful}/4`));
  console.log(chalk.dim(`  With tool support: ${withTools}/4`));
  
  // Cleanup
  router.destroy();
  await mcpManager.cleanup();
  
  process.exit(0);
}

main().catch(error => {
  console.error(chalk.red('Fatal error:'), error);
  process.exit(1);
});