import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTextToolCalls } from '../src/agent/toolText';
import { toolsFor } from '../src/agent/tools';
import { validateCall } from '../src/agent/validate';
import type { NetFetch } from '../src/net/guard';
import { createProvider } from '../src/providers/discovery';
import type { ApiStyle, ChatRequest, StreamEvent } from '../src/providers/types';
import type { ToolName } from '../src/ui/protocol';

// Seeded, so a failure comes back the same way: the seed is in the message.

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rand = () => number;
const pick = <T>(r: Rand, list: readonly T[]): T => list[Math.floor(r() * list.length)];
const chance = (r: Rand, p: number): boolean => r() < p;

const STRINGS = ['', ' ', 'read_file', 'src/a.ts', '{"path": ', '```', '```tool', '\u0000', 'äöü 😀', '\ud800', 'null', '[DONE]', 'x'.repeat(300), '\n', 'call_1', 'tool_use', 'stop', 'length'];
const KEYS = ['path', 'arguments', 'name', 'function', 'id', 'index', 'content', 'text', 'tool_calls', 'choices', 'delta', 'message', 'done', 'error', 'type', 'usage', 'query', 'edits', 'search', 'replace', 'command', 'options', '__proto__', 'constructor', 'toString'];

function randomString(r: Rand): string {
  if (chance(r, 0.6)) return pick(r, STRINGS);
  let s = '';
  const n = Math.floor(r() * 12);
  for (let i = 0; i < n; i++) s += String.fromCharCode(Math.floor(r() * 0x3000));
  return s;
}

function randomValue(r: Rand, depth = 0): unknown {
  const kinds = depth > 3 ? 5 : 7;
  switch (Math.floor(r() * kinds)) {
    case 0:
      return null;
    case 1:
      return chance(r, 0.5);
    case 2:
      return pick(r, [0, -1, 1, 3, 2.5, 1e308, -1e308, 42, 2 ** 53]);
    case 3:
    case 4:
      return randomString(r);
    case 5:
      return Array.from({ length: Math.floor(r() * 4) }, () => randomValue(r, depth + 1));
    default: {
      const o: Record<string, unknown> = {};
      for (let i = Math.floor(r() * 5); i > 0; i--) o[pick(r, KEYS)] = randomValue(r, depth + 1);
      return o;
    }
  }
}

/** Either a value of the right shape or a random one in its place. */
const or = <T>(r: Rand, value: T): unknown => (chance(r, 0.25) ? randomValue(r, 2) : value);

function ollamaLine(r: Rand): string {
  switch (Math.floor(r() * 6)) {
    case 0:
      return JSON.stringify({ message: or(r, { content: or(r, 'hello ') }), done: false });
    case 1:
      return JSON.stringify({ message: { content: '', tool_calls: or(r, [{ id: or(r, 'c1'), function: or(r, { name: or(r, 'read_file'), arguments: or(r, { path: 'a.ts' }) }) }]) } });
    case 2:
      return JSON.stringify({ done: or(r, true), done_reason: or(r, 'stop'), prompt_eval_count: or(r, 10), eval_count: or(r, 5) });
    case 3:
      return JSON.stringify({ error: or(r, 'model failed') });
    case 4:
      return JSON.stringify(randomValue(r));
    default:
      return randomString(r);
  }
}

function openAiLines(r: Rand): string[] {
  const data = (v: unknown): string[] => [`data: ${typeof v === 'string' ? v : JSON.stringify(v)}`, ''];
  switch (Math.floor(r() * 8)) {
    case 0:
      return data({ choices: or(r, [or(r, { delta: or(r, { content: or(r, 'hi ') }), finish_reason: or(r, null) })]) });
    case 1:
      return data({ choices: [{ delta: { tool_calls: or(r, [{ index: or(r, 0), id: or(r, 'call_1'), function: or(r, { name: or(r, 'read_file'), arguments: or(r, '{"path": "a') }) }]) } }] });
    case 2:
      return data({ choices: [{ delta: { tool_calls: [{ index: or(r, 0), function: { arguments: or(r, '.ts"}') } }] } }] });
    case 3:
      return data({ choices: [], usage: or(r, { prompt_tokens: or(r, 12), completion_tokens: or(r, 3) }) });
    case 4:
      return data({ error: or(r, { message: or(r, 'boom') }) });
    case 5:
      return data(randomValue(r));
    case 6:
      return [pick(r, ['data: [DONE]', ': keep-alive', 'event: ping', 'retry: 10', 'data:', 'data: {', '']), ''];
    default:
      return [randomString(r)];
  }
}

