import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callSignature, ConvMessage, ModelReply, runTurn, ToolRun, TurnHost } from '../src/agent/loop';
import { announcesWork, ANSWER_NUDGE, defaultModeText, learnRequest, looksLikePlan, APPLY_NUDGE, nextRule, NUDGE, savesNothing, showsCode, systemPrompt } from '../src/agent/prompts';
import { specsFor, TOOL_SPECS, toolsFor } from '../src/agent/tools';
import { parseTextToolCalls, progressOf, textToolPrompt, TEXT_TOOL_MARKER, toTextConversation } from '../src/agent/toolText';
import { normalizeToolName, parseLenient, validateCall } from '../src/agent/validate';
import type { ToolCall } from '../src/providers/types';
import type { Mode } from '../src/shared/protocol';
import { slashRows } from '../src/shared/slash';
import { hideNext, splitNext, stripToolBlocks, toolBlockIn, visibleText } from '../src/shared/think';

// ---------- tools per mode ----------

const CHANGING = ['replace_in_file', 'write_file', 'delete_file', 'run_command', 'run_diag_script', 'save_page'];

test('Ask and Plan only get tools that change nothing', () => {
  for (const mode of ['ask', 'plan'] as const) {
    assert.deepEqual(toolsFor(mode).filter((t) => CHANGING.includes(t)), [], mode);
  }
  assert.deepEqual([...toolsFor('build'), 'run_diag_script', 'check_system', 'save_page'].sort(), Object.keys(TOOL_SPECS).sort(), 'Build gets every tool except the two of Diag, and the one of /learn');
  assert.equal(Object.keys(TOOL_SPECS).length, 13);
});

