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

export interface ToolCall {
  id: string;
  name: string;
  /** parsed arguments, or the raw text when the model sent something that isn't valid JSON */
  args: unknown;
}

/** A tool definition in the OpenAI function shape; each provider converts it. */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON schema of the arguments object */
  parameters: Record<string, unknown>;
}

export type ChatMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; callId: string; name: string; content: string };

export interface ChatRequest {
  model: string;
  system: string;
  messages: ChatMessage[];
  temperature: number;
  /** requested context size in tokens (sent as num_ctx to Ollama) */
  contextWindow: number;
  /** give up when no data arrives for this long */
  idleMs: number;
  /** native tool definitions; left out when the model gets no tools or uses the text format */
  tools?: ToolSpec[];
}

export type DoneReason = 'stop' | 'length' | 'tool_calls' | 'aborted' | 'error';

export type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'usage'; input?: number; output?: number }
  | { type: 'done'; reason: DoneReason; message?: string };

export interface Provider {
  readonly endpoint: Endpoint;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  /** Whether the model accepts native tool definitions; undefined when the server can't tell. */
  supportsTools(model: string, signal?: AbortSignal): Promise<boolean | undefined>;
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

/** Servers answer this way when a model can't take tool definitions (e.g. Ollama: "… does not support tools"). */
export function isNoToolsError(message: string | undefined): boolean {
  return /does not support tools|tools? (?:are|is) not supported|tool use is not supported|doesn't support tool/i.test(message ?? '');
}

/** Tool arguments as an object, for APIs that want one (Ollama, Anthropic). */
export function argsObject(args: unknown): Record<string, unknown> {
  if (typeof args === 'object' && args !== null && !Array.isArray(args)) return args as Record<string, unknown>;
  if (typeof args === 'string') {
    try {
      const parsed = JSON.parse(args) as unknown;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // not JSON: send an empty object; the tool result already told the model what went wrong
    }
  }
  return {};
}

/** Parses streamed argument text; keeps the raw text when it isn't valid JSON. */
export function parseArgs(raw: string): unknown {
  const text = raw.trim();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return raw;
  }
}
