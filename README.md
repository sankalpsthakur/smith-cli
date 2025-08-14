# Smith CLI

A terminal tool that supports:

- Planning mode
- Sub-agents orchestration
- OpenAI-compatible SDK (OpenAI, Qwen, etc.) via configurable base URL

## Quick start

```bash
pnpm i
pnpm build
./dist/index.js --help
```

Or install globally during dev:

```bash
pnpm link --global
smith --help
```

## Environment

Copy `.env.example` to `.env` and set values.

- `OPENAI_API_KEY`: Your key
- `OPENAI_BASE_URL`: Optional, for OpenAI-compatible providers (e.g., Qwen/AWS Bedrock proxy)
- `OPENAI_MODEL`: Default model name

## Commands

- `smith plan --prompt "Build a CRUD API"`
- `smith agents --prompt "Ship a landing page with forms"`
