export type ApiStyle = 'ollama' | 'openai' | 'anthropic';
export type Flavor = 'ollama' | 'lmstudio' | 'llamacpp' | 'openai' | 'anthropic';

export interface Endpoint {
  /** e.g. http://127.0.0.1:11434 (no trailing slash, no /v1) */
  baseUrl: string;
  style: ApiStyle;
  flavor: Flavor;
}

export interface ModelInfo {
  id: string;
  /** runs somewhere else even though the server is local (e.g. Ollama cloud models) */
  remote: boolean;
  /** short description, e.g. "7B · Q4_K_M" */
  detail?: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  model: string;
  system: string;
  messages: ChatMessage[];
  temperature: number;
  /** requested context size in tokens (sent as num_ctx to Ollama) */
  contextWindow: number;
  /** give up when no data arrives for this long */
  idleMs: number;
}

export type DoneReason = 'stop' | 'length' | 'aborted' | 'error';

export type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'usage'; input?: number; output?: number }
  | { type: 'done'; reason: DoneReason; message?: string };

export interface Provider {
  readonly endpoint: Endpoint;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  /** Never throws: errors end the stream with { type: 'done', reason: 'error' }. */
  chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent>;
}

export type ProviderErrorCode = 'unreachable' | 'http' | 'timeout' | 'blocked' | 'protocol' | 'refused-model';

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly code: ProviderErrorCode,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}
