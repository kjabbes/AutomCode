import { NetFetch } from '../net/guard';
import { finish, requestJson, streamLines } from './http';
import { readSse } from './stream';
import {
  apiUrl,
  ChatMessage,
  ChatRequest,
  countOf,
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
} from './types';

interface OpenAiToolDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: unknown };
}

interface OpenAiChunk {
  choices?: {
    delta?: { content?: string | null; reasoning_content?: string | null; tool_calls?: OpenAiToolDelta[] };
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
          function: { name: c.name, arguments: typeof c.args === 'string' ? c.args : JSON.stringify(c.args ?? {}) },
        })),
      };
    }
    return { role: m.role, content: m.content };
  });
}

/** Collects streamed tool-call pieces by index; arguments arrive as text fragments. */
class ToolCallCollector {
  private readonly calls: { id?: string; name: string; args: string }[] = [];
  private readonly byIndex = new Map<number, number>();

  /** One piece, shaped like OpenAiToolDelta; each field is checked. */
  add(delta: Record<string, unknown>): void {
    const index = typeof delta.index === 'number' && Number.isInteger(delta.index) ? delta.index : 0;
    const id = textOf(delta.id);
    let slot = this.byIndex.get(index);
    // a new id on a known index means the server reuses indexes: start another call
    if (slot !== undefined && id && this.calls[slot].id && this.calls[slot].id !== id) slot = undefined;
    if (slot === undefined) {
      slot = this.calls.push({ name: '', args: '' }) - 1;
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

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const data = await requestJson<{ data?: { id?: string; max_model_len?: unknown }[] }>(this.net, apiUrl(this.endpoint, '/models'), {
      headers: this.headers(),
      signal,
    });
    // Ollama's OpenAI API lists its cloud models too; vLLM says how much context it runs each model with
    return (data.data ?? [])
      .filter((m) => m.id)
      .map((m) => {
        const info: ModelInfo = { id: m.id as string, remote: isCloudModelName(m.id as string) };
        if (typeof m.max_model_len === 'number' && Number.isFinite(m.max_model_len) && m.max_model_len > 0) info.contextLength = m.max_model_len;
        // LM Studio lists its embedding models here too, such as text-embedding-nomic-embed-text-v1.5
        if (looksLikeEmbeddingModel(info.id)) {
          info.chat = false;
          info.detail = 'embedding model';
        }
        return info;
      });
  }

  /** LM Studio and llama.cpp give every model a tool format; others can't say. */
  async supportsTools(): Promise<boolean | undefined> {
    return undefined;
  }

  chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    return finish(this.stream(req, signal), signal);
  }

  /** Asks for token counts in the stream; off for good once a server refuses the field. */
  private askUsage = true;

  private async *stream(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    for (;;) {
      const usage = this.askUsage;
      let started = false;
      try {
        for await (const ev of this.read(req, signal, usage)) {
          started = true;
          yield ev;
        }
        return;
      } catch (e) {
        // a strict server may refuse stream_options: ask once more without it, before anything arrived
        const refused = e instanceof ProviderError && (e.status === 400 || e.status === 422) && /stream_options|include_usage/i.test(e.message);
        if (!usage || started || !refused) throw e;
        this.askUsage = false;
      }
    }
  }

  private async *read(req: ChatRequest, signal: AbortSignal, usage: boolean): AsyncGenerator<StreamEvent> {
    const lines = streamLines(this.net, {
      url: apiUrl(this.endpoint, '/chat/completions'),
      headers: this.headers(),
      signal,
      idleMs: req.idleMs,
      body: {
        model: req.model,
        stream: true,
        ...(usage ? { stream_options: { include_usage: true } } : {}),
        temperature: req.temperature,
        messages: [{ role: 'system', content: req.system }, ...toOpenAiMessages(req.messages)],
        ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: 'function', function: t })) } : {}),
      },
    });
    let reason: 'stop' | 'length' = 'stop';
    const calls = new ToolCallCollector();
    for await (const ev of readSse(lines)) {
      if (ev.data === '[DONE]') break;
      let parsed: unknown;
      try {
        parsed = JSON.parse(ev.data);
      } catch {
        continue; // ignore non-JSON keep-alive data
      }
      // OpenAiChunk is the shape; each field is checked, since servers differ
      const chunk = objectOf(parsed) as Partial<Record<keyof OpenAiChunk, unknown>> | undefined;
      if (!chunk) continue;
      if (chunk.error) throw new ProviderError(errorTextOf(chunk.error), 'http');
      const choice = objectOf(listOf(chunk.choices)[0]);
      const delta = objectOf(choice?.delta);
      const text = textOf(delta?.content);
      if (text) yield { type: 'text', delta: text };
      for (const tc of listOf(delta?.tool_calls)) {
        const piece = objectOf(tc);
        if (piece) calls.add(piece);
      }
      if (choice?.finish_reason === 'length') reason = 'length';
      const usage = objectOf(chunk.usage);
      if (usage) yield { type: 'usage', input: countOf(usage.prompt_tokens), output: countOf(usage.completion_tokens) };
    }
    let called = 0;
    for (const ev of calls.events()) {
      called++;
      yield ev;
    }
    yield { type: 'done', reason: reason === 'length' ? 'length' : called > 0 ? 'tool_calls' : 'stop' };
  }
}
