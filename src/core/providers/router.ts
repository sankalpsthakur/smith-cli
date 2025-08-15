import OpenAI from 'openai';
import { SmithConfig, ProviderConfig } from '../config/config.js';
import { ChatMessage } from '../llm/interface.js';

export type LLMProvider = {
  id: string;
  chat: (args: {
    model: string;
    messages: ChatMessage[];
    temperature?: number;
  }) => Promise<string>;
  stream?: (args: {
    model: string;
    messages: ChatMessage[];
    onToken: (t: string) => void;
    temperature?: number;
  }) => Promise<void>;
};

export class ProviderRouter {
  private providers: Map<string, LLMProvider> = new Map();
  private defaultProviderId: string | undefined;
  private defaultModel: string | undefined;

  constructor(cfg: SmithConfig) {
    this.defaultProviderId = cfg.defaults?.providerId;
    this.defaultModel = cfg.defaults?.model;
    for (const pc of cfg.providers ?? []) {
      if (pc.kind === 'openai-compatible') {
        this.register(makeOpenAICompatible(pc));
      }
    }
  }

  register(p: LLMProvider) {
    this.providers.set(p.id, p);
  }

  get(providerId?: string): LLMProvider | undefined {
    return this.providers.get(providerId ?? this.defaultProviderId ?? 'default');
  }

  getDefaultModel(fallback: string): string {
    return this.defaultModel ?? fallback;
  }
}

function makeOpenAICompatible(pc: ProviderConfig): LLMProvider {
  const apiKey = pc.apiKey ?? (pc.apiKeyEnv ? process.env[pc.apiKeyEnv] : undefined) ?? process.env.OPENAI_API_KEY;
  const client = apiKey ? new OpenAI({ apiKey, baseURL: pc.baseURL }) : null;
  return {
    id: pc.id || 'default',
    async chat({ model, messages, temperature = 0.2 }) {
      if (!client) return `MOCK_REPLY(${pc.id}): ${messages[messages.length - 1]?.content?.slice(0, 200)}`;
      const res = await client.chat.completions.create({ model: model || pc.model || 'gpt-4o-mini', messages, temperature });
      return res.choices?.[0]?.message?.content ?? '';
    },
    async stream({ model, messages, onToken, temperature = 0.2 }) {
      if (!client) {
        const text = `MOCK_STREAM(${pc.id}) for: ${(messages[messages.length - 1]?.content ?? '').slice(0, 50)}`;
        for (const ch of text.split(' ')) {
          await new Promise(r => setTimeout(r, 10));
          onToken(ch + ' ');
        }
        return;
      }
      const stream = await client.chat.completions.create({
        model: model || pc.model || 'gpt-4o-mini',
        messages,
        temperature,
        stream: true,
      });
      for await (const chunk of stream) {
        const delta = chunk.choices?.[0]?.delta?.content;
        if (delta) onToken(delta);
      }
    }
  };
}
