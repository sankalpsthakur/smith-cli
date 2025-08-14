import OpenAI from 'openai';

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
