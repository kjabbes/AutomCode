import { NetFetch } from '../net/guard';
import { finish, requestJson, streamLines } from './http';
import { readSse } from './stream';
import {
  apiUrl,
  argsObject,
  ChatMessage,
  ChatRequest,
  countOf,
  Endpoint,
  errorTextOf,
  isCloudModelName,
  ModelInfo,
  objectOf,
  parseArgs,
  Provider,
  ProviderError,
  StreamEvent,
  textOf,
} from './types';

const API_VERSION = '2023-06-01';
const MAX_TOKENS = 4096;

interface MessagesEvent {
  type?: string;
  index?: number;
  content_block?: { type?: string; id?: string; name?: string; input?: unknown };
  delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
  usage?: { input_tokens?: number; output_tokens?: number };
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
  error?: { message?: string };
}

type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

/** Tool results travel in user messages, and roles must alternate, so neighbours with the same role merge. */
function toAnthropicMessages(messages: ChatMessage[]): { role: 'user' | 'assistant'; content: Block[] }[] {
  const out: { role: 'user' | 'assistant'; content: Block[] }[] = [];
  const push = (role: 'user' | 'assistant', block: Block): void => {
    const last = out[out.length - 1];
    if (last?.role === role) last.content.push(block);
    else out.push({ role, content: [block] });
  };
  for (const m of messages) {
    if (m.role === 'tool') {
      push('user', { type: 'tool_result', tool_use_id: m.callId, content: m.content });
    } else if (m.role === 'assistant') {
      if (m.content) push('assistant', { type: 'text', text: m.content });
      for (const c of m.toolCalls ?? []) push('assistant', { type: 'tool_use', id: c.id, name: c.name, input: argsObject(c.args) });
    } else {
      push('user', { type: 'text', text: m.content });
    }
  }
  return out;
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
    const data = await requestJson<{ data?: { id?: string }[] }>(this.net, apiUrl(this.endpoint, '/models'), {
      headers: this.headers(),
      signal,
    });
    return (data.data ?? []).filter((m) => m.id).map((m) => ({ id: m.id as string, remote: isCloudModelName(m.id as string) }));
  }

  async supportsTools(): Promise<boolean | undefined> {
    return undefined;
  }

  chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    return finish(this.stream(req, signal), signal);
  }

  private async *stream(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const lines = streamLines(this.net, {
      url: apiUrl(this.endpoint, '/messages'),
      headers: this.headers(),
      signal,
      idleMs: req.idleMs,
      body: {
        model: req.model,
        stream: true,
        max_tokens: MAX_TOKENS,
        temperature: req.temperature,
        system: req.system,
        messages: toAnthropicMessages(req.messages),
        ...(req.tools?.length
          ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) }
          : {}),
      },
    });
    let reason: 'stop' | 'length' | 'tool_calls' = 'stop';
    let input: number | undefined;
    const tools = new Map<number, { id: string; name: string; json: string }>();
    for await (const ev of readSse(lines)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(ev.data);
      } catch {
        continue;
      }
      // MessagesEvent is the shape; each field is checked, since servers differ
      const data = objectOf(parsed) as Partial<Record<keyof MessagesEvent, unknown>> | undefined;
      if (!data) continue;
      const type = textOf(data.type) ?? ev.event;
      const index = typeof data.index === 'number' ? data.index : 0;
      if (type === 'error') throw new ProviderError(errorTextOf(data.error), 'http');
      if (type === 'message_start') input = countOf(objectOf(objectOf(data.message)?.usage)?.input_tokens);
      const block = objectOf(data.content_block);
      if (type === 'content_block_start' && block?.type === 'tool_use') {
        const given = objectOf(block.input);
        const start = given && Object.keys(given).length > 0 ? JSON.stringify(given) : '';
        tools.set(index, { id: textOf(block.id) || `call_${tools.size + 1}`, name: textOf(block.name) ?? '', json: start });
      }
      const delta = objectOf(data.delta);
      if (type === 'content_block_delta') {
        const text = textOf(delta?.text);
        if (delta?.type === 'text_delta' && text) yield { type: 'text', delta: text };
        const part = textOf(delta?.partial_json);
        if (delta?.type === 'input_json_delta' && part) {
          const tool = tools.get(index);
          if (tool) tool.json += part;
        }
      }
      if (type === 'content_block_stop') {
        const tool = tools.get(index);
        if (tool?.name.trim()) {
          tools.delete(index);
          yield { type: 'tool_call', call: { id: tool.id, name: tool.name, args: parseArgs(tool.json) } };
        }
      }
      if (type === 'message_delta') {
        if (delta?.stop_reason === 'max_tokens') reason = 'length';
        else if (delta?.stop_reason === 'tool_use') reason = 'tool_calls';
        yield { type: 'usage', input, output: countOf(objectOf(data.usage)?.output_tokens) };
      }
      if (type === 'message_stop') break;
    }
    yield { type: 'done', reason };
  }
}
