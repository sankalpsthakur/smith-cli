import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/cli.ts'],
  format: ['cjs', 'esm'],
  dts: true,
  clean: true,
  shims: true,
  splitting: true, // Enable code splitting for better optimization
  target: 'node18',
  platform: 'node',
  minify: false, // Disable minification for debugging
  treeshake: true, // Enable tree shaking
  external: [
    '@modelcontextprotocol/sdk',
    '@modelcontextprotocol/sdk/client/index.js', 
    '@modelcontextprotocol/sdk/client/stdio.js',
    '@modelcontextprotocol/sdk/client/sse.js',
    // External dependencies that should not be bundled
    'tiktoken',
    'pino',
    'ora',
    'chalk',
    'ink',
    'react'
  ],
  esbuildOptions(options) {
    // Additional optimization options
    options.drop = ['debugger']; // Remove debugger in production but keep console for CLI output
    options.treeShaking = true;
    options.mangleProps = /^_/; // Mangle private properties
  },
  env: {
    NODE_ENV: 'production'
  }
});