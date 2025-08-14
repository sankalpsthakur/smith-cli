export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';
export type ChatMessage = { role: ChatRole; content: string; name?: string };

export interface ChatModel {
  chat(params: {
    messages: ChatMessage[];
    temperature?: number;
  }): Promise<string>;
}
