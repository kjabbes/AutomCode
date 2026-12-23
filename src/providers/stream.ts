/** Line, NDJSON and SSE readers for streamed HTTP bodies. No network access here. */
import { errorTextOf, objectOf, ProviderError } from './types';

/** Splits a byte stream into lines (without \r\n). Multi-byte characters may span chunks. */
export async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        yield line.endsWith('\r') ? line.slice(0, -1) : line;
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) yield buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
    finished = true;
  } finally {
    // Stopped early (consumer broke out or aborted): close the connection.
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

const startOf = (text: string): string => (text.length > 80 ? `${text.slice(0, 80)}…` : text);

/** Parses newline-delimited JSON; blank lines are skipped. A line that isn't JSON ends the stream with a ProviderError. */
export async function* readNdjson(lines: AsyncIterable<string>): AsyncGenerator<unknown> {
  for await (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let value: unknown;
    try {
      value = JSON.parse(trimmed);
    } catch {
      // such as a proxy's HTML page
      throw new ProviderError(`The server sent a line that isn't JSON: ${startOf(trimmed)}`, 'protocol');
    }
    yield value;
  }
}

export interface SseEvent {
  event?: string;
  data: string;
  /** set when the body wasn't an event stream at all: `data` is the whole body (see readSse) */
  whole?: true;
}

/** What an error field says, as text or JSON. */
function errorOf(value: string): unknown {
  try {
    const parsed = JSON.parse(value) as unknown;
    return objectOf(parsed)?.error ?? parsed;
  } catch {
    return value;
  }
}

/**
 * Server-sent events: `event:` and `data:` fields, dispatched on a blank line. An `error:` field, as
 * llama-server sends when a reply fails after it started, ends the stream with a ProviderError. A body
 * without any event, from a server that ignored stream: true or answered 200 with a JSON error, comes
 * out as one event with `whole` set.
 */
export async function* readSse(lines: AsyncIterable<string>): AsyncGenerator<SseEvent> {
  let event: string | undefined;
  let data: string[] = [];
  let seen = false;
  const body: string[] = [];
  for await (const line of lines) {
    if (line === '') {
      if (data.length > 0) {
        seen = true;
        yield { event, data: data.join('\n') };
      }
      event = undefined;
      data = [];
      continue;
    }
    if (line.startsWith(':')) continue; // comment / keep-alive
    const colon = line.indexOf(':');
    const field = colon >= 0 ? line.slice(0, colon) : line;
    let value = colon >= 0 ? line.slice(colon + 1) : '';
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
    else if (field === 'error') throw new ProviderError(errorTextOf(errorOf(value)), 'http');
    else if (!seen && field !== 'id' && field !== 'retry') body.push(line);
  }
  if (data.length > 0) yield { event, data: data.join('\n') };
  else if (!seen && body.length > 0) yield { data: body.join('\n'), whole: true };
}

/** A body the server sent instead of a stream, which isn't a reply AutomCode can read. */
export function notStreamed(body: string): ProviderError {
  return new ProviderError(`The server didn't stream its reply: ${startOf(body.trim())}`, 'protocol');
}

/** The JSON object an event carries, or undefined, such as for keep-alive text. A whole body that isn't one is an error. */
export function eventJson(ev: SseEvent): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(ev.data);
  } catch {
    value = undefined;
  }
  const json = objectOf(value);
  if (!json && ev.whole) throw notStreamed(ev.data);
  return json;
}
