import { NetFetch } from '../net/guard';
import { finish, joinUrl, requestJson, streamLines } from './http';
import { readNdjson } from './stream';
import { argsObject, ChatMessage, ChatRequest, Endpoint, ModelInfo, Provider, ProviderError, StreamEvent } from './types';

interface OllamaTagModel {
  name?: string;
  model?: string;
  remote_model?: string;
  remote_host?: string;
  details?: { parameter_size?: string; quantization_level?: string };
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
  const name = m.name ?? m.model ?? '';
  return Boolean(m.remote_model || m.remote_host) || /(^|[-:])cloud$/i.test(name);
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
    const data = await requestJson<{ models?: OllamaTagModel[] }>(this.net, joinUrl(this.endpoint.baseUrl, '/api/tags'), {
      headers: this.headers(),
      signal,
    });
    return (data.models ?? [])
      .filter((m) => m.name ?? m.model)
      .map((m) => ({
        id: (m.name ?? m.model) as string,
        remote: isRemoteOllamaModel(m),
        detail: [m.details?.parameter_size, m.details?.quantization_level].filter(Boolean).join(' · ') || undefined,
      }));
  }

  /** /api/show lists a model's capabilities; "tools" means it takes tool definitions. */
  async supportsTools(model: string, signal?: AbortSignal): Promise<boolean | undefined> {
    const data = await requestJson<{ capabilities?: unknown }>(this.net, joinUrl(this.endpoint.baseUrl, '/api/show'), {
      method: 'POST',
      headers: this.headers(),
      body: { model },
      signal,
    });
    return Array.isArray(data.capabilities) ? data.capabilities.includes('tools') : undefined;
  }

  /** Context size and GPU fit of a loaded model, from /api/ps. */
  async loadedInfo(model: string, signal?: AbortSignal): Promise<{ contextLength?: number; partialOffload: boolean } | undefined> {
    const data = await requestJson<{ models?: OllamaPsModel[] }>(this.net, joinUrl(this.endpoint.baseUrl, '/api/ps'), {
      headers: this.headers(),
      signal,
    });
    const m = (data.models ?? []).find((x) => x.name === model || x.model === model);
    if (!m) return undefined;
    const partialOffload = typeof m.size === 'number' && typeof m.size_vram === 'number' && m.size_vram < m.size;
    return { contextLength: m.context_length, partialOffload };
  }

  chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    return finish(this.stream(req, signal), signal);
  }

  private async *stream(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    if (isRemoteOllamaModel({ name: req.model })) {
      throw new ProviderError(`${req.model} is an Ollama cloud model. AutomCode only uses models that run on your server.`, 'refused-model');
    }
    const lines = streamLines(this.net, {
      url: joinUrl(this.endpoint.baseUrl, '/api/chat'),
      headers: this.headers(),
      signal,
      idleMs: req.idleMs,
      body: {
        model: req.model,
        stream: true,
        messages: [{ role: 'system', content: req.system }, ...toOllamaMessages(req.messages)],
        options: { num_ctx: req.contextWindow, temperature: req.temperature },
        ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: 'function', function: t })) } : {}),
      },
    });
    let calls = 0;
    for await (const raw of readNdjson(lines)) {
      const chunk = raw as OllamaChatChunk;
      if (chunk.error) throw new ProviderError(chunk.error, 'http');
      const text = chunk.message?.content;
      if (text) yield { type: 'text', delta: text };
      for (const tc of chunk.message?.tool_calls ?? []) {
        const name = tc.function?.name;
        if (!name) continue;
        calls++;
        yield { type: 'tool_call', call: { id: tc.id || `call_${calls}`, name, args: tc.function?.arguments ?? {} } };
      }
      if (chunk.done) {
        yield { type: 'usage', input: chunk.prompt_eval_count, output: chunk.eval_count };
        yield { type: 'done', reason: chunk.done_reason === 'length' ? 'length' : calls > 0 ? 'tool_calls' : 'stop' };
        return;
      }
    }
  }
}
