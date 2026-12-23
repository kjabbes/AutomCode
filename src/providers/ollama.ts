import { NetFetch } from '../net/guard';
import { finish, joinUrl, requestJson, streamLines } from './http';
import { readNdjson } from './stream';
import { ChatRequest, Endpoint, ModelInfo, Provider, ProviderError, StreamEvent } from './types';

interface OllamaTagModel {
  name?: string;
  model?: string;
  remote_model?: string;
  remote_host?: string;
  details?: { parameter_size?: string; quantization_level?: string };
}

interface OllamaChatChunk {
  message?: { content?: string; thinking?: string };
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
        messages: [{ role: 'system', content: req.system }, ...req.messages],
        options: { num_ctx: req.contextWindow, temperature: req.temperature },
      },
    });
    for await (const raw of readNdjson(lines)) {
      const chunk = raw as OllamaChatChunk;
      if (chunk.error) throw new ProviderError(chunk.error, 'http');
      const text = chunk.message?.content;
      if (text) yield { type: 'text', delta: text };
      if (chunk.done) {
        yield { type: 'usage', input: chunk.prompt_eval_count, output: chunk.eval_count };
        yield { type: 'done', reason: chunk.done_reason === 'length' ? 'length' : 'stop' };
        return;
      }
    }
  }
}
