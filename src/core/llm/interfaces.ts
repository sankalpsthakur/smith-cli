/**
 * Unified LLM Interface Definitions for Smith CLI
 * 
 * This module provides comprehensive type definitions and interfaces for
 * interacting with multiple LLM providers (OpenAI, Anthropic, Google, Azure)
 * through a unified API surface.
 * 
 * @module core/llm/interfaces
 */

// ============================================================================
// Core Message Types
// ============================================================================

/**
 * Represents the role of a message participant in a conversation
 */
export type MessageRole = 'system' | 'user' | 'assistant' | 'tool' | 'function';

/**
 * Base message structure for all message types
 */
export interface BaseMessage {
  /** The role of the message sender */
  role: MessageRole;
  /** Optional name identifier for the message sender */
  name?: string;
  /** Optional metadata attached to the message */
  metadata?: Record<string, unknown>;
}

/**
 * Text-based message content
 */
export interface TextContent {
  type: 'text';
  text: string;
}

/**
 * Image-based message content
 */
export interface ImageContent {
  type: 'image';
  /** Base64 encoded image or URL */
  image: string;
  /** Optional MIME type */
  mimeType?: string;
}

/**
 * Tool call request content
 */
export interface ToolCallContent {
  type: 'tool_call';
  toolCalls: ToolCall[];
}

/**
 * Tool response content
 */
export interface ToolResultContent {
  type: 'tool_result';
  toolCallId: string;
  result: unknown;
  isError?: boolean;
}

/**
 * Union type for all possible message content types
 */
export type MessageContent = TextContent | ImageContent | ToolCallContent | ToolResultContent;

/**
 * Complete message structure supporting multiple content types
 */
export interface Message extends BaseMessage {
  /** Message content - can be string for backwards compatibility or structured content */
  content: string | MessageContent | MessageContent[];
  /** Timestamp when the message was created */
  timestamp?: Date;
  /** Token count for this message */
  tokenCount?: number;
}

// ============================================================================
// Tool/Function Calling Types
// ============================================================================

/**
 * JSON Schema type definition for tool parameters
 */
export interface JsonSchema {
  type: 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  required?: string[];
  description?: string;
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  format?: string;
  additionalProperties?: boolean | JsonSchema;
}

/**
 * Tool/Function definition that can be called by the LLM
 */
export interface ToolDefinition {
  /** Unique identifier for the tool */
  name: string;
  /** Human-readable description of what the tool does */
  description: string;
  /** JSON Schema defining the tool's input parameters */
  parameters: JsonSchema;
  /** Optional flag indicating if the tool returns streaming results */
  returnsStream?: boolean;
  /** Optional metadata about the tool */
  metadata?: Record<string, unknown>;
}

/**
 * Represents a tool call request from the LLM
 */
export interface ToolCall {
  /** Unique identifier for this specific tool call */
  id: string;
  /** Name of the tool being called */
  name: string;
  /** Arguments to pass to the tool */
  arguments: Record<string, unknown>;
  /** Type of call (tool vs function for compatibility) */
  type: 'tool' | 'function';
}

/**
 * Result returned from executing a tool
 */
export interface ToolResult {
  /** ID of the tool call this result corresponds to */
  toolCallId: string;
  /** The actual result data */
  result: unknown;
  /** Whether the tool execution resulted in an error */
  isError?: boolean;
  /** Optional error message if isError is true */
  errorMessage?: string;
  /** Execution duration in milliseconds */
  executionTime?: number;
}

/**
 * Tool execution handler function type
 */
export type ToolHandler = (args: Record<string, unknown>) => Promise<unknown> | unknown;

/**
 * Registry of available tools
 */
export interface ToolRegistry {
  /** Register a new tool */
  register(tool: ToolDefinition, handler: ToolHandler): void;
  /** Get a tool definition by name */
  get(name: string): ToolDefinition | undefined;
  /** Execute a tool by name with given arguments */
  execute(name: string, args: Record<string, unknown>): Promise<unknown>;
  /** List all registered tools */
  list(): ToolDefinition[];
  /** Remove a tool from the registry */
  unregister(name: string): boolean;
}

// ============================================================================
// Chat Completion Types
// ============================================================================

/**
 * Parameters for chat completion requests
 */
