#!/usr/bin/env node

// Performance optimization: Fast path for version/help commands
const args = process.argv.slice(2);
const isSimpleCommand = args.length === 0 || 
  args.some(arg => ['--version', '-V', '--help', '-h'].includes(arg));

// Handle --version immediately before ANY imports  
if (args.includes('--version') || args.includes('-V')) {
  console.log('1.0.0');
  process.exit(0);
}

// Main async function to handle execution
async function main() {
  try {
    // Preload common modules in background for better UX
    if (!isSimpleCommand) {
      const { preloadCommonModules } = await import('./util/lazy-loader.js');
      preloadCommonModules();
    }
    
    // Dynamic import to avoid module-level initialization
    const { run } = await import('./index.js');
    
    // Run the CLI with proper async handling
    await run(args);
    
    // Exit explicitly after completion
    process.exit(process.exitCode || 0);
  } catch (err) {
    console.error('Error running smith:', err);
    process.exit(1);
  }
}

// Execute main function
main();