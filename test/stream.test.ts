import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventJson, readLines, readNdjson, readSse } from '../src/providers/stream';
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

test("readSse ends with llama-server's error line, as text or JSON", async () => {
  const json = ['data: {"a":1}', '', 'error: {"code":500,"message":"slot unavailable","type":"server_error"}', ''];
  const seen: unknown[] = [];
  await assert.rejects(async () => {
    for await (const ev of readSse(fromArray(json))) seen.push(ev);
  }, /slot unavailable/);
  assert.deepEqual(seen, [{ event: undefined, data: '{"a":1}' }], 'the events before it still count');
  await assert.rejects(collect(readSse(fromArray(['error: the model crashed']))), /the model crashed/);
});

test('readSse gives a body without any event whole, and ignores id and retry', async () => {
  const pretty = JSON.stringify({ choices: [{ message: { content: 'Hi' } }] }, null, 2).split('\n');
  assert.deepEqual(await collect(readSse(fromArray(pretty))), [{ data: pretty.join('\n'), whole: true }]);
  assert.deepEqual(await collect(readSse(fromArray(['id: 7', 'retry: 100', 'data: x', '']))), [{ event: undefined, data: 'x' }]);
  assert.deepEqual(await collect(readSse(fromArray(['<p>noise</p>', 'data: x', '']))), [{ event: undefined, data: 'x' }], 'a stream with events is never whole');
});

test('eventJson skips keep-alive text, but a whole body has to be JSON', () => {
  assert.deepEqual(eventJson({ data: '{"a":1}' }), { a: 1 });
  assert.equal(eventJson({ data: 'keep-alive' }), undefined);
  assert.deepEqual(eventJson({ data: '{"a":1}', whole: true }), { a: 1 });
  assert.throws(() => eventJson({ data: '<html><body>Sign in to the proxy</body></html>', whole: true }), /didn't stream its reply: <html><body>Sign in/);
});

test('stripThinking hides complete and unfinished think blocks', () => {
  assert.deepEqual(stripThinking('<think>hmm</think>\n\nAnswer'), { text: 'Answer', thinking: false });
  assert.deepEqual(stripThinking('<think>still going'), { text: '', thinking: true });
  assert.deepEqual(stripThinking('Plain'), { text: 'Plain', thinking: false });
  // a server without a reasoning parser drops the opening tag
  assert.deepEqual(stripThinking('first I check the file\n</think>\n\nAnswer'), { text: 'Answer', thinking: false });
  assert.deepEqual(stripThinking('drafting ```tool\n{"name": "delete_file"}\n```</think>Done'), { text: 'Done', thinking: false });
});
