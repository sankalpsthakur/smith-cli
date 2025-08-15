import OpenAI from 'openai';
import { EventEmitter } from 'events';

export interface AccumulatedContent {
  text: string;
  functionCalls: FunctionCall[];
  usage?: OpenAI.Chat.CompletionUsage;
  finishReason?: string;
}

export interface FunctionCall {
  id: string;
  name: string;
  arguments: string;
  complete: boolean;
}

export class TokenAccumulator extends EventEmitter {
  private textBuffer: string[] = [];
  private functionCallsInProgress: Map<number, Partial<FunctionCall>> = new Map();
  private completeFunctionCalls: FunctionCall[] = [];
  private usage?: OpenAI.Chat.CompletionUsage;
  private finishReason?: string;

  accumulate(chunk: OpenAI.Chat.ChatCompletionChunk): void {
    const choice = chunk.choices?.[0];
    if (!choice) return;

    // Accumulate text content
    if (choice.delta?.content) {
      this.textBuffer.push(choice.delta.content);
      this.emit('token', choice.delta.content);
    }

    // Accumulate function calls
    if (choice.delta?.tool_calls) {
      for (const toolCall of choice.delta.tool_calls) {
        this.accumulateFunctionCall(toolCall);
      }
    }

    // Handle finish reason
    if (choice.finish_reason) {
      this.finishReason = choice.finish_reason;
      this.finalizeFunctionCalls();
      this.emit('complete', this.getAccumulated());
    }

    // Capture usage data
    if (chunk.usage) {
      this.usage = chunk.usage as OpenAI.Chat.CompletionUsage;
    }
  }

  private accumulateFunctionCall(toolCall: any): void {
    const index = toolCall.index ?? 0;
    
    // Get or create the function call accumulator
    let callInProgress = this.functionCallsInProgress.get(index);
    if (!callInProgress) {
      callInProgress = {
        id: '',
        name: '',
        arguments: '',
        complete: false,
      };
      this.functionCallsInProgress.set(index, callInProgress);
    }

    // Update accumulated data
    if (toolCall.id) {
      callInProgress.id = toolCall.id;
    }
    if (toolCall.function?.name) {
      callInProgress.name = toolCall.function.name;
    }
    if (toolCall.function?.arguments) {
      callInProgress.arguments = (callInProgress.arguments || '') + toolCall.function.arguments;
    }

    // Emit progress event for function calls
    this.emit('function-progress', {
      index,
      call: { ...callInProgress }
    });
  }

  private finalizeFunctionCalls(): void {
    for (const [index, call] of this.functionCallsInProgress) {
      if (call.id && call.name) {
        // Parse arguments if they're valid JSON
        let parsedArgs: any = {};
        try {
          if (call.arguments) {
            parsedArgs = JSON.parse(call.arguments);
          }
        } catch (error) {
          console.error(`Failed to parse function arguments for ${call.name}:`, error);
          parsedArgs = { raw: call.arguments };
        }

        const completeCall: FunctionCall = {
          id: call.id,
          name: call.name,
          arguments: JSON.stringify(parsedArgs),
          complete: true,
        };

        this.completeFunctionCalls.push(completeCall);
        this.emit('function-complete', completeCall);
      }
    }
    
    // Clear in-progress calls
    this.functionCallsInProgress.clear();
  }

  getAccumulated(): AccumulatedContent {
    return {
      text: this.textBuffer.join(''),
      functionCalls: this.completeFunctionCalls,
      usage: this.usage,
      finishReason: this.finishReason,
    };
  }

  getPartialText(): string {
    return this.textBuffer.join('');
  }

  getPartialFunctionCalls(): Partial<FunctionCall>[] {
    return Array.from(this.functionCallsInProgress.values());
  }

  reset(): void {
    this.textBuffer = [];
    this.functionCallsInProgress.clear();
    this.completeFunctionCalls = [];
    this.usage = undefined;
    this.finishReason = undefined;
  }

  // Utility method to check if accumulation is complete
  isComplete(): boolean {
    return this.finishReason !== undefined;
  }

  // Get token count (approximate)
  getTokenCount(): number {
    // Rough approximation: 1 token ≈ 4 characters
    const textLength = this.textBuffer.join('').length;
    const functionLength = Array.from(this.functionCallsInProgress.values())
      .reduce((sum, call) => sum + (call.arguments?.length || 0), 0);
    
    return Math.ceil((textLength + functionLength) / 4);
  }
}