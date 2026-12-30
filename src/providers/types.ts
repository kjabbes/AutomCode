import { loopIn } from '../shared/text';

export type ApiStyle = 'ollama' | 'openai' | 'anthropic';
export type Flavor = 'ollama' | 'lmstudio' | 'llamacpp' | 'openai' | 'anthropic';

export interface Endpoint {
  /** e.g. http://127.0.0.1:11434 (no trailing slash, no /v1) */
  baseUrl: string;
  style: ApiStyle;
  flavor: Flavor;
  /** path in front of /chat/completions, /models and /messages; '/v1' when left out */
  apiPrefix?: string;
}

/** Where an OpenAI or Anthropic style endpoint lives, e.g. apiUrl(ep, '/chat/completions'). */
export function apiUrl(endpoint: Endpoint, path: string): string {
  return `${endpoint.baseUrl.replace(/\/+$/, '')}${endpoint.apiPrefix ?? '/v1'}${path}`;
}

/** A model name that marks an Ollama cloud model: it runs on ollama.com, not on the server. */
export function isCloudModelName(name: string): boolean {
  return /(^|[-:])cloud$/i.test(name);
}

/** BERT-like families: Ollama reports them for embedding models such as nomic-embed-text and bge-m3. */
const EMBEDDING_FAMILIES = new Set(['bert', 'nomic-bert', 'xlm-roberta', 'jina-bert', 'jina-bert-v2', 'roberta']);

/**
 * A model that turns text into vectors and can't chat: by its name (nomic-embed-text,
 * text-embedding-…, bge-m3, a reranker) or by its Ollama family. A guess, so it only decides which
 * model comes first; the user can still pick it.
 */
export function looksLikeEmbeddingModel(id: string, family?: string): boolean {
  if (family && EMBEDDING_FAMILIES.has(family.toLowerCase())) return true;
  return /embed|rerank|minilm|sentence-transformers|(^|[/:_-])(bge|gte|e5)-/i.test(id);
}

export interface ModelInfo {
  id: string;
  /** runs somewhere else even though the server is local (e.g. Ollama cloud models) */
  remote: boolean;
  /** false for a model that can't chat, such as an embedding model: never chosen as the default */
  chat?: false;
  /** short description, e.g. "7B · Q4_K_M" */
  detail?: string;
  /**
   * the context size the server runs the model with, where it says so: vLLM's max_model_len,
   * llama.cpp's n_ctx, or the context LM Studio loaded the model with
   */
  contextLength?: number;
  /** the longest reply the model can write, in tokens, where the list says so */
  maxReply?: number;
  /** whether it sees pictures, where the list says so: LM Studio and llama.cpp */
  vision?: boolean;
}

/** Ollama gives a model without a tag the tag latest, so "qwen2.5-coder" is "qwen2.5-coder:latest". */
export function sameModel(a: string, b: string): boolean {
  const bare = (name: string): string => name.replace(/:latest$/, '');
  return bare(a) === bare(b);
}

export interface ToolCall {
  id: string;
  name: string;
  /** parsed arguments, or the raw text when the model sent something that isn't valid JSON */
  args: unknown;
  /** the reply ended before this call was complete: at the output limit, or because it repeated itself without end */
  cut?: 'limit' | 'loop';
}

/** A tool definition in the OpenAI function shape; each provider converts it. */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON schema of the arguments object */
  parameters: Record<string, unknown>;
}

/** A picture for a model that can see: PNG or JPEG, because every server reads these two. */
export interface Picture {
  mime: 'image/png' | 'image/jpeg';
  /** base64 */
  data: string;
  /** about how many tokens the model spends on it */
  tokens: number;
}

export type ChatMessage =
  | { role: 'user'; content: string; pictures?: Picture[] }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; callId: string; name: string; content: string };

type UserMessage = Extract<ChatMessage, { role: 'user' }>;

/** Adds a user message to the one in front of it: some chat templates want the roles to take turns. */
export function joinUser(to: UserMessage, next: UserMessage): void {
  to.content += `\n\n${next.content}`;
  if (next.pictures?.length) to.pictures = [...(to.pictures ?? []), ...next.pictures];
}

