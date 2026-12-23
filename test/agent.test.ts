import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callSignature, ConvMessage, ModelReply, runTurn, ToolRun, TurnHost } from '../src/agent/loop';
import { announcesWork, looksLikePlan, APPLY_NUDGE, NUDGE, systemPrompt } from '../src/agent/prompts';
import { CHANGING_TOOLS, TOOL_SPECS, toolsFor } from '../src/agent/tools';
import { parseTextToolCalls, TEXT_TOOL_MARKER, toTextConversation } from '../src/agent/toolText';
import { normalizeToolName, parseLenient, validateCall } from '../src/agent/validate';
import type { ToolCall } from '../src/providers/types';
import { stripToolBlocks, visibleText } from '../src/shared/think';
import type { Mode } from '../src/ui/protocol';

// ---------- tools per mode ----------

test('Ask and Plan only get tools that change nothing', () => {
  for (const mode of ['ask', 'plan'] as const) {
    assert.deepEqual(toolsFor(mode).filter((t) => CHANGING_TOOLS.has(t)), [], mode);
  }
  assert.deepEqual([...toolsFor('build')].sort(), Object.keys(TOOL_SPECS).sort());
  assert.equal(Object.keys(TOOL_SPECS).length, 10);
});

test('Diag reads, and runs commands only through the read-only list; it never gets a write tool', () => {
  assert.deepEqual([...toolsFor('diag')].sort(), ['ask_user', 'list_files', 'read_file', 'read_link', 'read_skill', 'run_command', 'search_code']);
});

test('read_link is offered in every mode, and it changes nothing', () => {
  for (const mode of ['ask', 'plan', 'diag', 'build'] as const) assert.ok(toolsFor(mode).includes('read_link'), mode);
  assert.equal(CHANGING_TOOLS.has('read_link'), false);
});

