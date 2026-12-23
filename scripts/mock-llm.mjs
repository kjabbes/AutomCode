#!/usr/bin/env node
// Mock LLM server for development and tests. Listens on loopback only and speaks three APIs:
// Ollama native (/api/*), OpenAI-compatible (/v1/chat/completions) and Anthropic Messages (/v1/messages).
//
//   node scripts/mock-llm.mjs [--port 11434]
//
// Words in the last user message pick a scenario:
//   slow   streams slowly (try the Stop button)    fail   drops the connection mid-reply
//   stall  sends one word, then nothing            think  starts with a <think> block
//   error  answers HTTP 500                        flaky  fails the first time, works on retry
// Anything else gets a sample reply for the mode (Ask, Plan or Build).
import http from 'node:http';

export const MOCK_MODELS = [
  { name: 'mock-coder:7b', model: 'mock-coder:7b', size: 4_700_000_000, details: { parameter_size: '7B', quantization_level: 'Q4_K_M' } },
  { name: 'mock-small:3b', model: 'mock-small:3b', size: 2_000_000_000, details: { parameter_size: '3B', quantization_level: 'Q4_K_M' } },
  {
    name: 'gpt-oss:120b-cloud',
    model: 'gpt-oss:120b-cloud',
    remote_model: 'gpt-oss:120b',
    remote_host: 'https://ollama.com:443',
    details: { parameter_size: '116.8B' },
  },
];

const FENCE = '```';

const SAMPLES = {
  ask: [
    "Here's what `readConfig` does, step by step.",
    '',
    'It loads the file once and keeps the result:',
    '',
    `${FENCE}ts`,
    'let cache: Config | undefined;',
    '',
    'export async function readConfig(path: string): Promise<Config> {',
    '  // cached after the first read',
    '  if (cache) return cache;',
    "  const raw = await fs.readFile(path, 'utf8');",
    '  cache = JSON.parse(raw) as Config;',
    '  return cache;',
    '}',
    FENCE,
    '',
    'Three things to know:',
    '',
    '1. The cache never expires, so edits to the file need a reload.',
    '2. `JSON.parse` throws on invalid JSON; the caller should catch it.',
    '3. The path is relative to the working directory, **not** to the source file.',
    '',
    '| Call | Result |',
    '|---|---|',
    '| First | Reads and parses the file |',
    '| Later | Returns the cached value |',
    '',
    'This is a mock reply from the AutomCode test server. Put *slow*, *fail*, *think* or *error* in a message to try other cases.',
  ].join('\n'),
  plan: [
    '**Goal:** let people sign in again after their session expires, without losing what they typed.',
    '',
    '**Steps**',
    '1. Detect the expired session in the API client and keep the pending request.',
    '2. Show a sign-in dialog instead of redirecting.',
    '3. Replay the pending request after sign-in succeeds.',
    '4. Add tests for expiry during a save.',
    '',
    '**Files likely affected**',
    '- `src/api/client.ts`',
    '- `src/auth/SignInDialog.tsx`',
    '- `test/api/client.test.ts`',
    '',
    '**Risks**',
    '- A replayed request could run twice if the first one actually reached the server.',
    '',
    '**Open questions**',
    '- Should unsaved form input survive a full page reload as well?',
  ].join('\n'),
  build: [
    '`src/utils/slug.ts`',
    '',
    `${FENCE}ts`,
    '/** Turns any title into a short, URL-safe slug. */',
    'export function slugify(text: string, maxLength = 40): string {',
    '  return text',
    '    .toLowerCase()',
    "    .normalize('NFKD')",
    "    .replace(/[\\u0300-\\u036f]/g, '')",
    "    .replace(/[^a-z0-9]+/g, '-')",
    "    .replace(/^-+|-+$/g, '')",
    '    .slice(0, maxLength);',
    '}',
    FENCE,
    '',
    '`test/slug.test.ts`',
    '',
    `${FENCE}ts`,
    "import { slugify } from '../src/utils/slug';",
    '',
    "test('drops accents and symbols', () => {",
    "  expect(slugify('Crème brûlée: 2 ways!')).toBe('creme-brulee-2-ways');",
    '});',
    FENCE,
  ].join('\n'),
};

