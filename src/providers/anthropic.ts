import { NetFetch } from '../net/guard';
import { finish, streamLines } from './http';
import { listApiModels, lmStudioLoaded } from './openai';
import { eventJson, notStreamed, readSse } from './stream';
import {
  apiUrl,
  argsObject,
  bodyFor,
  ChatMessage,
  ChatRequest,
  countOf,
  declined,
  endlessCall,
  Endpoint,
  listOf,
  ModelInfo,
  objectOf,
  parseArgs,
  Provider,
  ServerEvent,
  streamError,
  StreamEvent,
  textOf,
  thinkMarkers,
} from './types';

export const API_VERSION = '2023-06-01';
/** The API wants a limit for each reply. Every model can write this much. */
export const LEAST_REPLY = 4096;

interface MessagesEvent {
  type?: string;
  index?: number;
  content_block?: { type?: string; id?: string; name?: string; input?: unknown };
  delta?: { type?: string; text?: string; thinking?: string; partial_json?: string; stop_reason?: string; stop_details?: { explanation?: string } };
  usage?: { input_tokens?: number; output_tokens?: number };
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
  error?: { message?: string };
}

type Block =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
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
      for (const p of m.pictures ?? []) push('user', { type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } });
      push('user', { type: 'text', text: m.content });
    }
  }
  return out;
}

/**
 * A server that ignored stream: true sends the whole reply as one body: a message, or an error. A
 * message comes back as the events a stream would have had, so it is read the same way.
 */
function wholeEvents(body: Record<string, unknown>, raw: string): Record<string, unknown>[] {
  if (body.type === 'error' || body.error) return [body];
  if (body.type !== 'message') throw notStreamed(raw);
  const blocks = listOf(body.content).flatMap((item, index) => {
    const block = objectOf(item);
    if (!block) return [];
    const delta = block.type === 'text' ? { type: 'text_delta', text: block.text } : block.type === 'thinking' ? { type: 'thinking_delta', thinking: block.thinking } : undefined;
    return [{ type: 'content_block_start', index, content_block: block }, ...(delta ? [{ type: 'content_block_delta', index, delta }] : []), { type: 'content_block_stop', index }];
  });
  return [{ type: 'message_start', message: body }, ...blocks, { type: 'message_delta', delta: { stop_reason: body.stop_reason, stop_details: body.stop_details }, usage: body.usage }];
}

/** All tokens of the prompt: input_tokens leaves out what the server read from or wrote to its cache. */
function promptTokens(usage: Record<string, unknown> | undefined): number | undefined {
  const input = countOf(usage?.input_tokens);
  if (input === undefined) return undefined;
  return input + (countOf(usage?.cache_read_input_tokens) ?? 0) + (countOf(usage?.cache_creation_input_tokens) ?? 0);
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

  /** The same list as the OpenAI style: these servers answer /v1/models in its shape. */
  listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    return listApiModels(this.net, this.endpoint, this.headers(), signal);
  }

  async abilities(): Promise<{ tools?: boolean; vision?: boolean }> {
    return {};
  }

  /** The context LM Studio loaded the model with; other servers have no such list, and the request fails. */
  loadedInfo(model: string, signal?: AbortSignal): Promise<{ contextLength?: number; partialOffload: boolean } | undefined> {
    return lmStudioLoaded(this.net, this.endpoint, this.headers(), model, signal);
  }

  chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    return finish(() => this.stream(req, signal), signal);
  }

  private async *stream(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ServerEvent> {
    const lines = streamLines(this.net, {
      url: apiUrl(this.endpoint, '/messages'),
      headers: this.headers(),
      signal,
      idleMs: req.idleMs,
      body: bodyFor(req, {
        model: req.model,
        stream: true,
        max_tokens: req.maxReply ?? LEAST_REPLY,
        // the Messages API takes 0 to 1; the settings allow up to 2
        temperature: Math.min(1, req.temperature),
        system: req.system || undefined,
        messages: toAnthropicMessages(req.messages),
        ...(req.tools?.length
          ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) }
          : {}),
      }),
    });
    let reason: 'stop' | 'length' | 'tool_calls' = 'stop';
    let endless: string | undefined;
    let input: number | undefined;
    const tools = new Map<number, { id: string; name: string; json: string }>();
    const think = thinkMarkers();
    read: for await (const ev of readSse(lines)) {
      const body = eventJson(ev);
      if (!body) continue;
      for (const event of ev.whole ? wholeEvents(body, ev.data) : [body]) {
        // MessagesEvent is the shape; each field is checked, since servers differ
        const data = event as Partial<Record<keyof MessagesEvent, unknown>>;
        const type = textOf(data.type) ?? ev.event;
        const index = typeof data.index === 'number' ? data.index : 0;
        if (type === 'error' || data.error) throw streamError(data.error);
        if (type === 'message_start') input = promptTokens(objectOf(objectOf(data.message)?.usage));
        const block = objectOf(data.content_block);
        if (type === 'content_block_start' && block?.type === 'tool_use') {
          const given = objectOf(block.input);
          const start = given && Object.keys(given).length > 0 ? JSON.stringify(given) : '';
          tools.set(index, { id: textOf(block.id) || `call_${tools.size + 1}`, name: textOf(block.name) ?? '', json: start });
        }
        const delta = objectOf(data.delta);
        if (type === 'content_block_delta') {
          const thought = textOf(delta?.thinking);
          if (delta?.type === 'thinking_delta' && thought) yield* think.reasoning(thought);
          const text = textOf(delta?.text);
          if (delta?.type === 'text_delta' && text) {
            yield* think.close();
            yield { type: 'text', delta: text };
          }
          const part = textOf(delta?.partial_json);
          if (delta?.type === 'input_json_delta' && part) {
            const tool = tools.get(index);
            if (tool) {
              tool.json += part;
              endless = endlessCall(tool.name, tool.json, part.length);
              if (endless) break read; // this closes the connection, and the server stops
              yield { type: 'writing', tool: tool.name, args: tool.json };
            }
          }
        }
        if (type === 'content_block_stop') {
          const tool = tools.get(index);
          if (tool?.name.trim()) {
            tools.delete(index);
            yield* think.close();
            yield { type: 'tool_call', call: { id: tool.id, name: tool.name, args: parseArgs(tool.json) } };
          }
        }
        if (type === 'message_delta') {
          if (delta?.stop_reason === 'refusal') throw declined(textOf(objectOf(delta.stop_details)?.explanation));
          if (delta?.stop_reason === 'max_tokens' || delta?.stop_reason === 'model_context_window_exceeded') reason = 'length';
          else if (delta?.stop_reason === 'tool_use') reason = 'tool_calls';
          yield { type: 'usage', input, output: countOf(objectOf(data.usage)?.output_tokens) };
        }
        if (type === 'message_stop') break read;
      }
    }
    yield* think.close();
    // a block without an end, from the server or because the model wouldn't come to one: the call is still there
    for (const tool of tools.values()) {
      if (tool.name.trim()) yield { type: 'tool_call', call: { id: tool.id, name: tool.name, args: parseArgs(tool.json) } };
    }
    if (endless) yield { type: 'done', reason: 'length', message: endless };
    else yield { type: 'done', reason };
  }
}
