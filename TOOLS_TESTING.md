# Tool Calling Test Guide

## Setup

1. **Build the project:**
   ```bash
   npm run build
   ```

2. **Set API keys:**
   ```bash
   export OPENAI_API_KEY="your-key"
   export ANTHROPIC_API_KEY="your-key"
   export GOOGLE_API_KEY="your-key"
   export XAI_API_KEY="your-key"  # or GROK_API_KEY
   ```

3. **MCP servers are configured in `.smith/mcp-servers.json`**
   - filesystem server: Access to `/tmp/smith-test` directory
   - memory server: In-memory key-value storage

## Running Tests

### Automated Test Suite
```bash
node test-tools.js
```

This will test each provider with:
- Simple queries (no tools)
- Tool-requiring prompts (file creation)

### Manual Testing in Interactive Mode

1. Start Smith CLI:
   ```bash
   npm start
   ```

2. Test tool detection:
   ```
   smith> /tools
   ```

3. Test each provider:
   ```
   smith> /provider openai
   smith> Create a file called test.txt with "Hello World"
   
   smith> /provider anthropic
   smith> List all files in /tmp
   
   smith> /provider gemini  
   smith> Search for files containing "test"
   
   smith> /provider grok
   smith> Save "important data" to memory with key "test"
   ```

## Expected Behavior

### With Tools Working:
- The prompt "Create a file..." should trigger tool execution
- You'll see "⚙️ Processing (tools available)..." 
- Metrics will show "Tools: N" after execution
- The actual file/memory operation will complete

### Without Tools:
- Normal text responses only
- No tool execution indicators
- Provider explains what it would do instead of doing it

## Provider Notes

- **OpenAI**: Full tool support via function calling
- **Anthropic**: Tool support via OpenAI compatibility endpoint
- **Gemini**: Tool support via OpenAI compatibility endpoint  
- **Grok/xAI**: Tool support via OpenAI compatibility endpoint

## Troubleshooting

1. **No tools available:**
   - Check MCP servers are installed: `npx -y @modelcontextprotocol/server-filesystem --help`
   - Verify `.smith/mcp-servers.json` exists
   - Check console for MCP initialization errors

2. **Tools not executing:**
   - Ensure streaming is disabled (happens automatically)
   - Check API key has function calling permissions
   - Verify provider supports tools

3. **Provider errors:**
   - Check API key is valid
   - Verify endpoint is accessible
   - Check rate limits

## Architecture

```
User Input → Router → Provider (with tools) → Response
                ↓
         Tool Manager → MCP Client → MCP Servers
                ↓
         Tool Executor → Execute & Return Results
```

The system uses OpenAI SDK for all providers with different base URLs:
- OpenAI: `https://api.openai.com/v1`
- Anthropic: `https://api.anthropic.com/v1/`
- Gemini: `https://generativelanguage.googleapis.com/v1beta/openai/`
- Grok: `https://api.x.ai/v1`