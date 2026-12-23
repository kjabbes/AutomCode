import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeBaseUrl } from '../src/providers/http';
import { readLines, readNdjson, readSse } from '../src/providers/stream';
import { stripThinking } from '../src/shared/think';

function body(chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(typeof c === 'string' ? enc.encode(c) : c);
      controller.close();
    },
  });
}

async function collect<T>(gen: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of gen) out.push(x);
  return out;
}

async function* fromArray<T>(items: T[]): AsyncGenerator<T> {
  for (const i of items) yield i;
}

test('readLines joins chunks and strips CR', async () => {
  assert.deepEqual(await collect(readLines(body(['a\r\nb', 'c\n', 'd']))), ['a', 'bc', 'd']);
});

test('readLines keeps a multi-byte character that spans two chunks', async () => {
  const bytes = new TextEncoder().encode('ä€\n');
  assert.deepEqual(await collect(readLines(body([bytes.slice(0, 3), bytes.slice(3)]))), ['ä€']);
});

test('readNdjson skips blank lines', async () => {
  assert.deepEqual(await collect(readNdjson(fromArray(['{"a":1}', '', '  ', '{"b":2}']))), [{ a: 1 }, { b: 2 }]);
});

test('readSse handles events, comments and multi-line data', async () => {
  const lines = [': keep-alive', 'event: message_start', 'data: {"a":1}', '', 'data: line1', 'data:line2', '', 'data: [DONE]'];
  assert.deepEqual(await collect(readSse(fromArray(lines))), [
    { event: 'message_start', data: '{"a":1}' },
    { event: undefined, data: 'line1\nline2' },
    { event: undefined, data: '[DONE]' },
  ]);
});

test('normalizeBaseUrl', () => {
  assert.equal(normalizeBaseUrl('localhost:1234'), 'http://localhost:1234');
  assert.equal(normalizeBaseUrl(' http://box:8000/v1/ '), 'http://box:8000');
  assert.equal(normalizeBaseUrl('https://llm.example.com/'), 'https://llm.example.com');
});

test('stripThinking hides complete and unfinished think blocks', () => {
  assert.deepEqual(stripThinking('<think>hmm</think>\n\nAnswer'), { text: 'Answer', thinking: false });
  assert.deepEqual(stripThinking('<think>still going'), { text: '', thinking: true });
  assert.deepEqual(stripThinking('Plain'), { text: 'Plain', thinking: false });
});