function anthropicLines(r: Rand): string[] {
  const ev = (type: string, v: unknown): string[] => [`event: ${type}`, `data: ${JSON.stringify(v)}`, ''];
  switch (Math.floor(r() * 9)) {
    case 0:
      return ev('message_start', { type: 'message_start', message: or(r, { usage: or(r, { input_tokens: or(r, 20) }) }) });
    case 1:
      return ev('content_block_start', { type: 'content_block_start', index: or(r, 0), content_block: or(r, { type: 'tool_use', id: or(r, 'toolu_1'), name: or(r, 'read_file'), input: or(r, {}) }) });
    case 2:
      return ev('content_block_delta', { type: 'content_block_delta', index: or(r, 0), delta: or(r, { type: 'input_json_delta', partial_json: or(r, '{"path": "a.ts"}') }) });
    case 3:
      return ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: or(r, { type: 'text_delta', text: or(r, 'hi ') }) });
    case 4:
      return ev('content_block_stop', { type: 'content_block_stop', index: or(r, 0) });
    case 5:
      return ev('message_delta', { type: 'message_delta', delta: or(r, { stop_reason: or(r, 'tool_use') }), usage: or(r, { output_tokens: or(r, 7) }) });
    case 6:
      return ev('error', { type: 'error', error: or(r, { message: or(r, 'overloaded') }) });
    case 7:
      return ev(randomString(r), randomValue(r));
    default:
      return [randomString(r)];
  }
}

/** The body as bytes, sometimes with broken UTF-8, cut into chunks at random places. */
function chunked(r: Rand, text: string): Uint8Array[] {
  let bytes = Buffer.from(text, 'utf8');
  if (chance(r, 0.2)) bytes = Buffer.concat([bytes.subarray(0, Math.floor(r() * bytes.length)), Buffer.from([0xff, 0xc3]), bytes.subarray(Math.floor(r() * bytes.length))]);
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; ) {
    const n = 1 + Math.floor(r() * 64);
    chunks.push(bytes.subarray(i, i + n));
    i += n;
  }
  return chunks;
}

function fakeNet(chunks: Uint8Array[]): NetFetch {
  return async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          for (const chunk of chunks) c.enqueue(chunk);
          c.close();
        },
      }),
      { status: 200 },
    );
}

const REQUEST: ChatRequest = { model: 'mock-coder:7b', system: 'sys', messages: [{ role: 'user', content: 'hi' }], temperature: 0.2, contextWindow: 8192, idleMs: 5000 };

/** What a stream may give the session, whatever the server sent. */
function checkEvents(events: StreamEvent[], seed: number): void {
  const at = `seed ${seed}`;
  assert.equal(events.filter((e) => e.type === 'done').length, 1, `${at}: exactly one done`);
  assert.equal(events.at(-1)?.type, 'done', `${at}: done comes last`);
  for (const ev of events) {
    if (ev.type === 'text') assert.equal(typeof ev.delta, 'string', `${at}: text is a string`);
    if (ev.type === 'tool_call') {
      assert.equal(typeof ev.call.name, 'string', `${at}: a call's name is a string`);
      assert.ok(ev.call.name.trim(), `${at}: a call has a name`);
      assert.equal(typeof ev.call.id, 'string', `${at}: a call's id is a string`);
      assert.ok(ev.call.id, `${at}: a call has an id`);
    }
    if (ev.type === 'usage') {
      for (const n of [ev.input, ev.output]) assert.ok(n === undefined || (typeof n === 'number' && Number.isFinite(n) && n >= 0), `${at}: token counts are numbers (${String(n)})`);
    }
    if (ev.type === 'done' && ev.reason === 'error') {
      assert.equal(typeof ev.message, 'string', `${at}: an error says what happened`);
      assert.doesNotMatch(ev.message ?? '', /Cannot read|is not a function|is not iterable|of undefined|of null|Unexpected token|in JSON at position|\[object Object\]/, `${at}: no raw JavaScript error`);
    }
  }
}

async function fuzzProvider(style: ApiStyle, lines: (r: Rand) => string[], runs: number): Promise<void> {
  for (let seed = 1; seed <= runs; seed++) {
    const r = random(seed * 7919 + style.length);
    const body = Array.from({ length: 1 + Math.floor(r() * 12) }, () => lines(r)).flat().join('\n');
    const provider = createProvider({ baseUrl: 'http://127.0.0.1:1', style, flavor: style === 'ollama' ? 'ollama' : style }, fakeNet(chunked(r, body)));
    const events: StreamEvent[] = [];
    for await (const ev of provider.chat(REQUEST, AbortSignal.timeout(5000))) events.push(ev);
    checkEvents(events, seed);
  }
}

test('Ollama streams: whatever a server sends, one clean done and well-typed events', async () => {
  await fuzzProvider('ollama', (r) => [ollamaLine(r)], 400);
});