/**
 * The same templates, such as the ones of Mistral's models, want an answer between the result of a tool and a user message
 * right behind it: a picture that the model opened, or the next message after Stop.
 */
export function takeTurns(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.flatMap((m, i): ChatMessage[] => (m.role === 'user' && messages[i - 1]?.role === 'tool' ? [{ role: 'assistant', content: 'OK.' }, m] : [m]));
}

export interface ChatRequest {
  model: string;
  system: string;
  messages: ChatMessage[];
  temperature: number;
  /** requested context size in tokens (sent as num_ctx to Ollama) */
  contextWindow: number;
  /** the longest reply in tokens, for the API that wants a number (Anthropic) */
  maxReply?: number;
  /** give up when no data arrives for this long, or for three times as long before the first piece */
  idleMs: number;
  /** native tool definitions; left out when the model gets no tools or uses the text format */
  tools?: ToolSpec[];
  /** false: answer at once, without thinking first. Not every server and model can do that. */
  think?: false;
  /** what this model wants otherwise in the body of the request: a value adds or replaces a field, null leaves it out */
  fields?: Readonly<Record<string, unknown>>;
}

/** The body of a request with what its model wants otherwise. */
export function bodyFor(req: ChatRequest, body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries({ ...body, ...req.fields }).filter(([, value]) => value !== null && value !== undefined));
}

export type DoneReason = 'stop' | 'length' | 'tool_calls' | 'aborted' | 'error';

export type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'usage'; input?: number; output?: number }
  /** one more piece of a call, whose arguments go so far: the call itself comes at its end */
  | { type: 'writing'; tool: string; args: string }
  /** the server is busy, and `message` says when the request goes there again. Without one, it goes there now */
  | { type: 'waiting'; message?: string }
  /**
   * `code` says why an 'error' happened: 'unreachable' when the server didn't answer at all; `cause` is the error itself.
   * A 'length' with a `message`: AutomCode ended the reply itself. `keep`: so many characters of its text say something, the
   * rest only repeats them
   */
  | { type: 'done'; reason: DoneReason; message?: string; keep?: number; code?: ProviderErrorCode; cause?: unknown };

/** What a provider reads from its server. Thinking in a field of its own goes no further than finish(). */
export type ServerEvent = StreamEvent | { type: 'thought'; delta: string };

export interface Provider {
  readonly endpoint: Endpoint;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  /** Whether the model accepts native tool definitions, and whether it sees pictures. Left out: the server doesn't say here. */
  abilities(model: string, signal?: AbortSignal): Promise<{ tools?: boolean; vision?: boolean }>;
  /** Never throws: errors end the stream with { type: 'done', reason: 'error' }. */
  chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent>;
  /** Context size and GPU fit of a loaded model, where the server reports them (Ollama). */
  loadedInfo?(model: string, signal?: AbortSignal): Promise<{ contextLength?: number; partialOffload: boolean } | undefined>;
}

export type ProviderErrorCode = 'unreachable' | 'http' | 'timeout' | 'blocked' | 'protocol' | 'refused-model';

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly code: ProviderErrorCode,
    readonly status?: number,
    /** the names of the fields in the request that was refused */
    readonly sent: readonly string[] = [],
    /** in how many seconds the server wants to be asked again, where it says so; Infinity when that wouldn't help */
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** The model, or a filter in front of it, doesn't answer what the chat holds. That stays in the chat, so the next message there tends to end the same way. */
export const declined = (why?: string): ProviderError =>
  new ProviderError(['The model declined this request.', why?.trim(), 'Put it another way in a new chat, or choose another model.'].filter(Boolean).join(' '), 'http');

/** What a server answers while the same request can work in a moment: at a limit (429), full or still loading the model (503), overloaded (529, Anthropic). */
const BUSY = [429, 503, 529];
export const isBusy = (e: unknown): e is ProviderError => e instanceof ProviderError && BUSY.includes(e.status ?? 0);

