import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { chat, replies, rows, tempDir } from './diag-chat';

// A server that refuses a request says why, more or less. AutomCode asks again without what it refused, and remembers that
// for the model until the servers are looked for again. The refusals here are the ones of real servers.

type Mock = Awaited<ReturnType<typeof startMockServer>>;
type Body = Record<string, any>;

const CLAUDE = '`temperature` is deprecated for this model.';
const GPT_TEMPERATURE = "Unsupported value: 'temperature' does not support 0.2 with this model. Only the default (1) value is supported.";
const GPT_TOOLS = "Function tools with reasoning_effort are not supported for this model in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.";
const GEMINI = 'Function call is missing a thought_signature in functionCall parts. This is required for tools to work correctly.';
const DEEPSEEK = 'The reasoning_content in the thinking mode must be passed back to the API.';

/** A chat in a project with a package.json, on a server that refuses what `refuses` says. */
async function on(options: Parameters<typeof startMockServer>[0], run: (c: Awaited<ReturnType<typeof chat>>, gw: Mock) => Promise<void>, problems?: string[]): Promise<void> {
  const gw = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0, models: ['m'], ...options });
  try {
    const root = path.join(await tempDir('refusals'), 'project');
    await mkdir(root);
    await writeFile(path.join(root, 'package.json'), '{ "name": "demo" }\n');
    const style = options?.apis?.[0] === 'anthropic' ? '/v1/messages' : '/v1/chat/completions';
    await run(await chat({ root, settings: { servers: [{ url: gw.url + style }] }, problems }), gw);
  } finally {
    await gw.close();
  }
}

const last = (c: { session: Parameters<typeof replies>[0] }) => replies(c.session).at(-1);
/** Which of these fields each request had. */
const had = (gw: Mock, ...fields: string[]): string[] => gw.stats.bodies.map((b: Body) => fields.filter((f) => b[f] !== undefined).join(' '));

test('a field that a model refuses is left out from then on, and the tools stay native', async () => {
  for (const [api, why] of [['anthropic', CLAUDE], ['openai', GPT_TEMPERATURE]] as const) {
    await on({ apis: [api], refuses: (b) => (b.temperature === undefined ? undefined : why) }, async (c, gw) => {
      await c.session.send('read package.json', 'build');
      await c.session.send('hello', 'ask');
      assert.deepEqual([last(c)?.status, last(c)?.error], ['done', undefined]);
      assert.deepEqual(rows(c.session).map((r) => [r.tool, r.state]), [['read_file', 'done']]);
      assert.deepEqual(had(gw, 'temperature', 'tools'), ['temperature tools', 'tools', 'tools', 'tools'], api);
      assert.equal(replies(c.session).filter((r) => r.status === 'error').length, 0, 'the refusal is not in the chat');
    });
  }
});

test('Find server starts over with what was refused', async () => {
  await on({ apis: ['openai'], refuses: (b) => (b.temperature === undefined ? undefined : CLAUDE) }, async (c, gw) => {
    await c.session.send('hello', 'ask');
    await c.session.findServer();
    await c.session.send('hello', 'ask');
    assert.deepEqual(had(gw, 'temperature'), ['temperature', '', 'temperature', '']);
  });
});

test('a refusal in unknown words: the request goes once more with only what it needs, and the tools work as text', async () => {
  // these want something with the tools, or with the calls in the conversation, that AutomCode doesn't send
  const refusals: [string, (b: Body) => string | undefined][] = [
    ['OpenAI', (b) => (b.temperature !== undefined ? GPT_TEMPERATURE : b.tools ? GPT_TOOLS : undefined)],
    ['Gemini', (b) => (b.messages.some((m: Body) => m.tool_calls) ? GEMINI : undefined)],
    ['DeepSeek', (b) => (b.messages.some((m: Body) => m.tool_calls) ? DEEPSEEK : undefined)],
  ];
  for (const [name, refuses] of refusals) {
    await on({ apis: ['openai'], refuses }, async (c, gw) => {
      await c.session.send('read package.json\nread package.json', 'build');
      assert.deepEqual([last(c)?.status, last(c)?.error], ['done', undefined], name);
      assert.deepEqual(rows(c.session).map((r) => [r.tool, r.state]), [['read_file', 'done'], ['read_file', 'done']], name);
      const answered = gw.stats.bodies.length;
      await c.session.send('hello', 'ask');
      assert.equal(gw.stats.bodies.length, answered + 1, `${name}: it is remembered`);
      assert.deepEqual(Object.keys(gw.stats.bodies.at(-1) ?? {}).sort(), ['messages', 'model', 'stream'], name);
      assert.match(c.session.toolsNote('ask') ?? '', /calls the tools in text form/, name);
    });
  }
});

