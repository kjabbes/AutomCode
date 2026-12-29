import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { parseServerUrl } from '../src/providers/servers';
import { blanksOf, fieldsFor, fillBlanks, parseTemplates, readTemplates, templateFor, templatesFile } from '../src/providers/templates';
import shipped from '../src/providers/templates.json';
import type { ApiStyle } from '../src/providers/types';
import { maskSecrets } from '../src/secrets/filter';
import type { NoticeItem } from '../src/shared/protocol';
import { chat, exists, mock, replies, tempDir } from './diag-chat';

// The file with the templates of the known APIs: what is in it, when AutomCode writes it, and what it does to a request.

const own = JSON.stringify(shipped);
const { date, apis } = parseTemplates(own);
const file = (day: string, templates: object): string => JSON.stringify({ date: day, apis: templates });

/** AutomCode's own folder, with this text as the user's file. */
async function homeWith(text?: string): Promise<string> {
  const home = await tempDir('templates');
  if (text !== undefined) await change(home, text);
  return home;
}
async function change(home: string, text: string): Promise<void> {
  await mkdir(path.dirname(templatesFile(home)), { recursive: true });
  await writeFile(templatesFile(home), text);
}
/** Where the requests to an address go. */
const endpoint = (url: string, style?: ApiStyle) => {
  const at = parseServerUrl(url);
  assert.ok(!('error' in at), url);
  return { baseUrl: at.baseUrl, apiPrefix: at.apiPrefix, style: style ?? at.style ?? 'openai', flavor: 'openai' as const };
};
const nameOf = (url: string, style?: ApiStyle): string | undefined => templateFor(apis, endpoint(url, style))?.name;

test('the file that comes with AutomCode: each API is found again by its own address, and only those on this PC are searched for', () => {
  for (const { name, url, at, search } of apis) {
    const filled = fillBlanks(url, () => 'my-own1');
    assert.equal(nameOf(filled), name);
    assert.ok(filled.startsWith(search || name === 'LiteLLM' ? 'http://127.0.0.1:' : 'https://'), url);
    if (!search && name !== 'LiteLLM') assert.ok(at.style, `${name}: the address names the API`);
  }
  assert.deepEqual(apis.filter((t) => t.search).map((t) => new URL(t.url).port), ['11434', '1234', '9931', '8080', '8000', '1337', '5001']);
  assert.equal(maskSecrets(JSON.stringify(shipped, null, 2)).count, 0);
});

test('a server gets its template by its address and API, whatever the rest of the address is', () => {
  assert.equal(nameOf('https://api.anthropic.com', 'anthropic'), 'Claude');
  assert.equal(nameOf('https://api.anthropic.com/v1/chat/completions'), undefined, 'that is another API');
  assert.equal(nameOf('https://api.deepseek.com/v1/chat/completions'), 'DeepSeek');
  assert.equal(nameOf('https://my-place.openai.azure.com/openai/v1'), 'Microsoft Foundry');
  assert.equal(nameOf('http://localhost:11434', 'ollama'), 'Ollama');
  for (const other of ['https://api.anthropic.com.example.org/v1/messages', 'https://a.b.openai.azure.com/openai/v1', 'https://llm.example.com/v1/chat/completions', 'http://127.0.0.1:11435']) assert.equal(nameOf(other), undefined, other);
  const two = parseTemplates(file(date, { A: { url: 'https://llm.example.com/a/v1/chat/completions' }, B: { url: 'https://llm.example.com/b/v1/chat/completions' } })).apis;
  assert.deepEqual(['a', 'b', 'c'].map((p) => templateFor(two, endpoint(`https://llm.example.com/${p}/v1/chat/completions`))?.name), ['A', 'B', 'A']);
});

test('the fields for a model: those of the API, then each name that fits, the last one counts most', () => {
  const [t] = parseTemplates(file(date, { A: { url: 'http://a', request: { temperature: null, top_p: 1 }, models: { 'big*': { top_p: 0.9, seed: 1 }, 'BIG-2.5': { seed: null }, 'b.g': { seed: 9 } } } })).apis;
  assert.deepEqual(fieldsFor(t, 'small'), { temperature: null, top_p: 1 });
  assert.deepEqual(fieldsFor(t, 'big-1'), { temperature: null, top_p: 0.9, seed: 1 });
  assert.deepEqual(fieldsFor(t, 'big-2.5'), { temperature: null, top_p: 0.9, seed: null });
  assert.deepEqual(fieldsFor(undefined, 'big'), {});
  assert.deepEqual(blanksOf('https://{a}.{b-c}.example.com/{a}/{}'), ['a', 'b-c']);
});

