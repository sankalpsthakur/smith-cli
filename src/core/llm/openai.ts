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
  client: OpenAI;
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  temperature?: number;
}) {
  const { client, model, messages, temperature = 0.2 } = params;
  const response = await client.chat.completions.create({
    model,
    messages,
    temperature,
  });
  const content = response.choices?.[0]?.message?.content ?? '';
  return content;
}