/** An error in a stream, whose own status is 200. Anthropic says there by name that it is overloaded, and OpenRouter sends the status along. */
export function streamError(error: unknown): ProviderError {
  const { type, code } = objectOf(error) ?? {};
  return new ProviderError(errorTextOf(error), 'http', type === 'overloaded_error' ? 529 : BUSY.find((status) => status === code));
}

/** True when the server refused what the request holds, rather than the key, the address or the moment. */
export const isInvalid = (e: unknown): boolean => e instanceof ProviderError && (e.status === 400 || e.status === 422);

/** Fields that a request can't do without. Tools are no field to leave out either: they go as text then. */
const NEEDED = new Set(['model', 'messages', 'system', 'stream', 'tools', 'options']);
/** What servers call a field when they don't use its name. */
const ALSO_CALLED: Record<string, RegExp> = { stream_options: /include_usage/i, reasoning_effort: /reasoning|effort/i };

/** The fields of a refused request that it can do without. */
export const optionalFields = (sent: readonly string[]): string[] => sent.filter((field) => !NEEDED.has(field));

/** The optional field that a refusal is about, such as "`temperature` is deprecated for this model." */
export function refusedField(message: string | undefined, sent: readonly string[]): string | undefined {
  const words = new Set(message?.toLowerCase().match(/[\w-]+/g));
  const fields = optionalFields(sent);
  return fields.find((field) => words.has(field.toLowerCase())) ?? fields.find((field) => ALSO_CALLED[field]?.test(message ?? ''));
}