export interface ChatCompletionParams {
  /** The model identifier to use */
  model: string;
  /** The conversation messages */
  messages: Message[];
  /** Temperature for randomness (0.0 - 2.0) */
  temperature?: number;
  /** Maximum tokens to generate */
  maxTokens?: number;
  /** Top-p nucleus sampling */
  topP?: number;
  /** Top-k sampling */
  topK?: number;
  /** Frequency penalty */
  frequencyPenalty?: number;
  /** Presence penalty */
  presencePenalty?: number;
  /** Stop sequences */
  stopSequences?: string[];
  /** Available tools for the model to use */
  tools?: ToolDefinition[];
  /** Tool choice strategy */
  toolChoice?: ToolChoiceStrategy;
  /** System fingerprint for caching */
  systemFingerprint?: string;
  /** User identifier for rate limiting */
  user?: string;
  /** Response format hint */
  responseFormat?: ResponseFormat;
  /** Seed for deterministic generation */
  seed?: number;
  /** Custom provider-specific options */
  providerOptions?: Record<string, unknown>;
}

/**
 * Tool choice strategies
 */
export type ToolChoiceStrategy = 
  | 'auto'           // Model decides whether to use tools
  | 'none'           // Never use tools
  | 'required'       // Must use at least one tool
  | { type: 'specific'; name: string }; // Use specific tool

/**
 * Response format specifications
 */
export interface ResponseFormat {
  type: 'text' | 'json' | 'json_schema';
  schema?: JsonSchema;
}

/**
 * Token usage statistics
 */
export interface TokenUsage {
  /** Tokens in the prompt/input */
  promptTokens: number;
  /** Tokens in the completion/output */
  completionTokens: number;
  /** Total tokens used */
  totalTokens: number;
  /** Optional token costs */
  cost?: {
    prompt: number;
    completion: number;
    total: number;
    currency: string;
  };
}

/**
 * Chat completion response
 */
export interface ChatCompletionResponse {
  /** Unique identifier for this completion */
  id: string;
  /** The model that was used */
  model: string;
  /** The generated message */
  message: Message;
  /** Token usage statistics */
  usage?: TokenUsage;
  /** Finish reason */
  finishReason: FinishReason;
  /** System fingerprint for caching */
  systemFingerprint?: string;
  /** Creation timestamp */
  created: Date;
  /** Provider-specific metadata */
  metadata?: Record<string, unknown>;
}

/**
 * Reasons why generation stopped
 */
export type FinishReason = 
  | 'stop'           // Natural end of generation
  | 'length'         // Hit max token limit
  | 'tool_calls'     // Model wants to call tools
  | 'content_filter' // Content was filtered
  | 'error'          // Generation error
  | 'cancelled';     // Request was cancelled

// ============================================================================
// Streaming Types
// ============================================================================

/**
 * Chunk of data during streaming
 */
export interface StreamChunk {
  /** Unique identifier for this stream */
  id: string;
  /** Index of this chunk in the stream */
  index: number;
  /** Delta content to append */
  delta: {
    role?: MessageRole;
    content?: string;
    toolCalls?: Partial<ToolCall>[];
  };
  /** Finish reason if this is the last chunk */
  finishReason?: FinishReason;
  /** Usage data (usually only in final chunk) */
  usage?: TokenUsage;
}

/**
 * Stream completion parameters
 */
export interface StreamCompletionParams extends ChatCompletionParams {
  /** Whether to stream the response */
  stream: true;
  /** Abort signal for cancelling the stream */
  signal?: AbortSignal;
  /** Callback for each chunk */
  onChunk?: (chunk: StreamChunk) => void;
  /** Callback for stream errors */
  onError?: (error: Error) => void;
  /** Callback when stream completes */
  onComplete?: (response: ChatCompletionResponse) => void;
}

/**
 * Async iterable stream interface
 */
export interface StreamResponse extends AsyncIterable<StreamChunk> {
  /** Abort the stream */
  abort(): void;
  /** Get accumulated response so far */
  getAccumulated(): Partial<ChatCompletionResponse>;
}

// ============================================================================
// Embedding Types
// ============================================================================

/**
 * Parameters for embedding requests
 */
export interface EmbeddingParams {
  /** The model to use for embeddings */
  model: string;
  /** Input text(s) to embed */
  input: string | string[];
  /** Encoding format for the embeddings */
  encodingFormat?: 'float' | 'base64';
  /** Dimensions of the embedding (if model supports it) */
  dimensions?: number;
  /** User identifier for rate limiting */
  user?: string;
}

/**
 * Embedding response
 */
