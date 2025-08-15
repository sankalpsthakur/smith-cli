# Smith CLI

Production AI orchestrator with tool calling, multi-provider routing, and MCP integration. Built for real work, not demos.

## Quick Start

```bash
# Install and build
git clone https://github.com/yourusername/smith-cli.git && cd smith-cli
npm install && npm run build

# Run (interactive mode)
node dist/index.cjs

# Direct execution
node dist/index.cjs "Create a REST API for user management"
```

## Architecture

```
┌─────────────┐     ┌──────────────┐     ┌─────────────┐
│   User      │────▶│  Interactive │────▶│  Enhanced   │
│   Input     │     │     REPL     │     │   Router    │
└─────────────┘     └──────────────┘     └─────────────┘
                            │                     │
                            ▼                     ▼
                    ┌──────────────┐     ┌─────────────┐
                    │   Session    │     │  Provider   │──┐
                    │   Manager    │     │   Clients   │  │
                    └──────────────┘     └─────────────┘  │
                                                 │         │
                    ┌──────────────────────────────────────┘
                    ▼
         ┌──────────────────┐        ┌──────────────────┐
         │  Tool Manager    │───────▶│  MCP Client      │
         │  (OpenAI Format) │        │  (Tool Execution)│
         └──────────────────┘        └──────────────────┘
                    │                          │
                    ▼                          ▼
         ┌──────────────────┐        ┌──────────────────┐
         │  Tool Executor   │        │   MCP Servers    │
         │  (Parse & Route) │        │  (fs, memory)    │
         └──────────────────┘        └──────────────────┘
```

## Feature Matrix

| Component | Status | Description |
|-----------|--------|-------------|
| **Providers** | ✅ | OpenAI, Anthropic, Gemini, Grok/xAI |
| **Tool Calling** | ✅ | Full MCP integration via OpenAI function format |
| **Streaming** | ✅ | Smart detection (disabled for tools) |
| **Session Management** | ✅ | Save/load with context preservation |
| **Token Tracking** | ✅ | Hierarchical by provider/model/agent |
| **Cost Calculation** | ✅ | Real-time pricing per provider |
| **Specialized Agents** | ✅ | 15+ domain-specific agents |
| **Provider Routing** | ✅ | Priority, round-robin, cost, capability |
| **Circuit Breaker** | ✅ | Automatic failure detection |
| **Retry Logic** | ✅ | Exponential backoff with jitter |
| **Context Compression** | ✅ | Automatic for long conversations |
| **Memory Management** | ✅ | Working/long-term via MCP |
| **Parallel Execution** | ✅ | Concurrent tool orchestration |
| **Sandbox Execution** | 🚧 | Container isolation (partial) |
| **Planning Mode** | ✅ | Task breakdown with dependencies |
| **Hook System** | ✅ | Event-driven extensibility |

## Providers

### Configuration

All providers use OpenAI SDK with compatibility endpoints:

```javascript
// Environment variables
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
GOOGLE_API_KEY=AIza...
XAI_API_KEY=xai-...  // or GROK_API_KEY
```

### Provider Details

#### OpenAI
- **Endpoint**: `https://api.openai.com/v1`
- **Models**: `gpt-5`, `gpt-4o`, `gpt-4o-mini`, `gpt-4-turbo`, `gpt-3.5-turbo`
- **Features**: Streaming ✅ Tools ✅ Vision ✅
- **Cost**: $0.01-0.03/1K tokens

#### Anthropic
- **Endpoint**: `https://api.anthropic.com/v1/`
- **Models**: `claude-3-5-sonnet-20241022`, `claude-3-5-haiku-20241022`, `claude-3-opus-20240229`
- **Features**: Streaming ✅ Tools ✅ Vision ✅
- **Headers**: `anthropic-version: 2023-06-01`, `anthropic-beta: tools-2024-05-16`
- **Cost**: $0.003-0.015/1K tokens

#### Gemini
- **Endpoint**: `https://generativelanguage.googleapis.com/v1beta/openai/`
- **Models**: `gemini-2.0-flash`, `gemini-2.0-flash-thinking`, `gemini-1.5-pro`
- **Features**: Streaming ✅ Tools ✅ Vision ✅
- **Cost**: $0.0001-0.001/1K tokens

#### Grok/xAI
- **Endpoint**: `https://api.x.ai/v1`
- **Models**: `grok-2`, `grok-beta`
- **Features**: Streaming ✅ Tools ✅ Vision ❌
- **Cost**: $0.01-0.02/1K tokens

## Tool System

### MCP Configuration

`.smith/mcp-servers.json`:
```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/allowed/dir"],
      "trust": false
    },
    "memory": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-memory"],
      "trust": false
    },
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": {
        "GITHUB_TOKEN": "ghp_..."
      }
    }
  }
}
```

### Available Tools

#### Filesystem Server
- `read_file` - Read file contents
- `write_file` - Create/update files
- `edit_file` - Make line-based edits
- `list_directory` - List directory contents
- `create_directory` - Create directories
- `delete_file` - Remove files
- `move_file` - Move/rename files
- `search_files` - Search by pattern
- `get_file_info` - File metadata

