/** Line, NDJSON and SSE readers for streamed HTTP bodies. No network access here. */
import { ProviderError } from './types';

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
      const start = trimmed.length > 80 ? `${trimmed.slice(0, 80)}…` : trimmed;
      throw new ProviderError(`The server sent a line that isn't JSON: ${start}`, 'protocol');
    }
    yield value;
  }
}

export interface SseEvent {
  event?: string;
  data: string;
}

/** Server-sent events: `event:` and `data:` fields, dispatched on a blank line. */
export async function* readSse(lines: AsyncIterable<string>): AsyncGenerator<SseEvent> {
  let event: string | undefined;
  let data: string[] = [];
  for await (const line of lines) {
    if (line === '') {
      if (data.length > 0) yield { event, data: data.join('\n') };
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
  }
  if (data.length > 0) yield { event, data: data.join('\n') };
}