test('the Diag prompt states the read-only rule, the questions first and the script rule', () => {
  const native = systemPrompt({ mode: 'diag', format: 'native', tools: toolsFor('diag') });
  assert.match(native, /Mode: Diag\./);
  assert.match(native, /Diag is read-only/);
  assert.match(native, /ask the user first/);
  assert.match(native, /AutomCode can't connect to remote systems/);
  const none = systemPrompt({ mode: 'diag', format: 'none', tools: [], toolsOff: 'Tools are off.' });
  assert.match(none, /Mode: Diag\./);
  assert.match(none, /AutomCode can't connect to remote systems/);
  assert.doesNotMatch(systemPrompt({ mode: 'ask', format: 'native', tools: toolsFor('ask') }), /Diag/);
});

// ---------- validation ----------

test('tool names from other agents map to ours', () => {
  const cases: Record<string, string> = {
    readFile: 'read_file',
    'functions.read_file': 'read_file',
    'Read-File': 'read_file',
    str_replace: 'replace_in_file',
    create_file: 'write_file',
    bash: 'run_command',
    execute_command: 'run_command',
    ask_followup_question: 'ask_user',
    list_dir: 'list_files',
    grep: 'search_code',
  };
  for (const [raw, want] of Object.entries(cases)) assert.equal(normalizeToolName(raw), want, raw);
});

test('lenient JSON parsing repairs what small models get wrong', () => {
  assert.deepEqual(parseLenient('```json\n{"path": "a.ts"}\n```'), { path: 'a.ts' });
  assert.deepEqual(parseLenient('{"path": "a.ts",}'), { path: 'a.ts' });
  assert.deepEqual(parseLenient('"{\\"path\\": \\"a.ts\\"}"'), { path: 'a.ts' }, 'double-encoded');
  assert.throws(() => parseLenient('{path: a.ts'));
});

test('arguments are repaired: aliases, wrappers and strings', () => {
  const read = validateCall('read_file', { arguments: { file_path: 'src/a.ts', start_line: '5' } }, toolsFor('ask'));
  assert.deepEqual(read, { ok: true, call: { name: 'read_file', args: { path: 'src/a.ts', offset: 5, limit: undefined } } });
  const edit = validateCall('str_replace', '{"path": "a.ts", "old_str": "x", "new_str": "y"}', toolsFor('build'));
  assert.deepEqual(edit, { ok: true, call: { name: 'replace_in_file', args: { path: 'a.ts', edits: [{ search: 'x', replace: 'y' }] } } });
  const ask = validateCall('ask_user', { question: 'Which?', options: '- one\n- two' }, toolsFor('ask'));
  assert.deepEqual(ask.ok && ask.call.args, { question: 'Which?', options: ['one', 'two'], recommended: undefined });
});

test('invalid calls get an error the model can act on', () => {
  const missing = validateCall('read_file', {}, toolsFor('ask'));
  assert.equal(!missing.ok && missing.error, 'read_file needs "path".');
  const unknown = validateCall('launch_rocket', {}, toolsFor('ask'));
  assert.match(!unknown.ok ? unknown.error : '', /There is no tool called "launch_rocket"\. Available: read_file/);
  const notHere = validateCall('write_file', { path: 'a', content: 'b' }, toolsFor('plan'));
  assert.match(!notHere.ok ? notHere.error : '', /write_file isn't available in this mode/);
  const broken = validateCall('read_file', '{"path": ', toolsFor('ask'));
  assert.match(!broken.ok ? broken.error : '', /aren't valid JSON/);
  const noEdits = validateCall('replace_in_file', { path: 'a.ts' }, toolsFor('build'));
  assert.match(!noEdits.ok ? noEdits.error : '', /edits must be a non-empty list/);
});

// ---------- the text tool format ----------

test('a ```tool block becomes a call and disappears from the visible text', () => {
  const reply = `I'll read it first.\n\n${TEXT_TOOL_MARKER}\n{"name": "read_file", "arguments": {"path": "a.ts"}}\n\`\`\``;
  assert.deepEqual(parseTextToolCalls(reply), { visible: "I'll read it first.", calls: [{ name: 'read_file', args: { path: 'a.ts' } }] });
  const json = 'Here:\n```json\n{"name": "list_files", "arguments": {}}\n```';
  assert.deepEqual(parseTextToolCalls(json).calls, [{ name: 'list_files', args: {} }]);
  const plainJson = '```json\n{"name": "Ada", "age": 36}\n```';
  assert.deepEqual(parseTextToolCalls(plainJson).calls, [], 'ordinary JSON is not a call');
  const broken = parseTextToolCalls(`${TEXT_TOOL_MARKER}\n{"name": "read_file", "arguments": \n\`\`\``);
  assert.equal(broken.calls[0]?.name, 'read_file', 'the name is recovered, so the model hears what was wrong');
  assert.equal(typeof broken.calls[0]?.args, 'string');
});

test('the text format reads the shapes small models write, and runs only the first call', () => {
  const readme = `${TEXT_TOOL_MARKER}\n{"name": "write_file", "arguments": {"path": "README.md", "content": "# App\\n\\n\`\`\`sh\\nnpm test\\n\`\`\`\\n"}}\n\`\`\``;
  assert.deepEqual(parseTextToolCalls(readme).calls, [{ name: 'write_file', args: { path: 'README.md', content: '# App\n\n\`\`\`sh\nnpm test\n\`\`\`\n' } }], 'a fence inside the content');
  const oneLine = 'Reading.\n\`\`\`tool {"name": "read_file", "arguments": {"path": "a.ts"}}\`\`\`';
  assert.deepEqual(parseTextToolCalls(oneLine), { visible: 'Reading.', calls: [{ name: 'read_file', args: { path: 'a.ts' } }] });
  const tagged = 'Let me look.\n<tool_call>\n{"name": "list_files", "arguments": {"path": "src"}}\n</tool_call>';
  assert.deepEqual(parseTextToolCalls(tagged), { visible: 'Let me look.', calls: [{ name: 'list_files', args: { path: 'src' } }] });
  const bare = '{"function": {"name": "read_file", "arguments": "{\\"path\\": \\"b.ts\\"}"}}';
  assert.deepEqual(parseTextToolCalls(bare).calls, [{ name: 'read_file', args: { path: 'b.ts' } }], 'a bare object, arguments as a string');
  const invented = `${TEXT_TOOL_MARKER}\n{"name": "read_file", "arguments": {"path": "a.ts"}}\n\`\`\`\n[Result of read_file]\nmade up\n${TEXT_TOOL_MARKER}\n{"name": "delete_file", "arguments": {"path": "a.ts"}}\n\`\`\``;
  assert.deepEqual(parseTextToolCalls(invented).calls, [{ name: 'read_file', args: { path: 'a.ts' } }], 'an invented result and a second block never run');
  const rawNewline = `${TEXT_TOOL_MARKER}\n{"name": "write_file", "arguments": {"path": "a.txt", "content": "one\ntwo"}}\n\`\`\``;
  assert.deepEqual(parseTextToolCalls(rawNewline).calls, [{ name: 'write_file', args: { path: 'a.txt', content: 'one\ntwo' } }], 'a raw line break inside a string');
  assert.deepEqual(parseTextToolCalls('{"name": "Ada", "arguments": {"x": 1}}').calls, [], 'a bare object needs a known tool');
});

test('tool messages become text for models without tool messages', () => {
  const conv = toTextConversation([
    { role: 'user', content: 'read a.ts' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', args: { path: 'a.ts' } }] },
    { role: 'tool', callId: 'c1', name: 'read_file', content: 'a.ts (lines 1-1 of 1)\nx' },
  ]);
  assert.deepEqual(
    conv.map((m) => m.role),
    ['user', 'assistant', 'user'],
  );
  assert.match(conv[1].content, /```tool\n\{"name":"read_file","arguments":\{"path":"a\.ts"\}\}\n```/);
  assert.equal(conv[2].content, '[Result of read_file]\na.ts (lines 1-1 of 1)\nx');
});

test('streaming text hides a tool block as soon as it starts', () => {
  assert.equal(stripToolBlocks('Reading now.\n```tool\n{"name": "rea'), 'Reading now.');
  assert.equal(stripToolBlocks('Reading now.\n<tool_call>\n{"name": "rea'), 'Reading now.');
  assert.deepEqual(visibleText('<think>hmm</think>Hello'), { text: 'Hello', thinking: false });
  assert.deepEqual(visibleText('<think>still thinking'), { text: '', thinking: true });
});

// ---------- prompts ----------

test('the system prompt states the mode and the tool format', () => {
  const native = systemPrompt({ mode: 'build', format: 'native', tools: toolsFor('build') });
  assert.match(native, /Mode: Build\. Make the change with the tools/);
  assert.match(native, /never placeholders/);
  assert.doesNotMatch(native, /```tool/);
  const text = systemPrompt({ mode: 'ask', format: 'text', tools: toolsFor('ask') });
  assert.match(text, /- read_file\(path, offset\?, limit\?\)/);
  assert.doesNotMatch(text, /write_file\(/);
  const none = systemPrompt({ mode: 'plan', format: 'none', tools: [], toolsOff: 'Tools are off.' });
  assert.match(none, /Tools are off\.\n\nMode: Plan\. Don't write the implementation yet/);
  assert.ok(native.length < 2500, `the prompt stays short (${native.length})`);
});

test('announcements and plans are recognized', () => {
  assert.equal(announcesWork("I'll update the config now."), true);
  assert.equal(announcesWork('Let me check the tests:'), true);
  assert.equal(announcesWork('I updated the config.'), false);
  assert.equal(announcesWork("I'll show it:\n```ts\nx\n```"), false);
  assert.equal(looksLikePlan('**Steps**\n- a'), true);
  assert.equal(looksLikePlan('1. Do this\n2. Then that'), true);
  assert.equal(looksLikePlan('Just an answer.'), false);
});

// ---------- the loop ----------

interface Script {
  replies: ModelReply[];
  run?(call: ToolCall): Partial<ToolRun>;
  pause?: 'continue' | 'stop';
  mode?: Mode;
  maxIterations?: number;
}

async function loop(s: Script) {
  const remembered: ConvMessage[] = [];
  const pauses: string[] = [];
  const ran: string[] = [];
  let modelCalls = 0;
  let planCards = 0;
  const host: TurnHost = {
    mode: s.mode ?? 'build',
    signal: new AbortController().signal,
    maxIterations: s.maxIterations ?? 25,
    toolsOn: () => true,
    callModel: async () => s.replies[Math.min(modelCalls++, s.replies.length - 1)],
    runTool: async (call) => {
      ran.push(call.name);
      return { content: 'ok', summary: call.name, failed: false, endTurn: false, ...s.run?.(call) };
    },
    remember: (m) => remembered.push(m),
    pause: async (text) => {
      pauses.push(text);
      return s.pause ?? 'stop';
    },
    planCard: () => planCards++,
  };
  await runTurn(host);
  return { remembered, pauses, ran, modelCalls, planCards };
}

const reply = (text: string, ...calls: [string, unknown][]): ModelReply => ({
  status: 'done',
  text,
  calls: calls.map(([name, args], i) => ({ id: `c${i}`, name, args })),
});

test('the loop runs tools until the model answers', async () => {
  const r = await loop({ replies: [reply('', ['read_file', { path: 'a' }]), reply('', ['list_files', {}]), reply('Done.')] });
  assert.deepEqual(r.ran, ['read_file', 'list_files']);
  assert.equal(r.modelCalls, 3);
  assert.deepEqual(r.pauses, []);
});

test('the same call three times in a row pauses', async () => {
  const r = await loop({ replies: [reply('', ['read_file', { path: 'a' }])] });
  assert.equal(r.ran.length, 3);
  assert.match(r.pauses[0], /same tool call three times/);
});

test('argument order does not hide a repetition', () => {
  assert.equal(callSignature({ name: 'x', args: { a: 1, b: [2, { c: 3, d: 4 }] } }), callSignature({ name: 'x', args: { b: [2, { d: 4, c: 3 }], a: 1 } }));
});

test('three failures in a row pause with the last problem', async () => {
  let n = 0;
  const r = await loop({
    replies: [reply('', ['read_file', { path: 'a' }])],
    run: () => ({ failed: true, content: `Error: problem ${++n}` }),
  });
  assert.equal(r.ran.length, 3);
  assert.match(r.pauses[0], /The last 3 tool calls failed\. Last problem: problem 3/);
});

test('the iteration limit pauses, and Continue raises it', async () => {
  const many = Array.from({ length: 10 }, (_, i) => reply('', ['read_file', { path: `f${i}` }]));
  const stopped = await loop({ replies: [...many, reply('Done.')], maxIterations: 4 });
  assert.equal(stopped.modelCalls, 4);
  assert.match(stopped.pauses[0], /called 4 times/);
  const goOn = await loop({ replies: [...many, reply('Done.')], maxIterations: 4, pause: 'continue' });
  assert.equal(goOn.modelCalls, 11);
  assert.equal(goOn.pauses.length, 2);
});

test('a rejected step ends the turn; later calls are answered "Not run"', async () => {
  const r = await loop({
    replies: [reply('', ['replace_in_file', { path: 'a' }], ['run_command', { command: 'npm test' }]), reply('never')],
    run: (call) => (call.name === 'replace_in_file' ? { endTurn: true, content: 'The user rejected the change.' } : {}),
  });
  assert.deepEqual(r.ran, ['replace_in_file']);
  assert.equal(r.modelCalls, 1);
  const results = r.remembered.filter((m) => m.role === 'tool').map((m) => m.content);
  assert.deepEqual(results, ['The user rejected the change.', 'Not run: the user turned down an earlier step.']);
});

test('one nudge when Build only announces work', async () => {
  const r = await loop({ replies: [reply("I'll fix it now."), reply("I'll fix it now.")] });
  assert.equal(r.modelCalls, 2, 'nudged once, not twice');
  assert.deepEqual(
    r.remembered.filter((m) => m.role === 'user').map((m) => m.content),
    [NUDGE],
  );
});

test('one nudge when a Build reply shows code but changed nothing', async () => {
  const code = 'Here is the fix:\n```ts\nexport const x = 1;\n```';
  const r = await loop({ replies: [reply(code), reply(code)] });
  assert.equal(r.modelCalls, 2, 'nudged once, not twice');
  assert.deepEqual(
    r.remembered.filter((m) => m.role === 'user').map((m) => m.content),
    [APPLY_NUDGE],
  );
  const ask = await loop({ mode: 'ask', replies: [reply(code)] });
  assert.equal(ask.modelCalls, 1, 'Ask may show code');
});

test('a plan reply in Plan mode gets the plan card', async () => {
  const r = await loop({ mode: 'plan', replies: [reply('**Steps**\n1. a\n2. b')] });
  assert.equal(r.planCards, 1);
  const ask = await loop({ mode: 'ask', replies: [reply('1. a\n2. b')] });
  assert.equal(ask.planCards, 0);
});