export interface EmbeddingResponse {
  /** The generated embeddings */
  embeddings: number[][];
  /** Model used */
  model: string;
  /** Token usage */
  usage: TokenUsage;
  /** Creation timestamp */
  created: Date;
}

// ============================================================================
// Provider Capabilities
// ============================================================================

/**
 * Model capabilities and limits
 */
export interface ModelCapabilities {
  /** Maximum context window size */
  maxTokens: number;
  /** Maximum output tokens */
  maxOutputTokens: number;
  /** Whether the model supports tool/function calling */
  supportsFunctions: boolean;
  /** Whether the model supports streaming */
  supportsStreaming: boolean;
  /** Whether the model supports vision (images) */
  supportsVision: boolean;
  /** Whether the model supports JSON mode */
  supportsJsonMode: boolean;
  /** Supported MIME types for multimodal input */
  supportedMimeTypes?: string[];
  /** Cost per token (if applicable) */
  pricing?: {
    input: number;
    output: number;
    currency: string;
  };
  /** Training data cutoff date */
  knowledgeCutoff?: Date;
  /** Provider-specific capabilities */
  providerCapabilities?: Record<string, unknown>;
}

/**
 * Provider configuration
 */
export interface ProviderConfig {
  /** Provider type identifier */
  provider: ProviderType;
  /** API key for authentication */
  apiKey?: string;
  /** Base URL for API calls */
  baseUrl?: string;
  /** Organization ID (if applicable) */
  organizationId?: string;
  /** Project ID (for Google Cloud) */
  projectId?: string;
  /** Region (for Azure) */
  region?: string;
  /** API version */
  apiVersion?: string;
  /** Custom headers to include */
  headers?: Record<string, string>;
  /** Timeout in milliseconds */
  timeout?: number;
  /** Max retries for failed requests */
  maxRetries?: number;
  /** Retry delay in milliseconds */
  retryDelay?: number;
  /** HTTP proxy URL */
  proxy?: string;
}

/**
 * Supported provider types
 */
export type ProviderType = 
  | 'openai' 
  | 'anthropic' 
  | 'google' 
  | 'azure' 
  | 'cohere'
  | 'huggingface'
  | 'replicate'
  | 'custom';

// ============================================================================
// Main Provider Interface
// ============================================================================

/**
 * Main interface that all LLM providers must implement
 */
export interface ILLMProvider {
  /** Provider type identifier */
  readonly type: ProviderType;
  
  /** Provider display name */
  readonly name: string;
  
  /** Provider configuration */
  readonly config: ProviderConfig;

  /**
   * Initialize the provider
   */
  initialize(): Promise<void>;

  /**
   * Check if the provider is properly configured and ready
   */
  isReady(): boolean;

  /**
   * Validate API credentials
   */
  validateCredentials(): Promise<boolean>;

  /**
   * List available models
   */
  listModels(): Promise<ModelInfo[]>;

  /**
   * Get capabilities for a specific model
   */
  getModelCapabilities(model: string): Promise<ModelCapabilities>;

  /**
   * Perform a chat completion
   */
  chatCompletion(params: ChatCompletionParams): Promise<ChatCompletionResponse>;

  /**
   * Perform a streaming chat completion
   */
  streamCompletion(params: StreamCompletionParams): StreamResponse;

  /**
   * Generate embeddings
   */
  generateEmbeddings(params: EmbeddingParams): Promise<EmbeddingResponse>;

  /**
   * Count tokens in messages
   */
  countTokens(messages: Message[], model: string): Promise<number>;

  /**
   * Cancel ongoing requests
   */
  cancelRequests(): void;

  /**
   * Clean up resources
   */
  dispose(): Promise<void>;
}

/**
 * Model information
 */
export interface ModelInfo {
  /** Model identifier */
  id: string;
  /** Display name */
  name: string;
  /** Model description */
  description?: string;
  /** Model capabilities */
  capabilities: ModelCapabilities;
  /** Whether this is the default model */
  isDefault?: boolean;
  /** Model status */
  status: 'available' | 'deprecated' | 'preview' | 'unavailable';
}

// ============================================================================
// Error Types
// ============================================================================

/**
 * Base error class for LLM operations
 */
export class LLMError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly provider?: ProviderType,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'LLMError';
  }
}

/**
 * Authentication/Authorization error
 */
export class AuthenticationError extends LLMError {
  constructor(message: string, provider?: ProviderType) {
    super(message, 'AUTH_ERROR', provider);
    this.name = 'AuthenticationError';
  }
}