#### Memory Server
- `create_entities` - Store structured data
- `create_relations` - Link entities
- `search_nodes` - Query stored data
- `delete_entities` - Remove data
- `read_graph` - Full memory dump

### Tool Execution Flow

1. **Detection**: Prompt analyzed for tool patterns
2. **Streaming**: Automatically disabled if tools needed
3. **Inclusion**: Tools added to API request in OpenAI format
4. **Execution**: Provider returns tool calls
5. **Parsing**: Provider-specific format parsed
6. **MCP Bridge**: Tools executed via MCP servers
7. **Results**: Formatted and sent back to provider
8. **Response**: Final answer generated with tool results

## Commands

### Basic
- `/help` - Show all commands
- `/exit`, `/quit` - Exit REPL
- `/clear`, `/reset` - Clear session
- `/` - Show command menu

### Models & Providers
- `/model <name>` - Switch model (e.g., `gemini-2.0-flash`)
- `/provider <name>` - Switch provider
- `/models` - List available models
- `/providers` - Show configured providers

### Token & Cost
- `/tokens` - Detailed token usage breakdown
- `/costs` - Cost analysis by provider/model
- `/usage` - Complete usage statistics

### Agents & Tools
- `/agents` - List specialized agents
- `/agent <name>` - Set active agent
- `/tools` - Show available tools
- `/mcp` - MCP server status

### Session
- `/save <file>` - Save session
- `/load <file>` - Load session
- `/history` - Show conversation
- `/export <file>` - Export as markdown

### Configuration
- `/settings` - Current configuration
- `/set <key> <value>` - Update setting
- `/debug` - Toggle debug mode
- `/verbose` - Toggle verbose output
- `/config` - Show all settings
- `/state` - Session state info

## Specialized Agents

### Engineering
- **backend-engineer** - REST APIs, microservices, server logic, CI/CD
- **frontend-engineer** - React/Vue/Angular, components, state management
- **security-engineer** - Vulnerability analysis, authentication, encryption
- **db-architect** - Schema design, migrations, query optimization
- **qa-engineer** - Test strategies, automation, coverage analysis

### Design & Product
- **ui-designer** - Component design, styling, design systems
- **ux-designer** - User research, journey mapping, usability
- **product-manager** - Requirements, user stories, prioritization
- **info-architect** - Content structure, navigation, search

### Architecture & Operations
- **architect** - System design, scalability, cloud architecture
- **api-interface** - API design, OpenAPI specs, versioning
- **audit** - Code review, compliance, best practices

### Support
- **graphic-designer** - Visual assets, branding, illustrations
- **refactoring-agent** - Code improvement, pattern application

## Token Tracking

### Hierarchical Tracking
```
Total
├── By Provider
│   ├── OpenAI: 12,450 tokens ($0.1245)
│   ├── Anthropic: 8,320 tokens ($0.0624)
│   └── Gemini: 45,200 tokens ($0.0045)
├── By Model
│   ├── gpt-4o: 8,200 tokens
│   ├── claude-3-5-sonnet: 8,320 tokens
│   └── gemini-2.0-flash: 45,200 tokens
└── By Agent
    ├── backend-engineer: 15,450 tokens
    ├── frontend-engineer: 12,320 tokens
    └── architect: 8,200 tokens
```

### Cost Calculation
```javascript
// Per 1K tokens (simplified)
const rates = {
  'gpt-4': 0.03,
  'gpt-4o': 0.01,
  'gpt-3.5-turbo': 0.002,
  'claude-3-5-sonnet': 0.015,
  'claude-3-5-haiku': 0.001,
  'gemini-2.0-flash': 0.0001,
  'grok-2': 0.02
};
```

## Configuration Files

### Directory Structure
```
smith-cli/
├── .smith/
│   ├── mcp-servers.json    # MCP server configs
│   ├── agents/              # Agent definitions
│   └── sessions/            # Saved sessions
├── .env                     # API keys
├── dist/                    # Build output
│   ├── index.cjs           # Main executable
│   └── index.d.ts          # TypeScript definitions
└── src/                     # Source code
```

### Environment Variables
```bash
# Required (at least one)
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
GOOGLE_API_KEY=AIza...
XAI_API_KEY=xai-...
GROK_API_KEY=grok-...

# Optional
OPENAI_BASE_URL=https://custom.openai.proxy
AZURE_OPENAI_API_KEY=...
AZURE_OPENAI_ENDPOINT=...
MCP_CONFIG_DIR=.smith/mcp/configs
SMITH_DEBUG=true
SMITH_VERBOSE=true
```

## Multi-line Input

```bash
smith> ```
... Create a complete system with:
... - REST API with CRUD operations
... - Database schema and migrations
... - Authentication and authorization
... - Unit and integration tests
... - Docker configuration
... - CI/CD pipeline
... ```

[Processing multi-line request...]
```

## Performance

### Benchmarks
- **Startup Time**: ~1.2s (including MCP initialization)
- **First Response**: 1.5-3s depending on provider
- **Streaming Latency**: <100ms per chunk
- **Tool Execution**: 200-500ms overhead
- **Session Save/Load**: <50ms

