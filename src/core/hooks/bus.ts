export type HookEvent =
  | { type: 'session:start'; sessionId: string; goal?: string }
  | { type: 'prompt:submit'; sessionId: string; text: string }
  | { type: 'plan:updated'; sessionId: string }
  | { type: 'task:assigned'; sessionId: string; taskId: string; agentId: string }
  | { type: 'task:complete'; sessionId: string; taskId: string; success: boolean; confidence?: number }
  | { type: 'critic:scored'; sessionId: string; scope: 'task' | 'plan'; score: number }
  | { type: 'session:end'; sessionId: string; success: boolean };

export type HookHandler = (event: HookEvent) => Promise<void> | void;

export class EventBus {
  private handlers: HookHandler[] = [];
  on(handler: HookHandler) { this.handlers.push(handler); }
  async emit(event: HookEvent) {
    await Promise.allSettled(this.handlers.map(h => Promise.resolve().then(() => h(event))));
  }
}