test('no mode has save_page: only /learn adds it', () => {
  for (const mode of ['ask', 'plan', 'build', 'diag'] as const) {
    assert.equal(toolsFor(mode).includes('save_page'), false, mode);
    const v = validateCall('save_page', { title: 'a', summary: 'b', content: 'c' }, toolsFor(mode));
    assert.match(v.ok ? '' : v.error, /^save_page isn't available in this mode\./);
  }
});

test('save_page needs a title, a summary and a text, and takes the rest as models write it', () => {
  const learn = [...toolsFor('ask'), 'save_page' as const];
  const page = { title: 'NAS', summary: 'What it does.', content: 'Text.' };
  const ok = (args: unknown): unknown => {
    const v = validateCall('save_page', args, learn);
    return v.ok ? v.call.args : v.error;
  };
  assert.deepEqual(ok(JSON.stringify({ ...page, sources: 'a.ts\n- b.ts', topic: 'Servers', brain: 'homelab' })), { ...page, sources: ['a.ts', 'b.ts'], topic: 'Servers', brain: 'homelab' });
  assert.deepEqual(ok({ title: 'NAS', summary: 'What it does.', text: 'Text.' }), { ...page, topic: undefined, sources: undefined, brain: undefined });
  for (const key of ['title', 'summary', 'content']) assert.equal(ok({ ...page, [key]: ' ' }), `save_page needs "${key}".`);
});

test('Diag reads, and runs read-only commands and scripts; it never gets a write tool, and only Diag gets the scripts and other computers', () => {
  assert.deepEqual([...toolsFor('diag')].sort(), ['ask_user', 'check_system', 'list_files', 'read_file', 'read_link', 'read_skill', 'run_command', 'run_diag_script', 'search_code']);
  for (const mode of ['ask', 'plan', 'build'] as const) assert.ok(!toolsFor(mode).includes('run_diag_script') && !toolsFor(mode).includes('check_system'), mode);
});

test('where paths start with a folder\'s name, the tools say so, and a command can choose among several folders', () => {
  const build = toolsFor('build');
  const before = JSON.stringify(TOOL_SPECS);
  assert.deepEqual(specsFor(build), build.map((n) => TOOL_SPECS[n]));
  for (const folders of [['web'], ['web', 'blog']]) {
    for (const { name, description, parameters } of specsFor(build, folders)) {
      const { path, folder } = (parameters as { properties: Record<string, { description?: string; enum?: string[] }> }).properties;
      if (path && name !== 'read_skill') assert.match(path.description ?? '', /, starting with the folder's name/, name);
      assert.doesNotMatch(JSON.stringify([description, parameters]), /the project root/, name);
      assert.deepEqual(folder?.enum, name === 'run_command' && folders.length > 1 ? folders : undefined, name);
    }
  }
  assert.equal(JSON.stringify(TOOL_SPECS), before);
  assert.match(textToolPrompt(build, ['web', 'blog']), /run_command\(purpose, command, folder\?\)[\s\S]*"path": "web\/src\/app\.ts"/);
});

test('read_link is offered in every mode', () => {
  for (const mode of ['ask', 'plan', 'diag', 'build'] as const) assert.ok(toolsFor(mode).includes('read_link'), mode);
});

test('the Diag prompt says that the model reaches this PC, looks before it asks, checks another computer first, and answers readably', () => {
  const native = systemPrompt({ mode: 'diag', format: 'native', tools: toolsFor('diag') });
  assert.match(native, /Mode: Diag\./);
  assert.match(native, /examine this PC yourself: run_diag_script/);
  assert.match(native, /Look before you ask/);
  assert.match(native, /Never say that you have no access to this system/);
  assert.match(native, /Diag is read-only/);
  assert.match(native, /For another computer, call check_system with its name first/);
  assert.match(native, /First the result in one or two sentences\. Then, if there are several items, a table/);
  const { commands = '' } = defaultModeText('diag');
  assert.ok(native.length + commands.length < 5450, `with the commands, which go in front of the question, the prompt stays short (${native.length} + ${commands.length})`);
  assert.ok(!native.includes(commands.split('\n')[0]));
  // the text format also takes the script as it is, which weak models get right more often
  assert.match(systemPrompt({ mode: 'diag', format: 'text', tools: toolsFor('diag') }), /you can write only the script, in one ```\w+ block/);
  assert.doesNotMatch(systemPrompt({ mode: 'ask', format: 'text', tools: toolsFor('ask') }), /run_diag_script/);
  // without tools, the user runs the scripts
  const none = systemPrompt({ mode: 'diag', format: 'none', tools: [], toolsOff: 'Tools are off.' });
  assert.match(none, /Mode: Diag\./);
  assert.match(none, /ask the user to run it and paste the output back/);
  assert.doesNotMatch(none, /run_diag_script/);
  // Ask has none of this, but it names Diag for what only a command can answer
  const ask = systemPrompt({ mode: 'ask', format: 'native', tools: toolsFor('ask') });
  assert.doesNotMatch(ask, /examine this PC|check_system|Mode: Diag/);
  assert.match(ask, /say that the mode Diag can run it\./);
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
  assert.equal(normalizeToolName('constructor'), 'constructor', 'a name every object has is no alias');
});

test('lenient JSON parsing repairs what small models get wrong', () => {
  assert.deepEqual(parseLenient('```json\n{"path": "a.ts"}\n```'), { path: 'a.ts' });
  assert.deepEqual(parseLenient('{"path": "a.ts",}'), { path: 'a.ts' });
  assert.deepEqual(parseLenient('"{\\"path\\": \\"a.ts\\"}"'), { path: 'a.ts' }, 'double-encoded');
  assert.deepEqual(parseLenient('{"path": "a.ts",}\n```\nThis reads "a.ts".'), { path: 'a.ts' }, 'text behind the fence');
  assert.throws(() => parseLenient('{path: a.ts'));
});

test('a repair leaves the text inside strings alone', () => {
  // the raw line breaks force a repair, and the content itself has commas before closing brackets
  const content = 'const a = [1, 2,\n];\nf({ a, });';
  assert.deepEqual(parseLenient(`{"path": "a.ts", "content": "${content}",}`), { path: 'a.ts', content });
  assert.deepEqual(parseLenient('{"search": "x, }", "replace": "y,  ]",\n}'), { search: 'x, }', replace: 'y,  ]' });
  assert.deepEqual(parseLenient('{"a": "say \\"hi, }\\"", "b": [1, 2, ], }'), { a: 'say "hi, }"', b: [1, 2] });
});

test('arguments are repaired: aliases, wrappers and strings', () => {
  const read = validateCall('read_file', { arguments: { file_path: 'src/a.ts', start_line: '5' } }, toolsFor('ask'));
  assert.deepEqual(read, { ok: true, call: { name: 'read_file', args: { path: 'src/a.ts', offset: 5, limit: undefined } } });
  const edit = validateCall('str_replace', '{"path": "a.ts", "old_str": "x", "new_str": "y"}', toolsFor('build'));
  assert.deepEqual(edit, { ok: true, call: { name: 'replace_in_file', args: { path: 'a.ts', edits: [{ search: 'x', replace: 'y' }] } } });
  const ask = validateCall('ask_user', { question: 'Which?', options: '- one\n- two' }, toolsFor('ask'));
  assert.deepEqual(ask.ok && ask.call.args, { question: 'Which?', options: ['one', 'two'], recommended: undefined });
  for (const [options, list] of [['["one", "two"]', ['one', 'two']], ['["one" | two]', ['["one"', 'two]']]] as const) {
    const v = validateCall('ask_user', { question: 'Which?', options }, toolsFor('ask'));
    assert.deepEqual(v.ok && v.call.args, { question: 'Which?', options: list, recommended: undefined }, 'a list as a string');
  }
});

test('of two names for an argument, the one with a value counts: an empty one would delete the text', () => {
  const replaced = (block: object): unknown => {
    const v = validateCall('replace_in_file', { path: 'a.ts', edits: [{ search: 'x', ...block }] }, toolsFor('build'));
    return v.ok && v.call.name === 'replace_in_file' && v.call.args.edits;
  };
  for (const block of [{ new_text: '', replace: 'y' }, { replace: '', new_text: 'y' }, { replace: null, new_text: 'y' }, { replace: 'y', new_text: 'z' }]) assert.deepEqual(replaced(block), [{ search: 'x', replace: 'y' }], JSON.stringify(block));
  assert.deepEqual(replaced({ replace: '' }), [{ search: 'x', replace: '' }], 'to delete is fine');
});

test('a command can name its folder, under any of the usual names', () => {
  const argsOf = (args: object): unknown => {
    const v = validateCall('run_command', { command: 'npm test', ...args }, toolsFor('build'));
    return v.ok && v.call.args;
  };
  for (const key of ['folder', 'cwd', 'workdir', 'working_directory', 'path']) assert.deepEqual(argsOf({ [key]: 'web' }), { command: 'npm test', folder: 'web' }, key);
  for (const args of [{}, { cwd: '' }, { folder: ' ' }]) assert.deepEqual(argsOf(args), { command: 'npm test' });
});

test('a command says what it is for, under any of the usual names, and runs without that too', () => {
  for (const key of ['purpose', 'description', 'reason']) {
    const v = validateCall('run_command', { command: 'npm test', [key]: ' Runs the\n tests ' }, toolsFor('build'));
    assert.deepEqual(v.ok && v.call.args, { purpose: 'Runs the tests', command: 'npm test' }, key);
  }
  const without = validateCall('run_command', { command: 'npm test' }, toolsFor('build'));
  assert.deepEqual(without.ok && without.call.args, { command: 'npm test' });
});

test('a purpose as long as a page is cut, so that the command and the buttons of its card stay in view', () => {
  const page = 'Runs the tests. '.repeat(100);
  const purposeIn = (name: string, args: object): string => {
    const v = validateCall(name, args, toolsFor('diag'));
    return v.ok && 'purpose' in v.call.args ? String(v.call.args.purpose) : assert.fail();
  };
  const purposes = [purposeIn('run_command', { purpose: page, command: 'npm test' }), purposeIn('run_diag_script', { purpose: page, script: 'Get-Date' }), purposeIn('run_diag_script', { script: `# ${page}\nGet-Date` })];
  for (const p of purposes) {
    assert.ok(p.length > 180 && p.length <= 200, String(p.length));
    assert.match(p, /^Runs the tests\. Runs .*[^ ]…$/);
  }
  assert.equal(purposeIn('run_command', { purpose: 'x'.repeat(200), command: 'npm test' }), 'x'.repeat(200));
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
  const broken = parseTextToolCalls(`${TEXT_TOOL_MARKER}\n{"name": "read_file", "arguments": \n\`\`\`\nI read it.`);
  assert.deepEqual(broken.calls, [{ name: 'read_file', args: '{"name": "read_file", "arguments": \n' }], 'the name is recovered, so the model hears what was wrong');
});

test('the text format reads the shapes small models write, and runs only the first call', () => {
  const readme = `${TEXT_TOOL_MARKER}\n{"name": "write_file", "arguments": {"path": "README.md", "content": "# App\\n\\n\`\`\`sh\\nnpm test\\n\`\`\`\\n"}}\n\`\`\``;
  assert.deepEqual(parseTextToolCalls(readme).calls, [{ name: 'write_file', args: { path: 'README.md', content: '# App\n\n\`\`\`sh\nnpm test\n\`\`\`\n' } }], 'a fence inside the content');
  const twice = `Reading.\n${TEXT_TOOL_MARKER}\n\`\`\`json\n{"name": "read_file", "arguments": {"path": "a.ts"}}\n\`\`\`\nThis reads "a.ts".\n\`\`\``;
  assert.deepEqual(parseTextToolCalls(twice), { visible: 'Reading.', calls: [{ name: 'read_file', args: { path: 'a.ts' } }] }, 'a block in a block, with text behind it');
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

test('a call with <function=…> that the server passed on as text runs, and a broken one goes back to the model', () => {
  // as a server sent it: the word "parameter" is missing once, and so is the first tag
  const page = '<function=save_page>\n<parameter=content>\nPort <b>8085</b>\n\n- one\n\n</parameter>\n<parameter=sources>\n["a.json", "b.md"]\n</parameter>\n<=title>\nRouter\n</parameter>\n<parameter=summary>What it does</parameter>\n</function>\n</tool_call>';
  assert.deepEqual(parseTextToolCalls(page), { visible: '', calls: [{ name: 'save_page', args: { content: 'Port <b>8085</b>\n\n- one\n', sources: '["a.json", "b.md"]', title: 'Router', summary: 'What it does' } }] });
  const read = 'Let me look.\r\n\r\n<tool_call>\r\n<function=read_file>\r\n<parameter=path>\r\nsrc/a.ts\r\n<parameter=offset>\r\n5\r\n</parameter>\r\n</function>';
  assert.deepEqual(parseTextToolCalls(read), { visible: 'Let me look.', calls: [{ name: 'read_file', args: { path: 'src/a.ts', offset: '5' } }] }, 'an end tag is missing');
  assert.deepEqual(parseTextToolCalls('<function=list_files>\n</function>').calls, [{ name: 'list_files', args: {} }]);
  // the arguments as JSON, as Llama models write them, and a second call behind the first one, which doesn't run
  for (const [first, second] of [['{"path": "a.ts"}', '{"path": "b.ts"}'], ['\n<parameter=path>\na.ts\n</parameter>\n', '\n<parameter=path>\nb.ts\n</parameter>\n'], ['\n<parameter=path>\na.ts\n', '\n<parameter=path>\nb.ts\n']]) {
    const one = `<function=read_file>${first}</function>`;
    for (const text of [one, `${one}\nI have read it.`, `${one}\n<function=read_file>${second}</function>`, `<tool_call>\n${one}\n</tool_call>\n<tool_call>\n<function=read_file>${second}</function>\n</tool_call>`]) {
      assert.deepEqual(parseTextToolCalls(text), { visible: '', calls: [{ name: 'read_file', args: { path: 'a.ts' } }] }, text);
    }
  }
  // a file about such calls stays whole, or the model hears that it is broken
  const about = (text: string): unknown => parseTextToolCalls(`<function=write_file>\n<parameter=path>\nab.md\n</parameter>\n<parameter=content>\n${text}\n</parameter>\n</function>`).calls[0].args;
  const lines = 'A call:\n<function=read_file>{"path": "a.ts"}</function>\n<function=list_files></function>\nThat is all.';
  assert.deepEqual(about(lines), { path: 'ab.md', content: lines });
  assert.equal(typeof about('A call:\n<function=read_file>\n<parameter=path>\na.ts\n</parameter>\n</function>\n<function=list_files>\n</function>\nThat is all.'), 'string');
  // half of a file is no file, and neither is one with a part that belongs nowhere
  const file = '<function=write_file>\n<parameter=path>\na.xml\n</parameter>\n<parameter=content>\n<a>\n';
  for (const text of [file, `${file}</parameter>\n</a>\n</parameter>\n</function>`]) {
    const { visible, calls } = parseTextToolCalls(text);
    assert.deepEqual([visible, calls[0].name, calls[0].args], ['', 'write_file', text]);
    assert.equal(validateCall('write_file', calls[0].args, toolsFor('build')).ok, false);
  }
  for (const text of ['Models write this:\n```xml\n<function=read_file>\n<parameter=path>a.ts</parameter>\n</function>\n```', 'The tag <function=read_file> begins a call.', 'Like this:\n```xml\n=read_file>\n<parameter=path>a.ts</parameter>\n</function>', '=read_file> is what was left of it.']) {
    assert.deepEqual(parseTextToolCalls(text), { visible: text, calls: [] }, text);
  }
});

test('a call without its beginning, as servers pass it on at times, runs, or the model hears that nothing ran', () => {
  const path = '<parameter=path>\nsrc/a.ts\n</parameter>\n';
  for (const start of ['=read_file>', '<=read_file>', 'function=read_file>']) {
    assert.deepEqual(parseTextToolCalls(`Let me look.\n${start}\n${path}</function>\n</tool_call>`), { visible: 'Let me look.', calls: [{ name: 'read_file', args: { path: 'src/a.ts' } }] }, start);
    assert.equal(stripToolBlocks(`Let me look.\n${start}\n<parameter=pa`), 'Let me look.');
  }
  assert.deepEqual(parseTextToolCalls('=list_files>\n</function>').calls, [{ name: 'list_files', args: {} }]);
  // too little is left to know the tool, or there is no such tool
  const lost: [text: string, name: string][] = [[`${path}</function>\n</tool_call>`, 'invalid'], ['{"path": "a"}</function>', 'invalid'], [`<function=launch_rocket>\n${path}</function>`, 'launch_rocket'], ['<tool_call>\n{"name": "launch_rocket", "arguments": {"path": "a"}}\n</tool_call>', 'launch_rocket']];
  for (const [text, name] of lost) {
    const { visible, calls } = parseTextToolCalls(`Let me look.\n\n${text}\n`);
    assert.deepEqual([visible, calls.map((c) => c.name)], ['Let me look.', [name]], text);
    assert.match(String((validateCall(calls[0].name, calls[0].args, toolsFor('ask')) as { error?: string }).error), /^There is no tool called ".+"\. Available: read_file/);
  }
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
  assert.equal(stripToolBlocks('Reading now.\n\n<function=read_file>\n<param'), 'Reading now.');
  const example = 'Like this:\n```xml\n<function=read_file>\n```\nIt has a tag.';
  assert.equal(stripToolBlocks(example), example);
  assert.deepEqual(visibleText('<think>hmm</think>Hello'), { text: 'Hello', thinking: false });
  assert.deepEqual(visibleText('<think>still thinking'), { text: '', thinking: true });
  assert.equal(toolBlockIn('<think>A ```tool block.</think>Reading now.\n```tool\n{"name": "rea'), '\n```tool\n{"name": "rea');
  assert.deepEqual([toolBlockIn('Reading now. '), toolBlockIn('<think>A ```tool block')], ['', '']);
});

test('while the model writes a call, its reply says once a second what it is and how long', () => {
  let time = 0;
  const progress = progressOf(() => time);
  const at = (seconds: number, args: string, tool?: string): string | undefined => {
    time = seconds * 1000;
    return progress(() => args, tool);
  };
  const file = (lines: number): string => `{"path": "src\\\\app.ts", "content": "${'a line\\n'.repeat(lines)}`;
  assert.deepEqual([at(5, file(1), 'write_file'), at(5.9, file(90), 'write_file')], [undefined, undefined], 'a short call is not worth a word');
  assert.deepEqual([at(6, file(120), 'write_file'), at(6.5, file(170), 'write_file')], ['Writing src\\app.ts… 120 lines', undefined]);
  const said = [
    at(7, '{"command": "npm test\\n', 'run_command'),
    at(8, '{"script": "Get-Date\\nGet-Host\\n', 'run_diag_script'),
    at(9, '{"title": "NAS', 'save_page'),
    at(10, '{"pa', 'write_file'),
    at(11, '\n```tool\n{"name": "write_file", "arguments": {"path": "a.md", "content": "One\\nTwo'),
    at(12, ''),
    at(13, `{"path": "ghp_${'a1B2'.repeat(9)}.md", "content": "`, 'write_file'),
  ];
  assert.deepEqual(said, ['Writing a command…', 'Writing a script… 2 lines', 'Writing the page…', 'Writing…', 'Writing a.md… 3 lines', undefined, 'Writing ghp_«masked».md…']);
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
  assert.match(none, /Mode: Plan\. Don't write the implementation yet[\s\S]*\n\nTools are off\.$/);
  assert.ok(native.length < 2500, `the prompt stays short (${native.length})`);
});

test('every mode knows the four modes and the commands that only the user can send, under the names of the menu', () => {
  for (const mode of ['ask', 'plan', 'build', 'diag'] as Mode[]) {
    const prompt = systemPrompt({ mode, format: 'native', tools: toolsFor(mode) });
    assert.match(prompt, /: Ask answers, Plan plans, Build changes files and runs commands, Diag runs checks that change nothing\./);
    assert.deepEqual([...prompt.matchAll(/(\/\w+) \(/g)].map((m) => m[1]), ['/brains', '/learn', '/remember']);
  }
  const menu = slashRows('/', []).map((row) => row.label);
  assert.deepEqual(['/ask', '/plan', '/build', '/diag', '/brains', '/learn', '/remember'].filter((name) => !menu.includes(name)), []);
});

test('only Build hears where the rules for the pages of a brain are, and only when there is a brain', () => {
  const prompt = (mode: Mode, brains?: string): string => systemPrompt({ mode, format: 'native', tools: toolsFor(mode), brains });
  const rules = 'Before you add or change a page of a brain, read its brains/<name>/BRAIN.md: it has the rules for the pages.';
  for (const mode of ['ask', 'plan', 'build', 'diag'] as const) {
    assert.ok(prompt(mode, 'The brains: a, b').endsWith(mode === 'build' ? `\n\nThe brains: a, b\n${rules}` : '\n\nThe brains: a, b'), mode);
    assert.doesNotMatch(prompt(mode), /BRAIN\.md|brains\//, mode);
  }
});

test('what /learn asks for names the brains, and says to choose only where there are several', () => {
  const homelab = { name: 'homelab', description: 'All about my servers', pages: ['NAS: its disks', 'UPS'], rules: '' };
  const one = learnRequest([homelab], false);
  assert.match(one, /^\[With \/learn, [^]*\n- Save what this chat found out and [^]*\nThe brain is homelab: All about my servers \(it has pages such as "NAS: its disks" and "UPS"\)\]$/);
  const two = learnRequest([homelab, { name: 'garden', description: '', pages: [], rules: '- In German\n- With a date' }], true);
  assert.match(two, /\n- Save what the user names behind \/learn\.\n[^]* give its name as brain:\n- homelab: All about my servers \(it has [^\n]+\)\n- garden\. The user's rules for its pages:\n {2}- In German\n {2}- With a date\]$/);
  assert.ok(two.length < 2300, `the request stays short (${two.length})`);
});

test('a model says that nothing is worth a page with the words that it was given', () => {
  for (const said of ['Nothing to save: it was small talk.', '**Nothing to save:** it was small talk.', '\n> nothing to save, because it was small talk']) assert.equal(savesNothing(said), true, said);
  for (const said of ['I saved the page. Nothing else is needed.', 'There was nothing to save before, so I saved all of it.', 'Nothing to saves', '']) assert.equal(savesNothing(said), false, said);
});

test('announcements and plans are recognized', () => {
  assert.equal(announcesWork("I'll update the config now."), true);
  assert.equal(announcesWork('Let me check the tests:'), true);
  assert.equal(announcesWork('I updated the config.'), false);
  assert.equal(announcesWork("I'll show it:\n```ts\nx\n```"), false);
  // a dot in a file name or a version doesn't end the sentence
  assert.equal(announcesWork("I'll update src/app.ts now."), true);
  assert.equal(announcesWork('The cause is clear. Let me fix package.json and bump it to 1.2.3.'), true);
  // offers and closing phrases are answers, not announcements
  assert.equal(announcesWork("Done. Let me know if you'd like tests too."), false);
  assert.equal(announcesWork('Let me know what you think.'), false);
  assert.equal(announcesWork("If you want, I'll add tests."), false);
  assert.equal(announcesWork("Tell me which one you prefer and I'll build it."), false);
  // the model waits for the user, or leaves something alone: "go ahead" would answer in the user's place
  assert.equal(announcesWork("This deletes the old table. I'll wait for your OK."), false);
  assert.equal(announcesWork('I will change nothing until you confirm.'), false);
  assert.equal(announcesWork('The tests already pass, so I will not change them.'), false);
  assert.equal(looksLikePlan('**Steps**\n- a'), true);
  assert.equal(looksLikePlan('1. Do this\n2. Then that'), true);
  assert.equal(looksLikePlan('Just an answer.'), false);
});

// ---------- the next step ----------

test('the rule for the next step ends the prompt, asks for the form that the chat takes off, and names /build only where Build can change something', () => {
  const prompt = (mode: Mode, suggestNext?: { changes: boolean }): string => systemPrompt({ mode, format: 'native', tools: toolsFor(mode), focus: 'Focus: src/', memory: 'Use tabs.', suggestNext });
  for (const [mode, changes] of [['ask', true], ['diag', true], ['build', true], ['ask', false], ['diag', false]] as const) {
    const rule = nextRule(mode, changes);
    assert.equal(prompt(mode, { changes }), `${prompt(mode)}\n\n${rule}`, mode);
    assert.deepEqual([rule.includes('start it with /build'), rule.includes('never a change')], [changes && mode !== 'build', !changes], mode);
    const [intro, form] = rule.split('\n');
    assert.deepEqual(splitNext(`${intro}\n${form}`), { text: intro, next: '<the message the user would send to get it done>' }, mode);
    assert.match(rule, /below any ending that the project notes ask for/, 'both want the last line');
    assert.equal(rule.includes('with /diag when it only'), changes && mode !== 'build', 'without it, further checks in Diag were sent to Build');
    assert.match(rule, /replaces an offer in your text: never end with/, 'after an offer in the text, the line is missing');
    assert.doesNotMatch(rule, /when you ask the user something/, 'an offer asks something too, and would keep the line out');
    assert.ok(rule.length < 900, `the rule stays short (${rule.length})`);
  }
});

test('the next step is the last line of a reply, in whatever dress the model gives it', () => {
  for (const line of ['Next: Run npm test', 'next: Run npm test  \n', '**Next:** Run npm test', '**Next**: Run npm test', '**Next: Run npm test**', '_Next:_ `Run npm test`', '- Next step: Run `npm test`', '> Next: "Run npm test"', 'Next: “Run npm test”']) {
    assert.deepEqual(splitNext(`The test fails.\n\n${line}`), { text: 'The test fails.', next: 'Run npm test' }, line);
  }
  assert.deepEqual(splitNext('Next: Run npm test'), { text: '', next: 'Run npm test' });
  assert.deepEqual(splitNext('Fixed.\n\nSure: 80 %\nNext: Run npm test'), { text: 'Fixed.\n\nSure: 80 %', next: 'Run npm test' }, 'the project has an ending of its own');
  for (const next of ['/build Fix the loop in src/sum.ts', '/diag Check why the disk is full', '/learn add that the update was version 7.4', 'Say "hello" in src/greet.ts', 'README.md auf Deutsch übersetzen', 'テストを実行して']) {
    assert.deepEqual(splitNext(`Done.\nNext: ${next}`), { text: 'Done.', next });
  }
});

test('a line that says there is no next step goes, and nothing is offered', () => {
  for (const rest of ['', ' none', ' None.', ' (none)', ' -', ' n/a', ' nothing', ' Nothing else is needed.', ' No further steps.', ' **none**']) {
    assert.deepEqual(splitNext(`Done.\n\nNext:${rest}`), { text: 'Done.' }, rest);
  }
  assert.equal(splitNext('Done.\nNext: Note the port in README.md').next, 'Note the port in README.md');
});

test('what the user could not send as it stands stays in the reply', () => {
  const lines = [
    "Next: I'll fix the loop", 'Next: I’ll fix the loop', 'Next: Let me run the tests', 'Next: You can now run npm test', 'Next: Shall I fix it?', // the model speaks
    'Next: /undo', 'Next: /build', 'Next: /learn', 'Next: /remember Use tabs', 'Next: /git-review src', 'Next: /etc/hosts lesen', // only a mode or /learn, and with a task
    'Next: Run npm test\u202e now', 'Next: Run\u200b npm test', // characters that nobody sees
    `Next: ${'x'.repeat(161)}`,
    'Next steps: Run npm test', 'Nextcloud: Run npm test', 'What comes next: Run npm test', 'Next: Run npm test\n\nThat is all.', // no such line, or not the last one
  ];
  for (const line of lines) assert.deepEqual(splitNext(`Done.\n\n${line}`), { text: `Done.\n\n${line}` }, line);
  assert.deepEqual(splitNext(''), { text: '' });
});

test('while a reply streams, its last line is hidden from the word "Next" on, and any other line shows', () => {
  for (const dress of ['', '**', '- ', '> ']) {
    const line = `${dress}Next: /build Fix the loop in src/sum.ts`;
    for (let i = dress.length + 4; i <= line.length; i++) assert.equal(hideNext(`Done.\n\n${line.slice(0, i)}`), 'Done.\n', line.slice(0, i));
  }
  for (const text of ['Done.', 'Next, the loop ends too early.', 'Nextcloud', 'The next', 'Next: a\nand b', 'What comes next: a']) assert.equal(hideNext(text), text);
});

// ---------- the loop ----------

interface Script {
  replies: ModelReply[];
  run?(call: ToolCall): Partial<ToolRun>;
  pause?: 'continue' | 'stop';
  mode?: Mode;
  maxIterations?: number;
  /** what is left to do, each time the model would end the turn */
  left?: string[];
}

async function loop(s: Script) {
  const remembered: ConvMessage[] = [];
  const pauses: string[] = [];
  const ran: string[] = [];
  /** the calls that got a hint instead of the same result a third time */
  const again: string[] = [];
  let modelCalls = 0;
  let planCards = 0;
  /** which of the replies are quiet ones */
  const quiet: boolean[] = [];
  const host: TurnHost = {
    mode: s.mode ?? 'build',
    signal: new AbortController().signal,
    maxIterations: s.maxIterations ?? 25,
    toolsOn: () => true,
    callModel: async (isQuiet) => {
      quiet.push(isQuiet);
      return s.replies[Math.min(modelCalls++, s.replies.length - 1)];
    },
    runTool: async (call, twice) => {
      ran.push(call.name);
      if (twice) again.push(`${ran.length}: ${call.name}`);
      return { content: 'ok', summary: call.name, failed: false, endTurn: false, ...s.run?.(call) };
    },
    remember: (m) => remembered.push(m),
    leftToDo: async () => s.left?.shift(),
    pause: async (text) => {
      pauses.push(text);
      return s.pause ?? 'stop';
    },
    planCard: () => planCards++,
  };
  await runTurn(host);
  return { remembered, pauses, ran, again, modelCalls, planCards, quiet };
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

test('a reply without a word gets one reminder, with and without tools', async () => {
  const r = await loop({ mode: 'ask', replies: [reply('', ['read_file', { path: 'a' }]), reply(' \n'), reply('Done.')] });
  assert.deepEqual([r.modelCalls, r.remembered.at(-1)?.content], [3, ANSWER_NUDGE]);
  assert.equal((await loop({ mode: 'ask', replies: [reply('')] })).modelCalls, 2, 'only one');
});

test('the same call three times in a row pauses', async () => {
  const r = await loop({ replies: [reply('', ['read_file', { path: 'a' }])] });
  assert.equal(r.ran.length, 3);
  assert.match(r.pauses[0], /same tool call three times/);
});

test('two parts read in turns: the third time, each gets a hint; after another step, reading counts anew', async () => {
  const [a, b] = [reply('', ['read_file', { path: 'out.txt' }]), reply('', ['readFile', { path: 'out.txt', offset: 199 }])];
  const step = reply('', ['run_diag_script', { purpose: 'x', script: 'Get-Date' }]);
  const r = await loop({ mode: 'diag', replies: [a, b, a, b, a, b, step, a, b, reply('Done.')] });
  assert.deepEqual(r.again, ['5: read_file', '6: readFile']);
  assert.deepEqual(r.pauses, []);
});

test('after the second check in a row that found nothing, the model hears that it may answer', async () => {
  const check = (n: number): ModelReply => reply('', ['run_diag_script', { purpose: 'x', script: `Get-Thing ${n}` }]);
  const found = [true, false, false, false, true, false];
  let n = 0;
  const r = await loop({ mode: 'diag', replies: [...found.map((_, i) => check(i)), reply('Done.')], run: () => ({ content: 'Exit code 0', empty: !found[n++] }) });
  const said = r.remembered.filter((m) => m.role === 'tool').map((m) => /\n\[(\d) checks in a row found nothing\. If the outputs above answer the question, answer now/.exec(m.content)?.[1]);
  assert.deepEqual(said, [undefined, undefined, '2', '3', undefined, undefined]);
});

test('from the third check on, Diag reminds the model that it may answer', async () => {
  const check = (n: number): ModelReply => reply('', ['run_diag_script', { purpose: 'x', script: `Get-Thing ${n}` }]);
  const hints = async (mode: 'diag' | 'build', runs: { failed?: boolean }[]): Promise<(string | undefined)[]> => {
    let n = 0;
    const read = reply('', ['read_file', { path: 'a' }]);
    const r = await loop({ mode, replies: [read, ...runs.map((_, i) => check(i)), reply('Done.')], run: () => ({ content: 'Exit code 0', ...(n++ ? runs[n - 2] : {}) }) });
    return r.remembered.filter((m) => m.role === 'tool').map((m) => /\n\[(\d) checks so far\. If the outputs above answer the question, answer now, and say what stays open\.\]$/.exec(m.content)?.[1]);
  };
  assert.deepEqual(await hints('diag', [{}, {}, {}, {}]), [undefined, undefined, undefined, '3', '4'], 'reading a file is no check');
  assert.deepEqual(await hints('diag', [{}, { failed: true }, {}, {}]), [undefined, undefined, undefined, undefined, '3'], 'nor is one that failed');
  assert.deepEqual(await hints('build', [{}, {}, {}, {}]), [undefined, undefined, undefined, undefined, undefined]);
});

test('argument order, spacing and an alias do not hide a repetition', () => {
  assert.equal(callSignature({ name: 'x', args: { a: 1, b: [2, { c: 3, d: 4 }] } }), callSignature({ name: 'x', args: { b: [2, { d: 4, c: 3 }], a: 1 } }));
  // OpenAI-compatible servers send the arguments as text
  assert.equal(callSignature({ name: 'read_file', args: '{"path": "a.ts", "limit": 5}' }), callSignature({ name: 'readFile', args: '{"limit":5,"path":"a.ts",}' }));
  assert.notEqual(callSignature({ name: 'read_file', args: '{"path": "a.ts"}' }), callSignature({ name: 'read_file', args: '{"path": "b.ts"}' }));
  assert.equal(callSignature({ name: 'read_file', args: ' {"path": ' }), callSignature({ name: 'read_file', args: '{"path":' }), 'broken JSON counts as text');
});

test('three failures in a row pause with the last problem', async () => {
  let n = 0;
  const r = await loop({
    replies: [reply('', ['read_file', { path: 'a' }])],
    run: () => ({ failed: true, content: `Error: problem ${++n}` }),
  });
  assert.equal(r.ran.length, 3);
  assert.match(r.pauses[0], /The model's last 3 tries failed\. Last problem: problem 3/);
});

test('failed calls of one reply count as one try, so the model can correct itself', async () => {
  const wrong = reply('', ['read_file', { path: 'a' }], ['read_file', { path: 'b' }], ['read_file', { path: 'c' }]);
  const r = await loop({
    replies: [wrong, reply('', ['read_file', { path: 'src/a' }]), reply('Done.')],
    run: (call) => ((call.args as { path: string }).path.startsWith('src/') ? {} : { failed: true, content: 'Error: not found' }),
  });
  assert.deepEqual(r.pauses, []);
  assert.equal(r.modelCalls, 3);
  let n = 0;
  const never = await loop({
    replies: [1, 2, 3, 4].map((i) => reply('', ['read_file', { path: `a${i}` }], ['read_file', { path: `b${i}` }])),
    run: () => ({ failed: true, content: `Error: problem ${++n}` }),
  });
  assert.equal(never.modelCalls, 3, 'the third failed try pauses');
  assert.match(never.pauses[0], /problem 6/);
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
  assert.deepEqual(results, ['The user rejected the change.', 'Not run: an earlier step ended the turn.']);
});

test('one nudge when Build only announces work', async () => {
  const r = await loop({ replies: [reply("I'll fix it now."), reply("I'll fix it now.")] });
  assert.deepEqual(r.quiet, [false, false], 'nudged once, not twice, and the user sees what comes');
  assert.deepEqual(
    r.remembered.filter((m) => m.role === 'user').map((m) => m.content),
    [NUDGE],
  );
});

test('one nudge when a turn would end with something left to do', async () => {
  const left = 'Still missing: the line of the new page.';
  const r = await loop({ replies: [reply('I added the page and its line.')], left: [left, left] });
  assert.equal(r.modelCalls, 2, 'nudged once, not twice');
  assert.deepEqual(r.remembered.map((m) => [m.role, m.content]), [['user', left]]);
  assert.equal((await loop({ replies: [reply('Done.')], left: [] })).modelCalls, 1);
});

test('one nudge when a Build reply shows code but changed nothing', async () => {
  const code = 'Here is the fix:\n```ts\nexport const x = 1;\n```';
  const r = await loop({ replies: [reply(code), reply(code)] });
  assert.deepEqual(r.quiet, [false, true], 'nudged once, not twice, and quietly, because the code can be the answer');
  assert.deepEqual(
    r.remembered.filter((m) => m.role === 'user').map((m) => m.content),
    [APPLY_NUDGE],
  );
  const changed = await loop({ replies: [reply(code), reply('', ['write_file', { path: 'a.ts', content: '' }]), reply('Done.')] });
  assert.deepEqual([changed.ran, changed.quiet], [['write_file'], [false, true, false]]);
  const ask = await loop({ mode: 'ask', replies: [reply(code)] });
  assert.equal(ask.modelCalls, 1, 'Ask may show code');
});

test('a reply that was cut gets no nudge: the next one would be as long again', async () => {
  for (const text of ['```js\n// the same line\n// the same line', "Now I'll update the config."]) {
    assert.equal((await loop({ replies: [{ ...reply(text), cut: true }] })).modelCalls, 1, text);
    assert.equal((await loop({ replies: [reply(text)] })).modelCalls, 2, text);
  }
});

test('a few lines for a shell are commands to type, not a change that a Build reply only shows', () => {
  const block = (language: string, lines: number): string => `Type this:\n\n  \`\`\`${language}\n${'  git status\n'.repeat(lines)}  \`\`\`\nThen look again.`;
  for (const language of ['bash', 'PowerShell', 'sh', 'console', 'cmd']) assert.equal(showsCode(block(language, 2)), false, language);
  assert.equal(showsCode(block('bash', 6).replaceAll('\n', '\r\n')), false);
  assert.equal(showsCode(block('bash', 7)), true, 'that is a script');
  for (const language of ['ts', '', 'shader', 'markdown']) assert.equal(showsCode(block(language, 2)), true, language);
  assert.equal(showsCode(`${block('bash', 1)}\n${block('ts', 1)}\n${block('bash', 1)}`), true, 'the code between them counts');
  assert.equal(showsCode('Run `npm test`.'), false);
});

test('a plan reply in Plan mode gets the plan card', async () => {
  const r = await loop({ mode: 'plan', replies: [reply('**Steps**\n1. a\n2. b')] });
  assert.equal(r.planCards, 1);
  const ask = await loop({ mode: 'ask', replies: [reply('1. a\n2. b')] });
  assert.equal(ask.planCards, 0);
});