test('Claude reads what it has read before from its cache: its APIs get the field for that, and other models do not', () => {
  const cached = (model: string): string[] => apis.filter((t) => fieldsFor(t, model).cache_control).map((t) => t.name);
  assert.deepEqual(cached('claude-x'), ['Claude', 'Microsoft Foundry, Claude', 'AWS Bedrock, Claude']);
  for (const model of ['anthropic/claude-x', '~anthropic/claude-latest']) assert.ok(cached(model).includes('OpenRouter'), model);
  assert.ok(!cached('openai/gpt-x').includes('OpenRouter'));
});

test('what is wrong in the file is said in words that help to find it', () => {
  for (const [text, why] of [
    ['{ "date": "2026-12-28", "apis": { "A": { "url": "http://a" } "B": 1 } }', /JSON at position \d+/],
    ['[]', /^"apis" is missing$/],
    [file('28.12.2026', {}), /^"date" has to look like 2026-12-28$/],
    [file(date, { A: {} }), /^"A" has no "url"$/],
    [file(date, { A: { url: 'ftp://a' } }), /^"A": ftp: URLs aren't supported/],
    [file(date, { A: { url: 'http://a', request: 'none' } }), /^"request" of "A" has to be an object$/],
    [file(date, { A: { url: 'http://a', models: { m: 1 } } }), /^"m" of "A" has to be an object$/],
    [file(date, { A: { url: 'http://a', request: { messages: [] } } }), /^"request" of "A" can't change "messages"$/],
  ] as const) assert.throws(() => parseTemplates(text), (e: Error) => why.test(e.message), text);
  assert.equal(parseTemplates(`\uFEFF${file(date, {})}`).apis.length, 0, 'Notepad can put a mark at the start');
});

test('a missing file is written; the user\'s changes stay; a broken one is left alone', async () => {
  const home = await homeWith();
  const first = await readTemplates(home);
  assert.deepEqual([first.problem, first.apis.length], [undefined, apis.length]);
  assert.equal(await readFile(templatesFile(home), 'utf8'), first.text);

  const mine = file(date, { Mine: { url: 'http://127.0.0.1:1' } });
  await change(home, mine);
  assert.deepEqual((await readTemplates(home)).apis.map((t) => t.name), ['Mine']);

  await change(home, '{ "date": ');
  const broken = await readTemplates(home);
  assert.match(broken.problem ?? '', /JSON/);
  assert.equal(broken.apis.length, apis.length, "AutomCode's own count");
  assert.equal(await readFile(templatesFile(home), 'utf8'), '{ "date": ');
  assert.deepEqual(await readdir(path.dirname(templatesFile(home))), ['templates.json']);
});

test('a newer file of AutomCode takes the place of the older one, with the APIs that the user added; the old file is kept', async () => {
  const old = file('2020-01-31', { Claude: { url: 'https://old.example.com/v1/messages' }, Mine: { url: 'http://127.0.0.1:1', request: { seed: 1 } } });
  const home = await homeWith(old);
  const now = await readTemplates(home);
  assert.match(now.log ?? '', /^AutomCode has newer API templates/);
  assert.deepEqual([now.apis.length, now.apis.at(-1)?.name, now.apis.at(-1)?.request], [apis.length + 1, 'Mine', { seed: 1 }]);
  assert.equal(now.apis.find((t) => t.name === 'Claude')?.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(await readFile(path.join(path.dirname(templatesFile(home)), 'templates.2020-01-31.json'), 'utf8'), old);
  const again = await readTemplates(home);
  assert.deepEqual([again.text, again.log, again.date], [now.text, undefined, date]);
});

test('a folder that nothing can be written to: AutomCode goes on with its own templates', async () => {
  const home = await tempDir('templates');
  await writeFile(path.join(home, 'api'), 'a file where the folder should be');
  const found = await readTemplates(home);
  assert.equal(found.apis.length, apis.length);
  assert.ok(found.unwritten ?? found.problem);
});

// ---------- in the chat ----------

const body = () => mock.stats.bodies.at(-1) ?? {};
const notices = (items: readonly { kind: string }[]): string[] => items.flatMap((i) => (i.kind === 'notice' ? [(i as NoticeItem).text] : []));

test('a server that was set up before gets its template, and a saved change counts from the next message', async () => {
  const at = `${mock.url}/v1/chat/completions`;
  const home = await homeWith(file(date, { Here: { url: at, request: { temperature: null, seed: 7 }, models: { 'mock-coder*': { tools: null } } } }));
  const root = await tempDir('templates');
  await writeFile(path.join(root, 'package.json'), '{}');
  const { session } = await chat({ home, root, settings: { servers: [{ url: at, model: 'mock-coder:7b', apiStyle: 'openai' }] } });
  await session.send('hello', 'ask');
  assert.deepEqual([body().temperature, body().seed, body().tools], [undefined, 7, undefined]);
  assert.match(session.toolsNote('ask') ?? '', /calls the tools in text form, as the template of its API says/);

  await change(home, file(date, { Here: { url: at, request: { seed: 8 } } }));
  await session.send('hello', 'ask');
  assert.deepEqual([body().temperature, body().seed, Array.isArray(body().tools)], [0.2, 8, true]);
  assert.equal(session.toolsNote('ask'), undefined);
});

test('a file that can\'t be read: the chat says so once and goes on; a repaired one counts, and refusals are asked about again', async () => {
  const refuse = (b: Record<string, unknown>): string | undefined => (b.temperature === undefined ? undefined : '`temperature` is deprecated for this model.');
  const gw = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0, apis: ['openai'], models: ['m'], refuses: refuse });
  try {
    const at = `${gw.url}/v1/chat/completions`;
    const home = await homeWith('{ "date": "2026-');
    const { session } = await chat({ home, settings: { servers: [{ url: at }] } });
    const had = (): boolean[] => gw.stats.bodies.splice(0).map((b) => b.temperature !== undefined);
    for (const expected of [[true, false], [false]]) {
      await session.send('hello', 'ask');
      assert.deepEqual(had(), expected);
    }
    const said = notices(session.items).filter((t) => t.startsWith("The file with the API templates can't be used"));
    assert.equal(said.length, 1);
    assert.match(said[0], /JSON.*so AutomCode takes its own\. "AutomCode: Edit API Templates" opens it\.$/s);

    await change(home, file(date, { Other: { url: 'https://llm.example.com/v1' } }));
    await session.send('hello', 'ask');
    assert.deepEqual(had(), [true, false], 'a changed file starts over');
    await change(home, file(date, { Here: { url: at, request: { temperature: null } } }));
    await session.send('hello', 'ask');
    assert.deepEqual(had(), [false]);
    assert.equal(replies(session).filter((r) => r.status !== 'done').length, 0);
  } finally {
    await gw.close();
  }
});

test('a refused message: with a repaired template, Retry goes through', async () => {
  const why = (b: Record<string, unknown>): string | undefined => (b.region === 'eu' ? undefined : 'This account needs a region.');
  const gw = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0, apis: ['openai'], models: ['m'], refuses: why });
  try {
    const at = `${gw.url}/v1/chat/completions`;
    const home = await homeWith(file(date, { Here: { url: at } }));
    const { session } = await chat({ home, settings: { servers: [{ url: at }] }, problems: [] });
    await session.send('hello', 'ask');
    assert.deepEqual(replies(session).map((r) => [r.status, r.error, r.refused]), [['error', 'The server answered 400: This account needs a region.', true]]);
    await change(home, file(date, { Here: { url: at, request: { region: 'eu' } } }));
    await session.retry('ask');
    assert.deepEqual(replies(session).map((r) => [r.status, r.refused]), [['done', undefined]]);
  } finally {
    await gw.close();
  }
});

test('with no server configured, the search looks at the addresses on this PC in the file', async () => {
  const home = await homeWith(file(date, { Here: { url: mock.url }, Same: { url: `${mock.url}/v1/models` }, Not: { url: 'http://127.0.0.1:1', search: false }, Outside: { url: 'https://llm.example.com/v1' } }));
  const { session } = await chat({ home, settings: { servers: [], serverUrl: '' } });
  assert.deepEqual(session.serverList.map((s) => s.baseUrl), [mock.url]);
  await rm(templatesFile(home));
  assert.equal((await session.readApis()).apis.length, apis.length);
  assert.ok(await exists(templatesFile(home)));
});
