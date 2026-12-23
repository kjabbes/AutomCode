import { NetFetch } from '../net/guard';
import { finish, joinUrl, requestJson, streamLines } from './http';
import { readSse } from './stream';
import { ChatRequest, Endpoint, ModelInfo, Provider, ProviderError, StreamEvent } from './types';

const API_VERSION = '2023-06-01';
const MAX_TOKENS = 4096;

interface MessagesEvent {
  type?: string;
  delta?: { type?: string; text?: string; stop_reason?: string };
  usage?: { input_tokens?: number; output_tokens?: number };
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
  error?: { message?: string };
}

/** Servers that speak the Anthropic Messages API (/v1/messages), e.g. Ollama, LM Studio, llama.cpp. */
export class AnthropicProvider implements Provider {
  constructor(
    readonly endpoint: Endpoint,
    private readonly net: NetFetch,
    private readonly apiKey?: string,
  ) {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'anthropic-version': API_VERSION };
    if (this.apiKey) h['x-api-key'] = this.apiKey;
    return h;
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
      url: joinUrl(this.endpoint.baseUrl, '/v1/messages'),
      headers: this.headers(),
      signal,
      idleMs: req.idleMs,
      body: {
        model: req.model,
        stream: true,
        max_tokens: MAX_TOKENS,
        temperature: req.temperature,
        system: req.system,
        messages: req.messages,
      },
    });
    let reason: 'stop' | 'length' = 'stop';
    let input: number | undefined;
    for await (const ev of readSse(lines)) {
      let data: MessagesEvent;
      try {
        data = JSON.parse(ev.data) as MessagesEvent;
      } catch {
        continue;
      }
      const type = data.type ?? ev.event;
      if (type === 'error') throw new ProviderError(data.error?.message ?? 'The server reported an error.', 'http');
      if (type === 'message_start') input = data.message?.usage?.input_tokens;
      if (type === 'content_block_delta' && data.delta?.type === 'text_delta' && data.delta.text) {
        yield { type: 'text', delta: data.delta.text };
      }
      if (type === 'message_delta') {
        if (data.delta?.stop_reason === 'max_tokens') reason = 'length';
        yield { type: 'usage', input, output: data.usage?.output_tokens };
      }
      if (type === 'message_stop') break;
    }
    yield { type: 'done', reason };
  }
}