### Optimization
- Streaming disabled automatically for tool calls
- Parallel tool execution when possible
- Circuit breaker prevents cascade failures
- Context compression at 100K+ tokens
- Provider caching for 5 minutes

## Architecture Decisions

1. **OpenAI SDK Only**: All providers via compatibility endpoints
2. **CommonJS Build**: Better Node.js CLI compatibility
3. **No TUI**: Simple REPL like production CLIs
4. **Event-Driven**: Extensible via EventEmitter
5. **MCP Standard**: Proper tool protocol implementation
6. **API Token Counting**: Use provider-reported, not estimated
7. **Smart Streaming**: Auto-disable for tool execution
8. **Unified Tool Format**: OpenAI function calling for all

## Development

### Setup
```bash
# Clone and install
git clone <repo> && cd smith-cli
npm install

# Build
npm run build        # Production build
npm run dev         # Development mode

# Test
npm test            # Run tests
npm run typecheck   # Type checking
npm run lint        # Linting

# Run
node dist/index.cjs # Production
npx tsx src/index.ts # Development
```

### Project Structure
```
src/
├── index.ts                 # Entry point
├── core/
│   ├── repl/               # Interactive interface
│   │   ├── interactive.ts  # Main REPL
│   │   └── commands.ts     # Command handlers
│   ├── providers/          # LLM providers
│   │   ├── enhanced-router.ts
│   │   └── router.ts
│   ├── tools/              # Tool system
│   │   ├── tool-manager.ts
│   │   └── tool-executor.ts
│   ├── mcp/                # MCP integration
│   │   ├── mcp-client.ts
│   │   └── manager.ts
│   ├── session/            # Session management
│   ├── agents/             # Agent system
│   ├── tokens/             # Token tracking
│   └── resilience/         # Circuit breaker, retry
└── util/                   # Utilities
```

### Build Configuration

`tsup.config.ts`:
```typescript
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs', 'esm'],
  dts: true,
  clean: true,
  shims: true,
  splitting: false,
  target: 'node18',
  platform: 'node',
  external: ['@modelcontextprotocol/sdk']
});
```

## Troubleshooting

### Common Issues

#### "Dynamic require of 'os' is not supported"
- **Solution**: Use CJS build (`dist/index.cjs`)
- **Cause**: ESM/CJS compatibility

#### No response from provider
- **Check**: API key is set correctly
- **Check**: Model name is exact
- **Check**: Provider endpoint is accessible

#### MCP servers not connecting
- **Check**: `.smith/mcp-servers.json` exists
- **Check**: `npx @modelcontextprotocol/server-*` works
- **Check**: No firewall blocking stdio

#### Tools not executing
- **Check**: MCP servers are running
- **Check**: Streaming is disabled (automatic)
- **Check**: Provider supports function calling

#### High token usage
- **Solution**: Use `/clear` to reset context
- **Solution**: Use cheaper models (gemini-2.0-flash)
- **Solution**: Enable context compression

### Debug Mode
```bash
# Enable debug logging
export SMITH_DEBUG=true
smith

# Or in session
smith> /debug
Debug mode enabled
```

## Security

### API Key Handling
- Never committed to repository
- Loaded from environment only
- No key logging in debug mode
- Secure transmission via HTTPS

### MCP Trust Model
- Servers run with limited permissions
- Filesystem access restricted by path
- No arbitrary command execution
- Tool approval via `trust` flag

### Sandbox Execution
- Container isolation (when enabled)
- Resource limits enforced
- Network isolation available
- Temporary file systems

## Performance Tuning

### Provider Selection
```javascript
// Cost-optimized for high volume
strategy: {
  type: 'cost-optimized',
  fallbackEnabled: true
}

// Latency-optimized for speed
strategy: {
  type: 'least-latency',
  circuitBreakerEnabled: true
}
```

### Token Optimization
- Use Gemini for high-volume tasks ($0.0001/1K)
- Context compression for long conversations
- Clear sessions regularly
- Use appropriate models for task complexity

## Contributing

### Pull Request Process
1. Fork repository
2. Create feature branch
3. Add tests for new functionality
4. Ensure all tests pass
5. Update documentation
6. Submit PR with clear description

### Code Style
- TypeScript strict mode
- ESLint + Prettier
- 100% type coverage
- Event-driven architecture
- Error handling required

### Testing
```bash
# Unit tests
npm test

# Integration tests
npm run test:integration

# Tool tests
node test-tools.js
```

## Roadmap

### In Progress
- [ ] Built-in todo list manager
- [ ] Full sandbox execution
- [ ] Plugin system
- [ ] Web UI

### Planned
- [ ] Voice input/output
- [ ] Image generation
- [ ] Code execution
- [ ] Database tools
- [ ] Kubernetes integration
- [ ] Custom agent creation

## License

MIT

## Support

- Issues: GitHub Issues
- Discord: [Join Server]
- Email: support@smithcli.dev

---

**Version**: 0.1.0 | **Build**: CommonJS + ESM | **Node**: 18+ | **Status**: Production