test('when that is refused too, the chat shows what the server says, and nothing is remembered', async () => {
  const problems: string[] = [];
  await on({ apis: ['openai'], refuses: () => 'Your credit balance is too low.' }, async (c, gw) => {
    for (const requests of [2, 4]) {
      await c.session.send('hello', 'ask');
      assert.deepEqual([last(c)?.status, last(c)?.error, last(c)?.refused], ['error', 'The server answered 400: Your credit balance is too low.', true]);
      assert.equal(gw.stats.bodies.length, requests, 'once as always, once with the least');
      assert.equal(replies(c.session).length, requests / 2, 'one reply for each message');
      assert.equal(c.session.toolsNote('ask'), undefined);
    }
    assert.deepEqual(had(gw, 'temperature', 'tools'), ['temperature tools', '', 'temperature tools', '']);
  }, problems);
  assert.equal(problems.length, 2);
});

test('what the model declines goes out once, and the chat says why; what it wrote until then is not sent again', async () => {
  for (const [api, why] of [['anthropic', 'mock: this could do harm.'], ['openai', "The server's content filter stopped the reply."]] as const) {
    await on({ apis: [api] }, async (c, gw) => {
      await c.session.send('decline this', 'build');
      const said = `The model declined this request. ${why} Put it another way in a new chat, or choose another model.`;
      assert.deepEqual([last(c)?.status, last(c)?.text, last(c)?.error, last(c)?.refused], ['error', 'Mock begins', said, undefined]);
      assert.equal(gw.stats.bodies.length, 1, api);
      await c.session.send('hello', 'ask');
      assert.doesNotMatch(JSON.stringify(gw.stats.bodies.at(-1)?.messages), /Mock begins/);
    });
  }
});

test('a request beside the chat learns the same: without thinking first, without the counts', async () => {
  const unknown = (b: Body): string | undefined => {
    const field = ['stream_options', 'reasoning_effort'].find((f) => b[f] !== undefined);
    return field && `Unrecognized request argument supplied: ${field}`;
  };
  await on({ apis: ['openai'], refuses: unknown }, async (c, gw) => {
    const fields = ['stream_options', 'reasoning_effort', 'temperature'];
    // the first note has no older one to compare with, so no model is asked
    for (const note of ['Use yarn, not npm', 'The server listens on port 8080']) await c.session.send(`/remember ${note}`, 'ask');
    assert.deepEqual(had(gw, ...fields), ['stream_options reasoning_effort temperature', 'reasoning_effort temperature', 'temperature']);
  });
});

test('the longest reply: what the list of models says, else what has room beside the prompt', async () => {
  const asked = (gw: Mock): number[] => gw.stats.bodies.map((b: Body) => b.max_tokens);
  await on({ apis: ['anthropic'], listed: { max_input_tokens: 1_000_000, max_tokens: 64_000 } }, async (c, gw) => {
    await c.session.send('hello', 'ask');
    assert.deepEqual([asked(gw), c.session.context?.size], [[16_000], 128_000]);
  });
  await on({ apis: ['anthropic'], listed: { max_tokens: 4000 } }, async (c, gw) => {
    await c.session.send('hello', 'ask');
    assert.deepEqual(asked(gw), [4000]);
  });
  await on({ apis: ['anthropic'], contextLength: 8192 }, async (c, gw) => {
    await c.session.send('hello', 'ask');
    await c.session.send(`hello ${'x'.repeat(16_000)}`, 'ask');
    const used = c.session.context?.used ?? 0;
    const [short, long] = asked(gw);
    assert.ok(short > long && long >= 1024 && used + long <= 8192, `${short}, ${long}, ${used}`);
  });
});

test('a server that allows only shorter replies gets the least limit, and no other field changes', async () => {
  for (const why of [
    (n: number) => `max_tokens: ${n} > 4096, which is the maximum allowed number of output tokens for this model`,
    (n: number) => `input length and \`max_tokens\` exceed context limit: 188240 + ${n} > 200000, decrease input length or \`max_tokens\` and try again`,
    (n: number) => `'max_tokens' or 'max_completion_tokens' is too large: ${n}. This model's maximum context length is 32768 tokens and your request has 28000 input tokens.`,
  ]) {
    await on({ apis: ['anthropic'], contextLength: 32_768, refuses: (b) => (b.max_tokens > 4096 ? why(b.max_tokens) : undefined) }, async (c, gw) => {
      for (let i = 0; i < 2; i++) await c.session.send('hello', 'ask');
      assert.equal(last(c)?.status, 'done');
      assert.deepEqual(gw.stats.bodies.map((b: Body) => b.max_tokens > 4096 ? 'more' : b.max_tokens), ['more', 4096, 4096]);
      assert.deepEqual(had(gw, 'temperature', 'tools'), ['temperature tools', 'temperature tools', 'temperature tools']);
      assert.equal(c.session.context?.size, 32_768, 'the context keeps its size');
    });
  }
});