const SLOW_TEXT = Array.from(
  { length: 6 },
  (_, i) =>
    `Paragraph ${i + 1}. This reply streams slowly on purpose, so you can try the Stop button and check that the partial text stays visible. ` +
    'Nothing here is real; it only exercises the streaming path from the server to the chat view.',
).join('\n\n');

function scenario(lastUser, system) {
  const text = lastUser.toLowerCase();
  const mode = /Mode: Plan/.test(system) ? 'plan' : /Mode: Build/.test(system) ? 'build' : 'ask';
  for (const word of ['error', 'flaky', 'fail', 'stall', 'slow', 'think']) {
    if (new RegExp(`\\b${word}\\b`).test(text)) return { kind: word, mode };
  }
  return { kind: 'normal', mode };
}

function tokens(text) {
  return text.match(/\s*\S+/g) ?? [];
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startMockServer({ port = 11434, host = '127.0.0.1', tokenDelayMs = 15, slowDelayMs = 140, quiet = false } = {}) {
  const log = quiet ? () => {} : (msg) => console.log(`mock-llm: ${msg}`);
  const stats = { chatRequests: 0, closedEarly: 0, lastNumCtx: undefined, lastModel: undefined, flaky: 0 };
  const localIds = new Set(MOCK_MODELS.filter((m) => !m.remote_host).map((m) => m.name));

  /** Streams the reply word by word through `write`; stops when the client goes away. */
  async function stream(res, { kind, mode }, write, finish) {
    let closed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        closed = true;
        stats.closedEarly++;
        log('client closed the stream early');
      }
    });
    const body = kind === 'slow' ? SLOW_TEXT : kind === 'think' ? `<think>Checking what the user needs first.</think>\n\n${SAMPLES[mode]}` : SAMPLES[mode];
    const delay = kind === 'slow' ? slowDelayMs : tokenDelayMs;
    const words = tokens(body);
    for (let i = 0; i < words.length; i++) {
      if (closed) return;
      write(words[i]);
      if (kind === 'fail' && i === 8) {
        res.destroy();
        return;
      }
      if (kind === 'stall' && i === 0) {
        await new Promise((r) => res.on('close', r));
        return;
      }
      await sleep(delay);
    }
    if (!closed) finish(words.length);
  }

  function rejectModel(res, model, style) {
    if (typeof model === 'string' && /(^|[-:])cloud$/i.test(model)) {
      sendJson(res, 400, { error: `mock: ${model} is a cloud model; a client must never send it` });
      return true;
    }
    if (!localIds.has(model)) {
      const msg = `model '${model}' not found`;
      sendJson(res, 404, style === 'ollama' ? { error: msg } : { error: { message: msg } });
      return true;
    }
    return false;
  }

  function failFirst(res, kind, style) {
    if (kind === 'error' || (kind === 'flaky' && stats.flaky++ === 0)) {
      const msg = 'mock: the model crashed';
      sendJson(res, 500, style === 'ollama' ? { error: msg } : { error: { message: msg } });
      return true;
    }
    return false;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    if (req.method === 'GET' && path === '/') return void res.end('Ollama is running (mock)');
    if (req.method === 'GET' && path === '/api/tags') return sendJson(res, 200, { models: MOCK_MODELS });
    if (req.method === 'GET' && path === '/api/ps') {
      const models = stats.lastModel
        ? [{ name: stats.lastModel, model: stats.lastModel, size: 4_700_000_000, size_vram: 4_700_000_000, context_length: stats.lastNumCtx ?? 4096 }]
        : [];
      return sendJson(res, 200, { models });
    }
    if (req.method === 'POST' && path === '/api/show') {
      return sendJson(res, 200, { capabilities: ['completion', 'tools'], model_info: { 'llama.context_length': 32768 } });
    }
    if (req.method === 'GET' && path === '/v1/models') {
      return sendJson(res, 200, { object: 'list', data: [...localIds].map((id) => ({ id, object: 'model' })) });
    }

    if (req.method === 'POST' && path === '/api/chat') {
      const body = await readBody(req);
      stats.chatRequests++;
      if (rejectModel(res, body.model, 'ollama')) return;
      const messages = body.messages ?? [];
      const system = messages.find((m) => m.role === 'system')?.content ?? '';
      const last = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const sc = scenario(last, system);
      if (failFirst(res, sc.kind, 'ollama')) return;
      stats.lastNumCtx = body.options?.num_ctx;
      stats.lastModel = body.model;
      log(`/api/chat ${body.model} ${sc.mode}/${sc.kind} num_ctx=${stats.lastNumCtx}`);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const line = (obj) => res.write(`${JSON.stringify(obj)}\n`);
      const created_at = new Date().toISOString();
      await stream(
        res,
        sc,
        (word) => line({ model: body.model, created_at, message: { role: 'assistant', content: word }, done: false }),
        (count) => {
          line({
            model: body.model,
            created_at,
            message: { role: 'assistant', content: '' },
            done: true,
            done_reason: 'stop',
            prompt_eval_count: 42,
            eval_count: count,
          });
          res.end();
        },
      );
      return;
    }

    if (req.method === 'POST' && path === '/v1/chat/completions') {
      const body = await readBody(req);
      stats.chatRequests++;
      if (rejectModel(res, body.model, 'openai')) return;
      const messages = body.messages ?? [];
      const system = messages.find((m) => m.role === 'system')?.content ?? '';
      const last = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const sc = scenario(last, system);
      if (failFirst(res, sc.kind, 'openai')) return;
      log(`/v1/chat/completions ${body.model} ${sc.mode}/${sc.kind}`);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta, finish_reason = null) =>
        res.write(`data: ${JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
      chunk({ role: 'assistant', content: '' });
      await stream(
        res,
        sc,
        (word) => chunk({ content: word }),
        () => {
          chunk({}, 'stop');
          res.write('data: [DONE]\n\n');
          res.end();
        },
      );
      return;
    }

    if (req.method === 'POST' && path === '/v1/messages') {
      const body = await readBody(req);
      stats.chatRequests++;
      if (rejectModel(res, body.model, 'anthropic')) return;
      const last = [...(body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ?? '';
      const sc = scenario(typeof last === 'string' ? last : '', body.system ?? '');
      if (failFirst(res, sc.kind, 'anthropic')) return;
      log(`/v1/messages ${body.model} ${sc.mode}/${sc.kind}`);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      event('message_start', { message: { id: 'mock', role: 'assistant', model: body.model, usage: { input_tokens: 42, output_tokens: 0 } } });
      event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      await stream(
        res,
        sc,
        (word) => event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: word } }),
        (count) => {
          event('content_block_stop', { index: 0 });
          event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: count } });
          event('message_stop', {});
          res.end();
        },
      );
      return;
    }

    sendJson(res, 404, { error: `mock: nothing at ${req.method} ${path}` });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const actualPort = server.address().port;
  return {
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    stats,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/mock-llm.mjs')) {
  const i = process.argv.indexOf('--port');
  const port = i > 0 ? Number(process.argv[i + 1]) : 11434;
  console.log('mock-llm starting');
  startMockServer({ port })
    .then((m) => console.log(`mock-llm listening on ${m.url} (Ollama, OpenAI and Anthropic APIs). Stop with Ctrl+C.`))
    .catch((e) => {
      if (e.code === 'EADDRINUSE') {
        console.log(`mock-llm already running? Port ${port} is in use (by another mock or a real Ollama).`);
        process.exit(0);
      }
      console.error(e);
      process.exit(1);
    });
}
