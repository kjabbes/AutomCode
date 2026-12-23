import { NetFetch } from '../net/guard';
import { finish, joinUrl, requestJson, streamLines } from './http';
import { readSse } from './stream';
import { ChatRequest, Endpoint, ModelInfo, Provider, ProviderError, StreamEvent } from './types';

interface OpenAiChunk {
  choices?: { delta?: { content?: string | null; reasoning_content?: string | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { message?: string } | string;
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
    const data = await requestJson<{ data?: { id?: string }[] }>(this.net, joinUrl(this.endpoint.baseUrl, '/v1/models'), {
      headers: this.headers(),
      signal,
    });
    return (data.data ?? []).filter((m) => m.id).map((m) => ({ id: m.id as string, remote: false }));
  }

  chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    return finish(this.stream(req, signal), signal);
  }

  private async *stream(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const lines = streamLines(this.net, {
      url: joinUrl(this.endpoint.baseUrl, '/v1/chat/completions'),
      headers: this.headers(),
      signal,
      idleMs: req.idleMs,
      body: {
        model: req.model,
        stream: true,
        temperature: req.temperature,
        messages: [{ role: 'system', content: req.system }, ...req.messages],
      },
    });
    let reason: 'stop' | 'length' = 'stop';
    for await (const ev of readSse(lines)) {
      if (ev.data === '[DONE]') break;
      let chunk: OpenAiChunk;
      try {
        chunk = JSON.parse(ev.data) as OpenAiChunk;
      } catch {
        continue; // ignore non-JSON keep-alive data
      }
      if (chunk.error) {
        const message = typeof chunk.error === 'string' ? chunk.error : chunk.error.message;
        throw new ProviderError(message ?? 'The server reported an error.', 'http');
      }
      const choice = chunk.choices?.[0];
      const text = choice?.delta?.content;
      if (text) yield { type: 'text', delta: text };
      if (choice?.finish_reason === 'length') reason = 'length';
      if (chunk.usage) yield { type: 'usage', input: chunk.usage.prompt_tokens, output: chunk.usage.completion_tokens };
    }
    yield { type: 'done', reason };
  }
}