test('OpenAI-style streams: whatever a server sends, one clean done and well-typed events', async () => {
  await fuzzProvider('openai', openAiLines, 400);
});

test('Anthropic streams: whatever a server sends, one clean done and well-typed events', async () => {
  await fuzzProvider('anthropic', anthropicLines, 400);
});

const NAMES = ['read_file', 'readFile', 'functions.read_file', 'list_files', 'search_code', 'grep', 'replace_in_file', 'write_file', 'delete_file', 'run_command', 'run_diag_script', 'check_system', 'ask_user', 'read_link', 'launch_rocket', '', ' ', 'READ-FILE'];

function randomArgs(r: Rand): unknown {
  const v = randomValue(r);
  switch (Math.floor(r() * 4)) {
    case 0:
      return v;
    case 1:
      return JSON.stringify(v);
    case 2: {
      // broken JSON: cut at a random place, or fenced, or with a trailing comma
      const text = JSON.stringify({ path: 'src/a.ts', edits: [{ search: 'a', replace: 'b' }], query: v, options: v });
      return pick(r, [text.slice(0, Math.floor(r() * text.length)), `\`\`\`json\n${text}\n\`\`\``, text.replace(/}$/, ',}'), JSON.stringify(text)]);
    }
    default:
      return { arguments: chance(r, 0.5) ? JSON.stringify(v) : v };
  }
}

test('validateCall never throws, and a valid call has arguments of the right types', () => {
  const allowed: ToolName[] = [...toolsFor('build'), 'run_diag_script', 'check_system'];
  for (let seed = 1; seed <= 4000; seed++) {
    const r = random(seed);
    const name = chance(r, 0.8) ? pick(r, NAMES) : randomString(r);
    const args = randomArgs(r);
    const v = validateCall(name, args, allowed);
    if (!v.ok) {
      assert.equal(typeof v.error, 'string', `seed ${seed}`);
      continue;
    }
    const a = v.call.args as Record<string, unknown>;
    const isStr = (x: unknown): boolean => typeof x === 'string';
    const optStr = (x: unknown): boolean => x === undefined || typeof x === 'string';
    const optInt = (x: unknown): boolean => x === undefined || Number.isInteger(x);
    switch (v.call.name) {
      case 'read_file':
        assert.ok(isStr(a.path) && optInt(a.offset) && optInt(a.limit), `seed ${seed}`);
        break;
      case 'list_files':
        assert.ok(optStr(a.path) && optInt(a.depth), `seed ${seed}`);
        break;
      case 'search_code':
        assert.ok(isStr(a.query) && optStr(a.path), `seed ${seed}`);
        break;
      case 'replace_in_file':
        assert.ok(isStr(a.path) && Array.isArray(a.edits) && (a.edits as unknown[]).every((e) => isStr((e as { search: unknown }).search) && isStr((e as { replace: unknown }).replace)), `seed ${seed}`);
        break;
      case 'write_file':
        assert.ok(isStr(a.path) && isStr(a.content), `seed ${seed}`);
        break;
      case 'delete_file':
        assert.ok(isStr(a.path), `seed ${seed}`);
        break;
      case 'run_command':
        assert.ok(isStr(a.command), `seed ${seed}`);
        break;
      case 'run_diag_script':
        assert.ok(isStr(a.purpose) && isStr(a.script) && a.script !== '' && optStr(a.computer), `seed ${seed}`);
        break;
      case 'check_system':
        assert.ok(optStr(a.computer), `seed ${seed}`);
        break;
      case 'ask_user':
        assert.ok(isStr(a.question) && (a.options === undefined || (Array.isArray(a.options) && (a.options as unknown[]).every(isStr))), `seed ${seed}`);
        break;
    }
  }
});

test('tool blocks in a reply: any text parses without throwing', () => {
  const parts = ['I will read it.', '```tool\n', '```json\n', '```', '\n', '{"name": "read_file", "arguments": {"path": "a.ts"}}', '{"name": ', '{"tool": "list_files"}', '[1,2]', 'null', '"{\\"name\\": \\"x\\"}"', '{"name": 5}', '{"arguments": {}}'];
  for (let seed = 1; seed <= 3000; seed++) {
    const r = random(seed);
    const text = Array.from({ length: 1 + Math.floor(r() * 8) }, () => (chance(r, 0.85) ? pick(r, parts) : randomString(r))).join(chance(r, 0.5) ? '' : '\n');
    const parsed = parseTextToolCalls(text);
    assert.equal(typeof parsed.visible, 'string', `seed ${seed}`);
    for (const c of parsed.calls) assert.equal(typeof c.name, 'string', `seed ${seed}`);
  }
});
