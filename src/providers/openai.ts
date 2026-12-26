import { NetFetch } from '../net/guard';
import { finish, joinUrl, requestJson, streamLines } from './http';
import { eventJson, notStreamed, readSse } from './stream';
import {
  apiUrl,
  argsObject,
  boolOf,
  ChatMessage,
  ChatRequest,
  countOf,
  endlessList,
  Endpoint,
  errorTextOf,
  isCloudModelName,
  listOf,
  looksLikeEmbeddingModel,
  ModelInfo,
  objectOf,
  parseArgs,
  Provider,
  ProviderError,
  StreamEvent,
  textOf,
  thinkMarkers,
} from './types';

interface OpenAiToolDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: unknown };
}

interface OpenAiDelta {
  content?: string | null;
  /** reasoning, from vLLM, llama.cpp, DeepSeek and others (reasoning_content) or OpenRouter and Ollama (reasoning) */
  reasoning_content?: string | null;
  reasoning?: string | null;
  tool_calls?: OpenAiToolDelta[];
}

interface OpenAiChunk {
  choices?: {
    delta?: OpenAiDelta;
    /** the whole reply, from a server that ignored stream: true */
    message?: OpenAiDelta;
    finish_reason?: string | null;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { message?: string } | string;
}

function toOpenAiMessages(messages: ChatMessage[]): unknown[] {
  return messages.map((m) => {
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.callId, content: m.content };
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        content: m.content,
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          // always valid JSON: LM Studio answers 500 to a call with broken arguments, and to every request after it
          function: { name: c.name, arguments: JSON.stringify(argsObject(c.args)) },
        })),
      };
    }
    if (m.role === 'user' && m.pictures?.length) {
      const pictures = m.pictures.map((p) => ({ type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.data}` } }));
      return { role: 'user', content: [...pictures, { type: 'text', text: m.content }] };
    }
    return { role: m.role, content: m.content };
  });
}

/** What LM Studio's /api/v1/models says about a model: whether it sees pictures, and the context of its loaded instance. */
function inLmStudio(list: unknown, id: string): { contextLength?: number; vision?: boolean } {
  for (const item of listOf(objectOf(list)?.models)) {
    const model = objectOf(item);
    const instances = listOf(model?.loaded_instances).map(objectOf);
    if (model?.key !== id && !instances.some((i) => i?.id === id)) continue;
    const sizes = instances.filter((i) => model?.key === id || i?.id === id).map((i) => countOf(objectOf(i?.config)?.context_length));
    return { contextLength: sizes.find(Boolean), vision: boolOf(objectOf(model?.capabilities)?.vision) };
  }
  return {};
}

/**
 * The model list of an OpenAI or Anthropic style server, with the context each model runs with and whether
 * it sees pictures, where the server says so: vLLM's max_model_len in the list, llama.cpp's n_ctx and
 * modalities in /props, LM Studio's loaded context and capabilities in /api/v1/models. Those two are asked of
 * any server and fail quietly where they don't exist, since a URL that names the API leaves the flavor unknown.
 */
export async function listApiModels(net: NetFetch, endpoint: Endpoint, headers: Record<string, string>, signal?: AbortSignal): Promise<ModelInfo[]> {
  const extra = (path: string): Promise<unknown> => requestJson<unknown>(net, joinUrl(endpoint.baseUrl, path), { headers, signal }).catch(() => undefined);
  const [list, props, lmStudio] = await Promise.all([requestJson<unknown>(net, apiUrl(endpoint, '/models'), { headers, signal }), extra('/props'), extra('/api/v1/models')]);
  // llama-server gives each request one slot; default_generation_settings.n_ctx is the context of one
  const slot = countOf(objectOf(objectOf(props)?.default_generation_settings)?.n_ctx);
  const sees = boolOf(objectOf(objectOf(props)?.modalities)?.vision);
  return listOf(objectOf(list)?.data).flatMap((item): ModelInfo[] => {
    const id = textOf(objectOf(item)?.id);
    if (!id) return [];
    // Ollama's OpenAI API lists its cloud models too
    const info: ModelInfo = { id, remote: isCloudModelName(id) };
    const studio = inLmStudio(lmStudio, id);
    const size = countOf(objectOf(item)?.max_model_len) || studio.contextLength || slot;
    if (size) info.contextLength = size;
    const vision = studio.vision ?? sees;
    if (vision !== undefined) info.vision = vision;
    // LM Studio lists its embedding models here too, such as text-embedding-nomic-embed-text-v1.5
    if (looksLikeEmbeddingModel(id)) {
      info.chat = false;
      info.detail = 'embedding model';
    }
    return [info];
  });
}

/** LM Studio loads a model when a request first names it, so its context may be known only after a reply. */
export async function lmStudioLoaded(
  net: NetFetch,
  endpoint: Endpoint,
  headers: Record<string, string>,
  model: string,
  signal?: AbortSignal,
): Promise<{ contextLength: number; partialOffload: boolean } | undefined> {
  const { contextLength } = inLmStudio(await requestJson<unknown>(net, joinUrl(endpoint.baseUrl, '/api/v1/models'), { headers, signal }), model);
  return contextLength ? { contextLength, partialOffload: false } : undefined;
}

/** Collects streamed tool-call pieces by index; arguments arrive as text fragments. */
class ToolCallCollector {
  private readonly calls: { id?: string; name: string; args: string; looked: number }[] = [];
  private readonly byIndex = new Map<number, number>();
  /** a script or a command that lists values without end; a file may hold such a list */
  endless = false;

  /** One piece, shaped like OpenAiToolDelta; each field is checked. Without an index, its place in the list counts. */
  add(delta: Record<string, unknown>, position: number): void {
    const index = typeof delta.index === 'number' && Number.isInteger(delta.index) ? delta.index : position;
    const id = textOf(delta.id);
    let slot = this.byIndex.get(index);
    // a new id on a known index means the server reuses indexes: start another call
    if (slot !== undefined && id && this.calls[slot].id && this.calls[slot].id !== id) slot = undefined;
    if (slot === undefined) {
      slot = this.calls.push({ name: '', args: '', looked: 0 }) - 1;
      this.byIndex.set(index, slot);
    }
    const call = this.calls[slot];
    if (id) call.id = id;
    const fn = objectOf(delta.function);
    const name = textOf(fn?.name);
    if (name && name !== call.name) call.name += name;
    const args = fn?.arguments;
    if (typeof args === 'string') call.args += args;
    else if (args && typeof args === 'object') call.args = JSON.stringify(args);
    if (/^run_/.test(call.name) && call.args.length - call.looked > 200) {
      call.looked = call.args.length;
      this.endless = endlessList(call.args.slice(-6000)) !== undefined;
    }
  }

  *events(): Generator<StreamEvent> {
    let n = 0;
    for (const c of this.calls) {
      n++;
      if (c.name.trim()) yield { type: 'tool_call', call: { id: c.id || `call_${n}`, name: c.name, args: parseArgs(c.args) } };
    }
  }
}

/** OpenAI-compatible servers: LM Studio, llama.cpp, vLLM and others. */
export class OpenAiProvider implements Provider {
  constructor(
    readonly endpoint: Endpoint,
    private readonly net: NetFetch,
    private readonly apiKey?: string,
  ) {}

  private headers(): Record<string, string> {
    return this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {};
  }

  listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    return listApiModels(this.net, this.endpoint, this.headers(), signal);
  }

  /** LM Studio and llama.cpp give every model a tool format, and the model list says whether it sees pictures; others can't say. */
  async abilities(): Promise<{ tools?: boolean; vision?: boolean }> {
    return {};
  }

  /** The context LM Studio loaded the model with; other servers have no such list, and the request fails. */
  loadedInfo(model: string, signal?: AbortSignal): Promise<{ contextLength?: number; partialOffload: boolean } | undefined> {
    return lmStudioLoaded(this.net, this.endpoint, this.headers(), model, signal);
  }

  chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    return finish(this.stream(req, signal), signal);
  }

  /** Asks for token counts in the stream; off for good once a server refuses the field. */
  private askUsage = true;
  /** models that refused to answer without thinking first */
  private readonly alwaysThink = new Set<string>();

  private async *stream(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    for (;;) {
      const usage = this.askUsage;
      const atOnce = req.think === false && !this.alwaysThink.has(req.model);
      let started = false;
      try {
        for await (const ev of this.read(req, signal, usage, atOnce)) {
          started = true;
          yield ev;
        }
        return;
      } catch (e) {
        // a strict server may refuse a field it doesn't know: ask once more without it, before anything arrived
        const refused = (field: RegExp): boolean => !started && e instanceof ProviderError && (e.status === 400 || e.status === 422) && field.test(e.message);
        if (usage && refused(/stream_options|include_usage/i)) this.askUsage = false;
        else if (atOnce && refused(/reasoning|effort/i)) this.alwaysThink.add(req.model);
        else throw e;
      }
    }
  }

  private async *read(req: ChatRequest, signal: AbortSignal, usage: boolean, atOnce: boolean): AsyncGenerator<StreamEvent> {
    const lines = streamLines(this.net, {
      url: apiUrl(this.endpoint, '/chat/completions'),
      headers: this.headers(),
      signal,
      idleMs: req.idleMs,
      body: {
        model: req.model,
        stream: true,
        ...(usage ? { stream_options: { include_usage: true } } : {}),
        ...(atOnce ? { reasoning_effort: 'none' } : {}),
        temperature: req.temperature,
        messages: [...(req.system ? [{ role: 'system', content: req.system }] : []), ...toOpenAiMessages(req.messages)],
        ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: 'function', function: t })) } : {}),
      },
    });
    let reason: 'stop' | 'length' = 'stop';
    const calls = new ToolCallCollector();
    const think = thinkMarkers();
    for await (const ev of readSse(lines)) {
      if (ev.data === '[DONE]') break;
      // OpenAiChunk is the shape; each field is checked, since servers differ. Data that isn't JSON is a keep-alive.
      const chunk = eventJson(ev) as Partial<Record<keyof OpenAiChunk, unknown>> | undefined;
      if (!chunk) continue;
      if (chunk.error) throw new ProviderError(errorTextOf(chunk.error), 'http');
      const choice = objectOf(listOf(chunk.choices)[0]);
      // a server that ignored stream: true sends the whole reply as one message
      const delta = objectOf(choice?.delta) ?? (ev.whole ? objectOf(choice?.message) : undefined);
      if (ev.whole && !delta) throw notStreamed(ev.data);
      if (textOf(delta?.reasoning_content) || textOf(delta?.reasoning)) yield* think.reasoning();
      const text = textOf(delta?.content);
      if (text) {
        yield* think.close();
        yield { type: 'text', delta: text };
      }
      for (const [position, tc] of listOf(delta?.tool_calls).entries()) {
        const piece = objectOf(tc);
        if (piece) calls.add(piece, position);
      }
      if (calls.endless) break; // this closes the connection, and the server stops
      if (choice?.finish_reason === 'length') reason = 'length';
      const usage = objectOf(chunk.usage);
      if (usage) yield { type: 'usage', input: countOf(usage.prompt_tokens), output: countOf(usage.completion_tokens) };
    }
    yield* think.close();
    let called = 0;
    for (const ev of calls.events()) {
      called++;
      yield ev;
    }
    if (calls.endless) yield { type: 'done', reason: 'length', message: 'The model listed values without end, so AutomCode ended the reply.' };
    else yield { type: 'done', reason: reason === 'length' ? 'length' : called > 0 ? 'tool_calls' : 'stop' };
  }
}
