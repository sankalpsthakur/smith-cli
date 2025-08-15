import OpenAI from 'openai';
import { OpenAIStreamingClient } from './openai-streaming.js';

export type OpenAIProviderOptions = {
  apiKey: string;
  baseURL?: string;
};

export function createOpenAIClient(options: OpenAIProviderOptions) {
  if (!options.apiKey) {
    throw new Error('Missing OPENAI_API_KEY. Provide via env or --api-key');
  }
  return new OpenAI({ apiKey: options.apiKey, baseURL: options.baseURL });
}

// Create streaming-enabled client
export function createStreamingClient(options: OpenAIProviderOptions): OpenAIStreamingClient {
  return new OpenAIStreamingClient(options);
}

// Original blocking implementation (for backwards compatibility)
export async function chatComplete(params: {
  client: OpenAI | null;
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  temperature?: number;
  dryRun?: boolean;
  dryRunFixture?: string;
}) {
  const { client, model, messages, temperature = 0.2, dryRun, dryRunFixture } = params;

  if (dryRun) {
    if (dryRunFixture) return dryRunFixture;
    const lastUser = [...messages].reverse().find(m => m.role === 'user')?.content ?? '';
    return `MOCK_REPLY: ${lastUser.slice(0, 200)}`;
  }

  if (!client) {
    throw new Error('LLM client is not initialized');
  }

  const response = await client.chat.completions.create({
    model,
    messages,
    temperature,
  });
  const content = response.choices?.[0]?.message?.content ?? '';
  return content;
}

// New streaming implementation
export async function* chatStream(params: {
  client: OpenAI | null;
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: string }>;
  temperature?: number;
  tools?: OpenAI.Chat.ChatCompletionTool[];
  signal?: AbortSignal;
  dryRun?: boolean;
}): AsyncIterableIterator<string> {
  const { client, model, messages, temperature = 0.2, tools, signal, dryRun } = params;

  if (dryRun) {
    yield "MOCK_STREAM: Starting response...";
    await new Promise(r => setTimeout(r, 100));
    yield " Processing...";
    await new Promise(r => setTimeout(r, 100));
    yield " Complete.";
    return;
  }

  if (!client) {
    throw new Error('LLM client is not initialized');
  }

  const stream = await client.chat.completions.create({
    model,
    messages: messages as OpenAI.Chat.ChatCompletionMessageParam[],
    temperature,
    tools,
    stream: true,
  });

  for await (const chunk of stream) {
    if (signal?.aborted) {
      throw new Error('Stream aborted');
    }
    
    const delta = chunk.choices?.[0]?.delta?.content;
    if (delta) {
      yield delta;
    }
  }
}