/**
 * Rate limiting error
 */
export class RateLimitError extends LLMError {
  constructor(
    message: string,
    public readonly retryAfter?: number,
    provider?: ProviderType
  ) {
    super(message, 'RATE_LIMIT', provider, { retryAfter });
    this.name = 'RateLimitError';
  }
}

/**
 * Model not found error
 */
export class ModelNotFoundError extends LLMError {
  constructor(model: string, provider?: ProviderType) {
    super(`Model '${model}' not found`, 'MODEL_NOT_FOUND', provider, { model });
    this.name = 'ModelNotFoundError';
  }
}

/**
 * Invalid request error
 */
export class InvalidRequestError extends LLMError {
  constructor(message: string, provider?: ProviderType, details?: Record<string, unknown>) {
    super(message, 'INVALID_REQUEST', provider, details);
    this.name = 'InvalidRequestError';
  }
}

/**
 * Network/Connection error
 */
export class NetworkError extends LLMError {
  constructor(message: string, provider?: ProviderType) {
    super(message, 'NETWORK_ERROR', provider);
    this.name = 'NetworkError';
  }
}

/**
 * Timeout error
 */
export class TimeoutError extends LLMError {
  constructor(timeoutMs: number, provider?: ProviderType) {
    super(`Request timed out after ${timeoutMs}ms`, 'TIMEOUT', provider, { timeoutMs });
    this.name = 'TimeoutError';
  }
}

/**
 * Content filter error
 */
export class ContentFilterError extends LLMError {
  constructor(message: string, provider?: ProviderType, details?: Record<string, unknown>) {
    super(message, 'CONTENT_FILTER', provider, details);
    this.name = 'ContentFilterError';
  }
}

// ============================================================================
// Factory and Registry
// ============================================================================

/**
 * Factory interface for creating provider instances
 */
export interface IProviderFactory {
  /**
   * Create a provider instance
   */
  create(config: ProviderConfig): ILLMProvider;
  
  /**
   * Register a custom provider implementation
   */
  registerProvider(type: string, implementation: new (config: ProviderConfig) => ILLMProvider): void;
  
  /**
   * Get supported provider types
   */
  getSupportedProviders(): ProviderType[];
}

// ============================================================================
// Response Normalizer Interface
// ============================================================================

/**
 * Interface for normalizing responses across different providers
 */
export interface IResponseNormalizer {
  /**
   * Normalize a provider-specific response to unified format
   */
  normalizeResponse(response: unknown, provider: ProviderType): ChatCompletionResponse;
  
  /**
   * Normalize streaming chunks
   */
  normalizeStreamChunk(chunk: unknown, provider: ProviderType): StreamChunk;
  
  /**
   * Normalize error responses
   */
  normalizeError(error: unknown, provider: ProviderType): LLMError;
}

// ============================================================================
// Message Format Converter Interface
// ============================================================================

/**
 * Interface for converting message formats between providers
 */
export interface IMessageConverter {
  /**
   * Convert unified message format to provider-specific format
   */
  toProviderFormat(messages: Message[], provider: ProviderType): unknown[];
  
  /**
   * Convert provider-specific format to unified format
   */
  fromProviderFormat(messages: unknown[], provider: ProviderType): Message[];
  
  /**
   * Convert tool definitions to provider format
   */
  convertTools(tools: ToolDefinition[], provider: ProviderType): unknown[];
  
  /**
   * Convert tool calls from provider format
   */
  convertToolCalls(toolCalls: unknown[], provider: ProviderType): ToolCall[];
}

// ============================================================================
// Export type utilities
// ============================================================================

/**
 * Utility type for extracting message content as string
 */
export type ExtractMessageContent<T extends Message> = T['content'] extends string 
  ? T['content'] 
  : T['content'] extends MessageContent 
    ? T['content'] extends TextContent 
      ? T['content']['text'] 
      : string 
    : string;

/**
 * Type guard for text content
 */
export function isTextContent(content: MessageContent): content is TextContent {
  return content.type === 'text';
}

/**
 * Type guard for tool call content
 */
export function isToolCallContent(content: MessageContent): content is ToolCallContent {
  return content.type === 'tool_call';
}

/**
 * Type guard for tool result content
 */
export function isToolResultContent(content: MessageContent): content is ToolResultContent {
  return content.type === 'tool_result';
}

/**
 * Type guard for image content
 */
export function isImageContent(content: MessageContent): content is ImageContent {
  return content.type === 'image';
}