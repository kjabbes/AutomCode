import { NetFetch } from '../net/guard';
import { finish, joinUrl, requestJson, streamLines } from './http';
import { readNdjson } from './stream';
import {
  argsObject,
  bodyFor,
  ChatMessage,
  ChatRequest,
  countOf,
  Endpoint,
  isCloudModelName,
  listOf,
  looksLikeEmbeddingModel,
  ModelInfo,
  objectOf,
  Provider,
  ProviderError,
  sameModel,
  ServerEvent,
  streamError,
  StreamEvent,
  textOf,
  thinkMarkers,
} from './types';

interface OllamaTagModel {
  name?: string;
  model?: string;
  remote_model?: string;
  remote_host?: string;
  details?: { parameter_size?: string; quantization_level?: string; family?: unknown };
}

interface OllamaToolCall {
  id?: string;
  function?: { name?: string; arguments?: unknown };
}

interface OllamaChatChunk {
  message?: { content?: string; thinking?: string; tool_calls?: OllamaToolCall[] };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

interface OllamaPsModel {
  name?: string;
  model?: string;
  size?: number;
  size_vram?: number;
  context_length?: number;
}

/**
 * Ollama can serve "cloud" models through localhost that actually run on ollama.com.
 * AutomCode refuses them: /api/tags marks them with remote_model/remote_host, and their
 * names end in -cloud or :cloud.
 */
export function isRemoteOllamaModel(m: OllamaTagModel): boolean {
  return Boolean(m.remote_model || m.remote_host) || isCloudModelName(m.name ?? m.model ?? '');
}

function toOllamaMessages(messages: ChatMessage[]): unknown[] {
  return messages.map((m) => {
    if (m.role === 'tool') return { role: 'tool', content: m.content, tool_name: m.name };
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        content: m.content,
        tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: argsObject(c.args) } })),
      };
    }
    if (m.role === 'user' && m.pictures?.length) return { role: 'user', content: m.content, images: m.pictures.map((p) => p.data) };
    return { role: m.role, content: m.content };
  });
}

export class OllamaProvider implements Provider {
  constructor(
    readonly endpoint: Endpoint,
    private readonly net: NetFetch,
    private readonly apiKey?: string,
  ) {}

  private headers(): Record<string, string> {
    return this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {};
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const data = await requestJson<unknown>(this.net, joinUrl(this.endpoint.baseUrl, '/api/tags'), {
      headers: this.headers(),
      signal,
    });
    return listOf(objectOf(data)?.models).flatMap((item) => {
      const m = objectOf(item) as OllamaTagModel | undefined;
      const id = textOf(m?.name) ?? textOf(m?.model);
      if (!m || !id) return [];
      const embedding = looksLikeEmbeddingModel(id, textOf(m.details?.family));
      const info: ModelInfo = {
        id,
        remote: isRemoteOllamaModel(m),
        detail: [embedding ? 'embedding model' : undefined, m.details?.parameter_size, m.details?.quantization_level].filter(Boolean).join(' · ') || undefined,
      };
      if (embedding) info.chat = false;
      return [info];
    });
  }

  /** /api/show lists a model's capabilities: "tools" means it takes tool definitions, "vision" that it sees pictures. */
  async abilities(model: string, signal?: AbortSignal): Promise<{ tools?: boolean; vision?: boolean }> {
    const data = await requestJson<unknown>(this.net, joinUrl(this.endpoint.baseUrl, '/api/show'), {
      method: 'POST',
      headers: this.headers(),
      body: { model },
      signal,
    });
    const capabilities = objectOf(data)?.capabilities;
    return Array.isArray(capabilities) ? { tools: capabilities.includes('tools'), vision: capabilities.includes('vision') } : {};
  }

  /** Context size and GPU fit of a loaded model, from /api/ps. */
  async loadedInfo(model: string, signal?: AbortSignal): Promise<{ contextLength?: number; partialOffload: boolean } | undefined> {
    const data = await requestJson<unknown>(this.net, joinUrl(this.endpoint.baseUrl, '/api/ps'), {
      headers: this.headers(),
      signal,
    });
    const named = (name: unknown): boolean => typeof name === 'string' && sameModel(name, model);
    const m = listOf(objectOf(data)?.models)
      .map((item) => objectOf(item) as OllamaPsModel | undefined)
      .find((x) => named(x?.name) || named(x?.model));
    if (!m) return undefined;
    const partialOffload = typeof m.size === 'number' && typeof m.size_vram === 'number' && m.size_vram < m.size;
    return { contextLength: countOf(m.context_length), partialOffload };
  }

  chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    return finish(() => this.stream(req, signal), signal);
  }

  private async *stream(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ServerEvent> {
    if (isRemoteOllamaModel({ name: req.model })) {
      throw new ProviderError(`${req.model} is an Ollama cloud model. AutomCode only uses models that run on your server.`, 'refused-model');
    }
    const lines = streamLines(this.net, {
      url: joinUrl(this.endpoint.baseUrl, '/api/chat'),
      headers: this.headers(),
      signal,
      idleMs: req.idleMs,
      body: bodyFor(req, {
        model: req.model,
        stream: true,
        messages: [...(req.system ? [{ role: 'system', content: req.system }] : []), ...toOllamaMessages(req.messages)],
        options: { num_ctx: req.contextWindow, temperature: req.temperature },
        ...(req.think === false ? { think: false } : {}),
        ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: 'function', function: t })) } : {}),
      }),
    });
    let calls = 0;
    const think = thinkMarkers();
    for await (const raw of readNdjson(lines)) {
      // OllamaChatChunk is what Ollama sends; each field is checked, since another server may send less
      const chunk = objectOf(raw) as Partial<Record<keyof OllamaChatChunk, unknown>> | undefined;
      if (!chunk) continue;
      if (chunk.error) throw streamError(chunk.error);
      const message = objectOf(chunk.message);
      const thought = textOf(message?.thinking);
      if (thought) yield* think.reasoning(thought);
      const text = textOf(message?.content);
      if (text) {
        yield* think.close();
        yield { type: 'text', delta: text };
      }
      for (const item of listOf(message?.tool_calls)) {
        const tc = objectOf(item);
        const fn = objectOf(tc?.function);
        const name = textOf(fn?.name);
        if (!name?.trim()) continue;
        calls++;
        yield* think.close();
        yield { type: 'tool_call', call: { id: textOf(tc?.id) || `call_${calls}`, name, args: fn?.arguments ?? {} } };
      }
      if (chunk.done === true) {
        yield* think.close();
        yield { type: 'usage', input: countOf(chunk.prompt_eval_count), output: countOf(chunk.eval_count) };
        yield { type: 'done', reason: chunk.done_reason === 'length' ? 'length' : calls > 0 ? 'tool_calls' : 'stop' };
        return;
      }
    }
  }
}