/** A chat template without a system role (Gemma 2, early Mistral templates on vLLM, TGI or llama-server). */
export function isNoSystemRoleError(message: string | undefined): boolean {
  return /system role|role ['"]?system['"]? is not supported|roles must alternate/i.test(message ?? '');
}

/**
 * A refusal because the prompt is longer than the model's context, and the context size when the
 * server names it: vLLM and OpenAI-compatible gateways, llama-server, LM Studio, Anthropic, TGI.
 */
export function contextOverflow(message: string | undefined): { limit?: number } | undefined {
  const m = message ?? '';
  if (!/maximum context length|context_length_exceeded|exceeds the (?:available )?context|context length of only|prompt is too long|max_new_tokens`? must be <=/i.test(m)) return undefined;
  const n = /maximum context length is (\d+)|context size \((\d+) tokens?\)|context length of only (\d+)|(\d+) maximum|must be <= (\d+)/i.exec(m);
  const limit = Number(n?.slice(1).find(Boolean));
  return { limit: limit > 0 ? limit : undefined };
}

/**
 * Servers answer this way when a model can't take tool definitions: Ollama says "… does not support
 * tools", vLLM started without tool parsing '"auto" tool choice requires --enable-auto-tool-choice …',
 * llama-server without --jinja "tools param requires --jinja flag", LiteLLM "… does not support
 * parameters: ['tools'] …", and other gateways "does not support tool calling" or "No endpoints found
 * that support tool use".
 */
export function isNoToolsError(message: string | undefined): boolean {
  return /does(?: not|n't) support tool|tools? (?:use |calling )?(?:are|is) not supported|support tool use|tool choice requires|enable-auto-tool-choice|requires --jinja|does not support parameters\b[^\]}]*\btools\b/i.test(
    message ?? '',
  );
}

/**
 * Servers answer this way when a model can't see: llama-server "image input is not supported", Ollama "… missing data
 * required for image input", LM Studio "Vision add-on is not loaded, but images were provided", vLLM "… is not a
 * multimodal model" and "At most 0 image(s) may be provided", and gateways "does not support images", "image_url is
 * only supported by certain models" or "No endpoints found that support image input".
 */
export function isNoPicturesError(message: string | undefined): boolean {
  return /image input is not supported|missing data required for image|vision add-?on is not loaded|not a multimodal model|at most 0 image|does(?: not|n't) support (?:image|vision|multimodal)|(?:image_url|images?|vision) (?:is|are) (?:only supported by certain|not supported)|support image input/i.test(
    message ?? '',
  );
}

// What a server sends is checked field by field: a buggy server, or a proxy's error page, must
// end a reply with a clear message, never with "Cannot read properties of null".

/** A server's field as text; a number or an object in its place counts as missing. */
export const textOf = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** A token count, or undefined. */
export const countOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** True or false, or undefined for anything else. */
export const boolOf = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);

/** A JSON object, or undefined for anything else (null, an array, a string). */
export function objectOf(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

export const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** What an error field says: the text, or the message of an error object. */
function errorTextOf(v: unknown): string {
  const text = textOf(v) ?? textOf(objectOf(v)?.message);
  return text?.trim() ? text : 'The server reported an error.';
}

/** Tool arguments as an object, the way every server can read them in the conversation. */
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

/**
 * Reasoning that a server sends in a field of its own (Ollama's thinking, reasoning_content, an
 * Anthropic thinking block) isn't kept. Only its <think> markers go into the reply, so the chat shows
 * "Thinking…" while it lasts.
 */
export function thinkMarkers(): { reasoning(delta: string): ServerEvent[]; close(): ServerEvent[] } {
  let open = false;
  const mark = (next: boolean): ServerEvent[] => {
    if (open === next) return [];
    open = next;
    return [{ type: 'text', delta: next ? '<think>' : '</think>' }];
  };
  return { reasoning: (delta) => [...mark(true), { type: 'thought', delta }], close: () => mark(false) };
}

/** So many values in a row aren't meant any more. */
const ENDLESS = 50;
/** Nor are so many rounds of a longer text, when each is the same to the letter. */
const ROUNDS = 5;
const LONG = 20;
/** As much of a list as the model needs to recognise it. */
const SHOWN_CHARS = 160;

/**
 * Small models can go on listing values without end, and only the output limit stops them, minutes later: as in
 * -in 1001,1002,1003, or in a circle of the same few filters. Numbers aside, the text then ends with the same
 * characters over and over. Returns how that list begins, to show it to the model, or undefined when the text
 * doesn't end in one.
 */
export function endlessList(text: string): string | undefined {
  // one sign for each number and for each run of the same character: a line of dashes isn't a list
  const parts = [...text.matchAll(/\d+|(\D)\1*/g)];
  const signs = parts.map((p) => p[1] ?? '#').join('');
  for (let length = 2; length * 2 <= signs.length; length++) {
    const value = signs.slice(-length);
    let first = signs.length - length;
    while (first >= length && signs.startsWith(value, first - length)) first -= length;
    const last = text.slice(parts[signs.length - length].index);
    if (signs.length - first < length * ENDLESS && !(length >= LONG && text.endsWith(last.repeat(ROUNDS)))) continue;
    const start = parts[first].index;
    // from the filter it belongs to: the text may still be JSON, with \n for a new line
    const before = text.slice(Math.max(0, start - 60), start).replace(/^.*(?:[|;\n]|\\n)\s*/s, '');
    return (before + text.slice(start, parts[first + 5 * length]?.index)).slice(0, SHOWN_CHARS).replace(/[\s,;]+$/, '');
  }
  return undefined;
}

/** A text that repeats itself for so long isn't meant that way. A page with the same card 50 times is shorter, and so is a board for a game. */
const LOOP_CHARS = 30_000;
export const REPEATED = 'The model repeated itself without end, so AutomCode ended the reply.';

/**
 * Where a part of a reply that comes in pieces begins to repeat itself (loopIn). `piece` is the length of the last one:
 * only every 1,000 characters there is a look, because each goes through all of the text.
 */
export function repeatsAt(text: string, piece: number): number | undefined {
  return Math.floor(text.length / 1000) > Math.floor((text.length - piece) / 1000) ? loopIn(text, LOOP_CHARS) : undefined;
}

/**
 * Why the arguments of a call won't come to an end by themselves, as the chat shows it. `piece` as above. A file may hold a
 * long list, but not the same text over and over.
 */
export function endlessCall(name: string, args: string, piece: number): string | undefined {
  if (/^run_/.test(name) && Math.floor(args.length / 200) > Math.floor((args.length - piece) / 200) && endlessList(args.slice(-6000))) {
    return 'The model listed values without end, so AutomCode ended the reply.';
  }
  return repeatsAt(args, piece) === undefined ? undefined : REPEATED;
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
