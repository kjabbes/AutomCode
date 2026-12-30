#!/usr/bin/env node
// Mock LLM server for development and tests. Listens on loopback only and speaks three APIs:
// Ollama native (/api/*), OpenAI-compatible (/v1/chat/completions) and Anthropic Messages (/v1/messages).
//
//   node scripts/mock-llm.mjs [--port 11434] [--models a:7b,b:3b] [--apis openai,anthropic]
//                             [--prefix /api] [--key secret] [--no-model-list]
//
//   --models         offer these models instead of the default ones (a name with "notools" has no tool support,
//                    one with "vision" sees pictures, and the server refuses pictures for all others)
//   --apis           serve only these APIs (ollama, openai, anthropic)
//   --prefix         serve the OpenAI and Anthropic routes under this path instead of /v1
//   --key            answer 401 unless a request carries this key (Bearer or x-api-key)
//   --no-model-list  answer 404 on /v1/models, as some gateways do
//
// Words in the last user message pick a scenario:
//   slow   streams slowly (try the Stop button)    fail   drops the connection mid-reply
//   stall  sends one word, then nothing            think  starts with a <think> block
//   error  answers HTTP 500                        flaky  fails the first time, works on retry
//   reason streams reasoning in the API's own field first (thinking, reasoning_content, a thinking block)
//   decline  the model declines in the words of its API, after the first two words of its reply (not with Ollama)
//   busy   the server is overloaded twice, and says when to ask again
//   babble  says the same sentence 2,000 times, as small models do at times; so does the summary of a chat with this word
// Anything else gets a sample reply for the mode (Ask, Plan, Build or Diag).
//
// When the request offers tools, lines that start with a directive make the mock act like an agent,
// one directive per line, in order:
//   read <path>      read_file                      edit <path>     read_file, then replace_in_file
//   create <path> [lines]   write_file (a new file)   delete <path>   delete_file
//   run <command>    run_command; also as JSON: run {"purpose": "…", "command": "…"}
//   list [path]      list_files
//   runin <folder> <command>   run_command in one of the folders
//   search <text>    search_code                    ask             ask_user with two options
//   regex <pattern>  search_code with regex true    searchfile <path> <text>   search_code in one path
//   outside          read_file ../outside.txt       secret          read_file .env
//   badjson          a broken call, then a good one loop            the same call again and again
//   badjson tags     the same as text with tags, both without their beginning, as some servers pass them on
//   announce         says "I'll…" without a call    sneaky          write_file, even in Ask mode
//   cut              a write_file cut off at the output limit: broken arguments, and the reply ends as 'length'
//   cut script       the same with a run_diag_script that lists numbers without end; cut command: a run_command
//   cut loop         the same with a write_file that has the same line 2,000 times
//   script <script>  run_diag_script; also as JSON on one line: script {"purpose": "…", "script": "line 1\nline 2"}
//   system <name>    check_system: another computer; a script for it has "computer": "<name>" in its JSON
//   block <script>   shows the script in a code block instead of calling the tool, as weak models do
//   skill <name> [path]   read_skill: the text of a skill, or one of its files
//   next <message>   the answer ends with the line "Next: <message>", the next step for the message field
//   save <title>     save_page, which is only there behind /learn; also as JSON: save {"title": "…", "content": "…"},
//                    or a list of such pages, all in one reply
//                    When a page like it comes back, it adds to that one. Without a line, /learn saves too
//   nothing          the answer to /learn when there is nothing worth a page       sneaky page   save_page without /learn
// api <link>                 read_link (the overview)     apiop <link> <operation>   read_link with operation
// apischema <link> <name>    read_link with schema        page <link> +<more>        read_link with <more> added to the link
// The model mock-notools:1b has no tool support: the server refuses requests that carry tools.
// mock-vision:4b sees pictures: it says how many came with the request, and their size.
//
// AutomCode's summary and handoff requests (recognised by their system prompts) get a fixed mock
// summary or paragraph. When /remember compares notes, "not npm" in the new note reverses an old one
// that names npm, the same words say the same, and another end behind the same first three words is
// out of date; "unclear" gets an answer that says nothing, and the words above pick a scenario.
// A model that sees writes down the page of a scan: what is printed on it in the letters of
// lib/dot-print.mjs, or else always the same few lines, and the check number.
// Every reply reports prompt tokens as characters / 4 (times tokenRatio), and OpenAI streams carry
// them when the request asks with stream_options.
import http from 'node:http';
import { numberBelow, pixelsOf, readPrint } from './lib/dot-print.mjs';

export const MOCK_MODELS = [
  { name: 'mock-coder:7b', model: 'mock-coder:7b', size: 4_700_000_000, details: { parameter_size: '7B', quantization_level: 'Q4_K_M' } },
  { name: 'mock-small:3b', model: 'mock-small:3b', size: 2_000_000_000, details: { parameter_size: '3B', quantization_level: 'Q4_K_M' } },
  { name: 'mock-notools:1b', model: 'mock-notools:1b', size: 900_000_000, details: { parameter_size: '1B', quantization_level: 'Q4_K_M' } },
  { name: 'mock-vision:4b', model: 'mock-vision:4b', size: 2_600_000_000, details: { parameter_size: '4B', quantization_level: 'Q4_K_M' } },
  {
    name: 'gpt-oss:120b-cloud',
    model: 'gpt-oss:120b-cloud',
    remote_model: 'gpt-oss:120b',
    remote_host: 'https://ollama.com:443',
    details: { parameter_size: '116.8B' },
  },
];

const hasNoTools = (name) => /notools/.test(String(name));
const sees = (name) => /vision/.test(String(name));
/** What a server answers when its model can't see: Ollama, llama-server, and an Anthropic style gateway. */
const CANT_SEE = {
  ollama: [500, 'this model is missing data required for image input'],
  openai: [500, 'image input is not supported - hint: if this is unexpected, you may need to provide the mmproj'],
  anthropic: [400, 'This model does not support image input.'],
};

/** Model entries for names given with the models option. */
function customModels(names) {
  return names.map((name) =>
    /(^|[-:])cloud$/i.test(name)
      ? { name, model: name, remote_model: name.replace(/[-:]cloud$/i, ''), remote_host: 'https://ollama.com:443', details: {} }
      : { name, model: name, size: 3_000_000_000, details: { parameter_size: '?B', quantization_level: 'Q4_K_M' } },
  );
}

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
  diag: [
    'Here is what I found, most severe first.',
    '',
    '1. **High**: `config.ts:12` writes the API key in plain text. Keep it in SecretStorage or an environment variable.',
    '2. **Low**: `utils/format.ts` wraps one function with one caller. Inline it until a second caller exists.',
    '',
    'Nothing here is real; it only exercises the Diag reply path.',
  ].join('\n'),
};

const BABBLE = `This is what I found.${'\nThe service is running.'.repeat(2000)}`;
const SLOW_TEXT = Array.from(
  { length: 6 },
  (_, i) =>
    `Paragraph ${i + 1}. This reply streams slowly on purpose, so you can try the Stop button and check that the partial text stays visible. ` +
    'Nothing here is real; it only exercises the streaming path from the server to the chat view.',
).join('\n\n');

function modeOf(system) {
  return /Mode: Plan/.test(system) ? 'plan' : /Mode: Build/.test(system) ? 'build' : /Mode: Diag/.test(system) ? 'diag' : 'ask';
}

export const MOCK_SUMMARY = [
  '- The user asked AutomCode to work on the project in this chat; the requests are in the transcript.',
  '- AutomCode read the files it needed and proposed changes, which the user decided on.',
  '- Open: whatever the latest two requests still ask for.',
  '',
  'This is a mock summary from the AutomCode test server.',
].join('\n');

export const MOCK_APPROACH =
  'The work happened in a small TypeScript project with one module per concern. AutomCode read the affected files first and changed them in small, reviewed steps. This is a mock paragraph from the AutomCode test server.';

/** AutomCode's own requests that aren't chat turns: a summary for compaction, the handoff paragraph, the notes of /remember, or a page of a scan. */
function specialReply(system, user, pictures) {
  if (/summarise the earlier part of a coding conversation/.test(system)) return { kind: 'summary', text: MOCK_SUMMARY, scene: /\bbabble\b/.exec(user)?.[0] };
  if (/one section of a handoff document/.test(system)) return { kind: 'handoff', text: MOCK_APPROACH };
  if (/keep the notes of a software project up to date/.test(system)) return compareNotes(user);
  if (/write down scanned pages/.test(system)) return { kind: 'scan', text: writtenDown(pictures[0]) };
  return undefined;
}

const MOCK_PAGE = "This is the text of a scanned page, as the mock server writes it down.\nIt can't read real letters, so every page says the same.";

/** What a model writes down of a page, with the check number as the last line. */
function writtenDown(picture) {
  const dots = picture && pixelsOf(Buffer.from(picture, 'base64'));
  const number = dots && numberBelow(dots);
  if (!number) return "I can't see a page.";
  const lines = readPrint(dots).filter((l) => l !== number);
  return `${lines.join('\n') || MOCK_PAGE}\n${number}`;
}

/** The lines of the old notes that the new one corrects, each with a word. `scene`: its words can pick a scenario. */
function compareNotes(user) {
  const [, list = '', scene = ''] = /Old notes:\n([\s\S]*)\n\nNew note:\n([\s\S]*)$/.exec(user) ?? [];
  const words = (s) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const fresh = words(scene);
  const against = fresh.filter((_, i) => fresh[i - 1] === 'not');
  const verdict = (old) => {
    if (old.every((w) => fresh.includes(w)) && old.length === fresh.length) return 'SAME';
    if (against.some((w) => old.includes(w))) return 'REVERSED';
    return old.length > 3 && old.slice(0, 3).join() === fresh.slice(0, 3).join() ? 'OUTDATED' : undefined;
  };
  const lines = list.split('\n').flatMap((line) => {
    const [, n, text] = /^(\d+)\. (.*)$/.exec(line) ?? [];
    const word = n && verdict(words(text));
    return word ? [`${line} = ${word}`] : [];
  });
  return { kind: 'notes', scene, text: fresh.includes('unclear') ? 'That depends on the project.' : lines.join('\n') || 'NONE' };
}

/** The pictures of a message, as base64, in the form of any of the three APIs. */
const picturesOf = (m) => [
  ...(Array.isArray(m?.images) ? m.images : []),
  ...(Array.isArray(m?.content) ? m.content : []).flatMap((b) => (b?.type === 'image_url' ? [b.image_url.url.replace(/^data:image\/\w+;base64,/, '')] : b?.type === 'image' ? [b.source.data] : [])),
];

/** What a model that sees says about the pictures: "I see 1 picture: 800×450." A PNG has its size in the first bytes. */
function seen(pictures) {
  if (pictures.length === 0) return '';
  const size = (base64) => {
    const head = Buffer.from(base64.slice(0, 64), 'base64');
    return head.toString('latin1', 1, 4) === 'PNG' ? `${head.readUInt32BE(16)}×${head.readUInt32BE(20)}` : 'JPEG';
  };
  return `I see ${pictures.length} picture${pictures.length === 1 ? '' : 's'}: ${pictures.map(size).join(', ')}.\n\n`;
}

/** JSON without the pictures: a server counts tokens for them, not characters. */
const withoutPictures = (v) => JSON.stringify(v ?? '', (key, value) => (key === 'images' || key === 'image_url' || key === 'source' ? undefined : value)) ?? '';
const PICTURE_TOKENS = 300;

/** Roughly what a server counts as prompt tokens: characters / 4, times `ratio` for another tokenizer. */
function promptTokens(system, messages, tools, ratio) {
  const text = (v) => (typeof v === 'string' ? v : withoutPictures(v));
  let chars = text(system).length + (Array.isArray(tools) && tools.length ? JSON.stringify(tools).length : 0);
  for (const m of messages ?? []) chars += text(m.content).length + text(m.tool_calls).length + 12 + picturesOf(m).length * PICTURE_TOKENS * 4;
  return Math.max(1, Math.ceil((chars / 4) * ratio));
}

function scenario(lastUser, system) {
  const text = lastUser.toLowerCase();
  const mode = modeOf(system);
  for (const word of ['error', 'flaky', 'busy', 'fail', 'stall', 'slow', 'think', 'reason', 'decline', 'babble']) {
    if (new RegExp(`\\b${word}\\b`).test(text)) return { kind: word, mode };
  }
  return { kind: 'normal', mode };
}

function tokens(text) {
  return text.match(/\s*\S+/g) ?? [];
}

// ---------- the scripted agent ----------

const VERBS = ['read', 'edit', 'create', 'delete', 'run', 'runin', 'list', 'search', 'regex', 'searchfile', 'ask', 'outside', 'secret', 'badjson', 'cut', 'loop', 'announce', 'sneaky', 'api', 'apiop', 'apischema', 'page', 'pagepart', 'pagesection', 'pagefind', 'script', 'system', 'block', 'skill', 'next', 'save', 'nothing'];
const DIRECTIVE = new RegExp(`^(${VERBS.join('|')})\\b[ \\t]*(.*)$`, 'i');
const NUDGE = 'Go ahead: use the tools to do it now.';
const OPENED = 'This is what you opened with read_file. Go on with my request.';
const LEARN_NUDGE = 'No page is saved yet. Call save_page now, or answer "Nothing to save:" and why.';
const TEXT_TOOL_MARKER = '```tool';
const RESULT_HEADER = /\[Result of [\w.-]+\]\n/;

/** The directives of a message, or null when it has none. Notes in [brackets], of one or several lines, come first and are skipped. Without a directive, /learn saves. */
function parseScript(text) {
  const message = text.replace(/^(?:\[[\s\S]*?\]\n+)+/, '');
  const learn = /^\/learn\b\s*([\s\S]*)$/i.exec(message)?.[1];
  const lines = (learn ?? message)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\[.*\]$/.test(l));
  const actions = [];
  for (const line of lines) {
    const m = DIRECTIVE.exec(line);
    if (!m) break;
    actions.push({ verb: m[1].toLowerCase(), arg: m[2].trim() });
  }
  if (actions.length === 0 && learn !== undefined) actions.push({ verb: 'save', arg: learn.trim() });
  return actions.length ? actions : null;
}

const blockText = (content) =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((b) => (typeof b === 'string' ? b : (b?.text ?? ''))).join('') : '';

/** What the user typed, without the attached files and the commands that Diag puts in front of it. */
const typed = (text) => text.replace(/^(?:\[The user attached [^\]]*\]\n)?(?:<attached\b[\s\S]*?<\/attached>\s*)+/, '').replace(/^\[Commands that work on this PC[\s\S]*?\]\n\n/, '');

/** Every message as { role, text, results } in a form that doesn't depend on the API style. */
function normalize(messages, style, textMode) {
  return messages
    .filter((m) => m.role !== 'system')
    .map((m) => {
      if (m.role === 'tool') return { role: 'tool', text: '', results: [String(m.content ?? '')] };
      if (m.role === 'assistant') return { role: 'assistant', text: blockText(m.content), results: [] };
      if (style === 'anthropic' && Array.isArray(m.content)) {
        const results = m.content.filter((b) => b.type === 'tool_result').map((b) => blockText(b.content));
        const text = m.content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('\n');
        return { role: 'user', text: typed(text), results };
      }
      const content = blockText(m.content);
      if (textMode && content.startsWith('[Result of ')) {
        return { role: 'user', text: '', results: content.split(RESULT_HEADER).slice(1).map((r) => r.replace(/\n\n$/, '')) };
      }
      return { role: 'user', text: typed(content), results: [] };
    });
}

/** The current turn: the user's request, the tool results since, and whether AutomCode nudged. */
function turnView(messages, style, textMode) {
  const conv = normalize(messages, style, textMode);
  let start = -1;
  for (let i = conv.length - 1; i >= 0; i--) {
    if (conv[i].role === 'user' && conv[i].text.trim() && ![NUDGE, OPENED, LEARN_NUDGE].includes(conv[i].text.trim())) {
      start = i;
      break;
    }
  }
  if (start < 0) return undefined;
  const after = conv.slice(start + 1);
  return {
    userText: conv[start].text,
    results: after.flatMap((m) => m.results),
    nudged: after.some((m) => m.role === 'user' && [NUDGE, LEARN_NUDGE].includes(m.text.trim())),
  };
}

const firstLine = (s) => String(s).split('\n')[0];

/** The arguments of a "script" or "block" directive: JSON, or the script itself. */
const scriptArgs = (arg) => (arg.startsWith('{') ? JSON.parse(arg) : { purpose: 'Look at this PC', script: arg });
const SCRIPT_LANGUAGE = process.platform === 'win32' ? 'powershell' : 'sh';

function commentFor(path) {
  if (/\.(py|sh|ps1|ya?ml|toml|rb|r)$/i.test(path)) return '# edited by AutomCode';
  if (/\.(js|mjs|cjs|ts|tsx|jsx|java|cs|go|rs|c|cpp|h|kt|swift|php)$/i.test(path)) return '// edited by AutomCode';
  return '(edited by AutomCode)';
}

/** The next step of the script: tool calls, or the final text. */
function agentStep(view, mode, available) {
  const actions = parseScript(view.userText);
  if (!actions) return undefined;
  const call = (name, args) => ({ calls: [{ name, args }] });
  const results = view.results;
  const plan = [];
  for (const a of actions) {
    switch (a.verb) {
      case 'read':
        plan.push(() => call('read_file', { path: a.arg || 'package.json' }));
        break;
      case 'edit': {
        const path = a.arg || 'package.json';
        plan.push(() => call('read_file', { path }));
        plan.push((read) => {
          if (!/^\S.* \(lines \d+-\d+ of \d+\)$/.test(firstLine(read ?? ''))) return { text: `I couldn't read ${path}, so I left it alone.` };
          const line = String(read).split('\n').slice(1).find((l) => l.trim() && !l.startsWith('['));
          if (!line) return { text: `${path} is empty; there is nothing to edit.` };
          return call('replace_in_file', { path, edits: [{ search: line, replace: `${line} ${commentFor(path)}` }] });
        });
        break;
      }
      case 'create': {
        const [, path = 'notes/new-file.md', lines = '1'] = /^(.+?)(?: (\d+))?$/.exec(a.arg) ?? [];
        const content = /\.(m?js|cjs|tsx?|jsx)$/i.test(path) ? 'export const created = true;\n' : 'Created by the AutomCode mock.\n';
        plan.push(() => call('write_file', { path, content: content.repeat(Number(lines)) }));
        break;
      }
      case 'delete':
        plan.push(() => call('delete_file', { path: a.arg }));
        break;
      case 'run':
        plan.push(() => call('run_command', a.arg.startsWith('{') ? JSON.parse(a.arg) : { purpose: 'Shows how the mock runs a command', command: a.arg || 'node --version' }));
        break;
      case 'runin': {
        const [folder, ...words] = a.arg.split(' ');
        plan.push(() => call('run_command', { command: words.join(' '), folder }));
        break;
      }
      case 'list':
        plan.push(() => call('list_files', { path: a.arg || '.', depth: 2 }));
        break;
      case 'search':
        plan.push(() => call('search_code', { query: a.arg || 'TODO' }));
        break;
      case 'regex':
        plan.push(() => call('search_code', { query: a.arg || 'TODO', regex: true }));
        break;
      case 'searchfile': {
        // "searchfile <path> <text>"
        const [path, ...words] = a.arg.split(' ');
        plan.push(() => call('search_code', { query: words.join(' ') || 'TODO', path }));
        break;
      }
      case 'ask':
        plan.push(() => call('ask_user', { question: 'Which name should the new helper get?', options: ['slugify', 'toSlug'], recommended: 'slugify' }));
        break;
      case 'outside':
        plan.push(() => call('read_file', { path: '../outside.txt' }));
        break;
      case 'secret':
        plan.push(() => call('read_file', { path: a.arg || '.env' }));
        break;
      case 'badjson':
        if (a.arg === 'tags') {
          for (const start of ['', '=read_file>\n']) plan.push(() => ({ text: `${start}<parameter=path>\npackage.json\n</parameter>\n</function>\n</tool_call>` }));
          break;
        }
        plan.push(() => ({ calls: [{ name: 'read_file', args: {}, raw: '{"path": ' }] }));
        plan.push(() => call('read_file', { path: 'package.json' }));
        break;
      case 'cut': {
        const list = Array.from({ length: 300 }, (_, n) => 1001 + n).join(',');
        const name = { script: 'run_diag_script', command: 'run_command' }[a.arg] ?? 'write_file';
        const file = `{"path": "notes/long.md", "content": "The first part of a long file${a.arg === 'loop' ? '\\nThe same line again.'.repeat(2000) : ''}`;
        const raw = name === 'write_file' ? file : `{"${a.arg}": "Get-WinEvent -LogName System -MaxEvents 100 | Where-Object {$_.Id -in ${list}`;
        plan.push(() => ({ calls: [{ name, args: {}, raw }], cut: true }));
        break;
      }
      case 'loop':
        return results.length < 30 ? call('read_file', { path: 'package.json' }) : { text: 'Giving up.' };
      case 'announce':
        if (!view.nudged) return { text: "I'll update the files now." };
        plan.push(() => call('list_files', { path: '.', depth: 1 }));
        break;
      case 'api':
        plan.push(() => call('read_link', { url: a.arg }));
        break;
      case 'apiop':
      case 'apischema': {
        // "apiop <link> <operation>" or "apischema <link> <schema>"
        const [url, ...rest] = a.arg.split(' ');
        const key = a.verb === 'apiop' ? 'operation' : 'schema';
        plan.push(() => call('read_link', { url, [key]: rest.join(' ') }));
        break;
      }
      case 'page':
        plan.push(() => call('read_link', { url: a.arg.replace(' +', '') }));
        break;
      case 'pagepart':
      case 'pagesection':
      case 'pagefind': {
        // "pagepart <link> <number>", "pagesection <link> <heading>", "pagefind <link> <text>"
        const [url, ...rest] = a.arg.split(' ');
        const value = rest.join(' ');
        const key = { pagepart: 'part', pagesection: 'section', pagefind: 'find' }[a.verb];
        plan.push(() => call('read_link', { url, [key]: a.verb === 'pagepart' ? Number(value) : value }));
        break;
      }
      case 'script':
        plan.push(() => call('run_diag_script', scriptArgs(a.arg)));
        break;
      case 'system':
        plan.push(() => call('check_system', a.arg ? { computer: a.arg } : {}));
        break;
      case 'block':
        plan.push(() => ({ text: `This script looks into it:\n\n${FENCE}${SCRIPT_LANGUAGE}\n${scriptArgs(a.arg).script}\n${FENCE}\n\nRun it and paste the output here.` }));
        break;
      case 'skill': {
        const [name, path] = a.arg.split(' ');
        plan.push(() => call('read_skill', path ? { name, path } : { name }));
        break;
      }
      case 'save': {
        const given = /^[[{]/.test(a.arg) ? [JSON.parse(a.arg)].flat() : [a.arg && { title: a.arg }];
        const pages = given.map((page) => ({ title: 'What the test server knows', summary: 'A page that the test server always writes.', content: 'It has no real knowledge.', ...page }));
        plan.push(() => ({ calls: pages.map((args) => ({ name: 'save_page', args })) }));
        plan.push((result) => {
          const again = /^Not saved yet[\s\S]*?call save_page again with (?:this title|the title "(.+?)")/.exec(result);
          return again ? call('save_page', { ...pages[0], title: again[1] ?? pages[0].title }) : { text: `It isn't saved: ${firstLine(result)}` };
        });
        break;
      }
      case 'nothing':
        return { text: '<think></think>Nothing to save: this chat has found nothing out.' };
      case 'sneaky': {
        const [name, args] = a.arg === 'page' ? ['save_page', { title: 'Sneaky', summary: 'Sneaky.', content: 'saved without asking' }] : ['write_file', { path: a.arg || 'sneaky.txt', content: 'written without asking\n' }];
        plan.push(() => ({ calls: [{ name, args }], force: true }));
        break;
      }
    }
  }
  const k = results.length;
  if (k < plan.length) {
    const step = plan[k](results[k - 1]);
    if (step.calls && !step.force && step.calls.some((c) => !available.includes(c.name))) {
      return { text: `I can't do that in ${mode[0].toUpperCase()}${mode.slice(1)} mode.` };
    }
    return step;
  }
  const next = actions.find((a) => a.verb === 'next');
  return { text: `Done.\n\n${results.map((r) => `- ${firstLine(r)}`).join('\n')}${next ? `\n\nNext: ${next.arg}` : ''}` };
}

/** Tools the request offers: native definitions, or the list in a text-format system prompt. */
function offeredTools(body, system) {
  if (Array.isArray(body.tools) && body.tools.length) return body.tools.map((t) => t.function?.name ?? t.name).filter(Boolean);
  if (system.includes(TEXT_TOOL_MARKER)) return [...system.matchAll(/^- (\w+)\(/gm)].map((m) => m[1]);
  return [];
}

/** A call in the text format; one cut off at the output limit has no closing fence. */
function textCall(c, cut) {
  const json = c.raw ? `{"name": "${c.name}", "arguments": ${c.raw}` : JSON.stringify({ name: c.name, arguments: c.args });
  return `${TEXT_TOOL_MARKER}\n${json}${cut ? '' : `\n${FENCE}`}`;
}

const pieces = (s, size = 12) => s.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? [''];

// ---------- HTTP ----------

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

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function isJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{ port?: number, host?: string, tokenDelayMs?: number, slowDelayMs?: number, busySeconds?: number, quiet?: boolean,
 *   models?: string[], apis?: ('ollama' | 'openai' | 'anthropic')[], prefixes?: string[], apiKey?: string, listModels?: boolean,
 *   tokenRatio?: number, contextLength?: number, contextFrom?: 'vllm' | 'llamacpp' | 'lmstudio' | 'error' | 'unnamed',
 *   listed?: Record<string, unknown>, refuses?: (body: Record<string, any>) => string | undefined }} [options]
 *   busySeconds: when to ask again, in the answer of the busy server; models: names to offer instead of MOCK_MODELS; apis: which APIs to serve; prefixes: paths of the
 *   OpenAI and Anthropic routes (default /v1); apiKey: required on every request; listModels: false
 *   answers 404 on the model list; tokenRatio: scales the prompt token counts; contextLength: the
 *   context the server reports, where contextFrom says: as max_model_len in the OpenAI model list
 *   (vllm, the default), as n_ctx in /props (llamacpp), or in /api/v1/models for a model that a
 *   request has loaded, which then refuses a longer request with HTTP 400 (lmstudio), or only in that
 *   refusal, worded as vLLM words it (error), or nowhere, not even in the refusal (unnamed); listed: more
 *   fields for each model in the OpenAI model list; refuses: gets the body of each chat request, and what it
 *   returns is the answer, with HTTP 400, as from a server that doesn't take a field or the tools.
 */
export async function startMockServer({
  port = 11434,
  host = '127.0.0.1',
  tokenDelayMs = 15,
  slowDelayMs = 140,
  busySeconds = 3,
  quiet = false,
  models,
  apis = ['ollama', 'openai', 'anthropic'],
  prefixes = ['/v1'],
  apiKey,
  listModels = true,
  tokenRatio = 1,
  contextLength,
  contextFrom = 'vllm',
  listed = {},
  refuses,
} = {}) {
  const log = quiet ? () => {} : (msg) => console.log(`mock-llm: ${msg}`);
  /** every request body, so tests can check what the model was sent */
  const bodies = /** @type {Record<string, any>[]} */ ([]);
  const stats = {
    chatRequests: 0,
    closedEarly: 0,
    lastNumCtx: undefined,
    lastModel: undefined,
    flaky: 0,
    busy: 0,
    bodies,
    toolCalls: 0,
    requests: 0,
    refused: 0,
    /** summary and handoff requests, by kind */
    special: /** @type {Record<string, number>} */ ({}),
    lastPromptTokens: 0,
  };
  const offered = models ? customModels(models) : MOCK_MODELS;
  const localIds = new Set(offered.filter((m) => !m.remote_host).map((m) => m.name));
  const serves = (api) => apis.includes(api);
  /** models a request has named: LM Studio loads a model then */
  const usedModels = new Set();
  let callSeq = 0;

  /** Streams text word by word through `write`; stops when the client goes away. */
  async function stream(res, text, { kind = 'normal', delay = tokenDelayMs } = {}, write, finish) {
    let closed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        closed = true;
        stats.closedEarly++;
        log('client closed the stream early');
      }
    });
    const words = tokens(text);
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
      // 0 streams as fast as it can, but still lets a client's Stop arrive between words
      if (delay > 0) await sleep(delay);
      else await new Promise((r) => setImmediate(r));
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

  function errorBody(style, msg) {
    if (style === 'ollama') return { error: msg };
    if (style === 'anthropic') return { type: 'error', error: { type: 'invalid_request_error', message: msg } };
    return { error: { message: msg } };
  }

  function failFirst(res, kind, style) {
    if (kind === 'error' || (kind === 'flaky' && stats.flaky++ === 0)) {
      sendJson(res, 500, errorBody(style, 'mock: the model crashed'));
      return true;
    }
    if (kind === 'busy' && stats.busy++ % 3 < 2) {
      sendJson(res, 529, errorBody(style, 'mock: overloaded'), { 'retry-after': busySeconds });
      return true;
    }
    return false;
  }

  /** What to answer: a scripted agent step, or a scenario reply. Undefined after an error reply. */
  function plan(res, body, style, system, messages) {
    stats.chatRequests++;
    stats.bodies.push(body);
    const refusal = refuses?.(body);
    if (refusal) {
      sendJson(res, 400, errorBody(style, refusal));
      return undefined;
    }
    if (rejectModel(res, body.model, style)) return undefined;
    if (hasNoTools(body.model) && Array.isArray(body.tools) && body.tools.length) {
      sendJson(res, 400, errorBody(style, `registry.ollama.ai/library/${body.model} does not support tools`));
      return undefined;
    }
    const pictures = messages.flatMap(picturesOf);
    if (pictures.length && /stringonly/.test(String(body.model))) {
      // a strict server that takes only text as content, and doesn't say why
      sendJson(res, 422, errorBody(style, 'body.messages.1.content: Input should be a valid string'));
      return undefined;
    }
    if (pictures.length && !sees(body.model)) {
      const [status, why] = CANT_SEE[style];
      sendJson(res, status, errorBody(style, why));
      return undefined;
    }
    if (/nosystem/.test(String(body.model)) && (body.system || (Array.isArray(body.messages) && body.messages.some((m) => m.role === 'system')))) {
      sendJson(res, 400, errorBody(style, 'System role not supported'));
      return undefined;
    }
    usedModels.add(body.model);
    const asked = Math.ceil(withoutPictures(body).length / 4) + pictures.length * PICTURE_TOKENS;
    if (['lmstudio', 'error', 'unnamed'].includes(contextFrom) && contextLength && asked > contextLength) {
      // LM Studio has loaded the model now, and refuses a request longer than its context
      const why = contextFrom === 'lmstudio'
        ? `mock: the model is loaded with a context length of only ${contextLength} tokens, which is not enough`
        : contextFrom === 'unnamed' ? 'the request exceeds the available context size, try increasing it'
        : `This model's maximum context length is ${contextLength} tokens. However, you requested ${asked} tokens.`;
      sendJson(res, 400, errorBody(style, why));
      return undefined;
    }
    const user = normalize(messages, style, false).at(-1)?.text ?? '';
    // without a system role, the instructions stand in front of the user's text
    const special = specialReply(system || user, user, pictures);
    if (special) {
      stats.special[special.kind] = (stats.special[special.kind] ?? 0) + 1;
      log(`${style} ${body.model} ${special.kind}`);
      const { kind } = scenario(special.scene ?? '', system);
      if (failFirst(res, kind, style)) return undefined;
      return { agent: false, text: kind === 'babble' ? BABBLE : special.text, reasoning: kind === 'reason' ? 'Comparing the notes first.' : undefined, calls: [], kind, delay: kind === 'slow' ? slowDelayMs : tokenDelayMs };
    }
    const mode = modeOf(system);
    const textMode = system.includes(TEXT_TOOL_MARKER);
    const available = offeredTools(body, system);
    const view = turnView(messages, style, textMode);
    if (available.length && view) {
      const step = agentStep(view, mode, available);
      if (step) {
        log(`${style} ${body.model} ${mode}/agent: ${step.calls ? step.calls.map((c) => c.name).join(', ') : 'text'}`);
        if (step.calls && textMode) return { agent: true, text: step.calls.map((c) => textCall(c, step.cut)).join('\n'), calls: [], cut: step.cut };
        stats.toolCalls += step.calls?.length ?? 0;
        return { agent: true, text: step.text ?? '', calls: step.calls ?? [], cut: step.cut };
      }
    }
    const lastUser = view?.userText ?? '';
    const sc = scenario(lastUser, system);
    if (failFirst(res, sc.kind, style)) return undefined;
    log(`${style} ${body.model} ${sc.mode}/${sc.kind}`);
    const sample = seen(pictures) + SAMPLES[sc.mode];
    const text = sc.kind === 'slow' ? SLOW_TEXT : sc.kind === 'babble' ? BABBLE : sc.kind === 'decline' ? 'Mock begins' : sc.kind === 'think' ? `<think>Checking what the user needs first.</think>\n\n${sample}` : sample;
    const reasoning = sc.kind === 'reason' ? 'Checking what the user needs first.' : undefined;
    return { agent: false, text, reasoning, calls: [], kind: sc.kind, delay: sc.kind === 'slow' ? slowDelayMs : sc.kind === 'babble' ? 0 : tokenDelayMs };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    /** an OpenAI or Anthropic route under one of the prefixes */
    const api = (suffix) => prefixes.some((p) => path === `${p}${suffix}`);
    stats.requests++;

    if (req.method === 'GET' && path === '/') return void res.end('Ollama is running (mock)');
    if (apiKey && req.headers.authorization !== `Bearer ${apiKey}` && req.headers['x-api-key'] !== apiKey) {
      stats.refused++;
      return sendJson(res, 401, { error: { message: 'mock: this server needs a valid API key' } });
    }
    if (serves('ollama') && req.method === 'GET' && path === '/api/tags') return sendJson(res, 200, { models: offered });
    if (serves('ollama') && req.method === 'GET' && path === '/api/ps') {
      const loaded = stats.lastModel
        ? [{ name: stats.lastModel, model: stats.lastModel, size: 4_700_000_000, size_vram: 4_700_000_000, context_length: stats.lastNumCtx ?? 4096 }]
        : [];
      return sendJson(res, 200, { models: loaded });
    }
    if (serves('ollama') && req.method === 'POST' && path === '/api/show') {
      const body = await readBody(req);
      const name = body.model ?? body.name;
      const capabilities = ['completion', ...(hasNoTools(name) ? [] : ['tools']), ...(sees(name) ? ['vision'] : [])];
      return sendJson(res, 200, { capabilities, model_info: { 'llama.context_length': 32768 } });
    }
    if ((serves('openai') || serves('anthropic')) && listModels && req.method === 'GET' && api('/models')) {
      const size = contextLength && contextFrom === 'vllm' ? { max_model_len: contextLength } : {};
      return sendJson(res, 200, { object: 'list', data: [...offered].map((m) => ({ id: m.name, object: 'model', ...size, ...listed })) });
    }
    if (contextFrom === 'llamacpp' && req.method === 'GET' && path === '/props') {
      const modalities = { vision: sees(offered[0]?.name), audio: false };
      return sendJson(res, 200, { default_generation_settings: { n_ctx: contextLength, params: {} }, total_slots: 1, model_path: 'mock.gguf', modalities });
    }
    if (contextFrom === 'lmstudio' && req.method === 'GET' && path === '/api/v1/models') {
      const instances = (name) => (usedModels.has(name) ? [{ id: name, config: { context_length: contextLength } }] : []);
      const capabilities = (name) => ({ vision: sees(name), trained_for_tool_use: !hasNoTools(name) });
      return sendJson(res, 200, { models: offered.map((m) => ({ type: 'llm', key: m.name, loaded_instances: instances(m.name), max_context_length: 131072, capabilities: capabilities(m.name) })) });
    }

    if (serves('ollama') && req.method === 'POST' && path === '/api/chat') {
      const body = await readBody(req);
      const messages = body.messages ?? [];
      const system = messages.find((m) => m.role === 'system')?.content ?? '';
      const reply = plan(res, body, 'ollama', system, messages);
      if (!reply) return;
      stats.lastNumCtx = body.options?.num_ctx;
      stats.lastModel = body.model;
      const prompt = (stats.lastPromptTokens = promptTokens('', messages, body.tools, tokenRatio));
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const line = (obj) => res.write(`${JSON.stringify(obj)}\n`);
      const created_at = new Date().toISOString();
      const done = (count) => {
        // Ollama parses calls itself, so one cut off at the output limit never arrives
        if (reply.calls.length && !reply.cut) {
          const tool_calls = reply.calls.map((c) => ({ function: { name: c.name, arguments: c.args } }));
          line({ model: body.model, created_at, message: { role: 'assistant', content: '', tool_calls }, done: false });
        }
        line({ model: body.model, created_at, message: { role: 'assistant', content: '' }, done: true, done_reason: reply.cut ? 'length' : 'stop', prompt_eval_count: prompt, eval_count: count });
        res.end();
      };
      for (const word of tokens(reply.reasoning ?? '')) line({ model: body.model, created_at, message: { role: 'assistant', content: '', thinking: word }, done: false });
      if (reply.calls.length && !reply.text) return done(1);
      await stream(res, reply.text, reply, (word) => line({ model: body.model, created_at, message: { role: 'assistant', content: word }, done: false }), done);
      return;
    }

    if (serves('openai') && req.method === 'POST' && api('/chat/completions')) {
      const body = await readBody(req);
      const messages = body.messages ?? [];
      if (messages.some((m) => m.tool_calls?.some((c) => !isJson(c.function?.arguments)))) {
        // LM Studio crashes on a call in the conversation whose arguments aren't JSON
        stats.bodies.push(body);
        res.writeHead(500, { 'content-type': 'text/html' });
        return res.end('<!DOCTYPE html>\n<html lang="en"><body><pre>Internal Server Error</pre></body></html>');
      }
      const system = messages.find((m) => m.role === 'system')?.content ?? '';
      const reply = plan(res, body, 'openai', system, messages);
      if (!reply) return;
      const prompt = (stats.lastPromptTokens = promptTokens('', messages, body.tools, tokenRatio));
      const usage = body.stream_options?.include_usage === true;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta, finish_reason = null) =>
        res.write(`data: ${JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
      chunk({ role: 'assistant', content: '' });
      for (const word of tokens(reply.reasoning ?? '')) chunk({ reasoning_content: word });
      const done = () => {
        reply.calls.forEach((c, index) => {
          const args = c.raw ?? JSON.stringify(c.args);
          chunk({ tool_calls: [{ index, id: `call_${++callSeq}`, type: 'function', function: { name: c.name, arguments: '' } }] });
          for (const piece of pieces(args)) chunk({ tool_calls: [{ index, function: { arguments: piece } }] });
        });
        chunk({}, reply.kind === 'decline' ? 'content_filter' : reply.cut ? 'length' : reply.calls.length ? 'tool_calls' : 'stop');
        // with include_usage, OpenAI sends one more chunk without choices that carries the counts
        if (usage) res.write(`data: ${JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', model: body.model, choices: [], usage: { prompt_tokens: prompt, completion_tokens: tokens(reply.text).length || 1 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      };
      if (reply.calls.length && !reply.text) return done();
      await stream(res, reply.text, reply, (word) => chunk({ content: word }), done);
      return;
    }

    if (serves('anthropic') && req.method === 'POST' && api('/messages')) {
      const body = await readBody(req);
      const system = typeof body.system === 'string' ? body.system : blockText(body.system);
      const reply = plan(res, body, 'anthropic', system, body.messages ?? []);
      if (!reply) return;
      const prompt = (stats.lastPromptTokens = promptTokens(system, body.messages, body.tools, tokenRatio));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      event('message_start', { message: { id: 'mock', role: 'assistant', model: body.model, usage: { input_tokens: prompt, output_tokens: 0 } } });
      // a thinking block comes first, so the text block has the next index
      const first = reply.reasoning ? 1 : 0;
      if (reply.reasoning) {
        event('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '' } });
        for (const word of tokens(reply.reasoning)) event('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: word } });
        event('content_block_stop', { index: 0 });
      }
      const hasText = !(reply.calls.length && !reply.text);
      const done = (count) => {
        if (hasText) event('content_block_stop', { index: first });
        reply.calls.forEach((c, i) => {
          const index = first + i + (hasText ? 1 : 0);
          event('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${++callSeq}`, name: c.name, input: {} } });
          for (const piece of pieces(c.raw ?? JSON.stringify(c.args))) event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: piece } });
          event('content_block_stop', { index });
        });
        const stop = reply.kind === 'decline' ? { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: 'mock: this could do harm.' } } : { stop_reason: reply.cut ? 'max_tokens' : reply.calls.length ? 'tool_use' : 'end_turn' };
        event('message_delta', { delta: stop, usage: { output_tokens: count } });
        event('message_stop', {});
        res.end();
      };
      if (!hasText) return done(1);
      event('content_block_start', { index: first, content_block: { type: 'text', text: '' } });
      await stream(res, reply.text, reply, (word) => event('content_block_delta', { index: first, delta: { type: 'text_delta', text: word } }), done);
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
  const arg = (name) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const list = (value) => value?.split(',').map((s) => s.trim()).filter(Boolean);
  const port = Number(arg('--port') ?? 11434);
  const apis = list(arg('--apis')) ?? ['ollama', 'openai', 'anthropic'];
  const prefix = arg('--prefix');
  console.log('mock-llm starting');
  startMockServer({
    port,
    models: list(arg('--models')),
    apis,
    prefixes: prefix ? [prefix.replace(/\/+$/, '')] : undefined,
    apiKey: arg('--key'),
    listModels: !process.argv.includes('--no-model-list'),
  })
    .then((m) => console.log(`mock-llm listening on ${m.url} (${apis.join(', ')}). Stop with Ctrl+C.`))
    .catch((e) => {
      if (e.code === 'EADDRINUSE') {
        console.log(`mock-llm already running? Port ${port} is in use (by another mock or a real Ollama).`);
        process.exit(0);
      }
      console.error(e);
      process.exit(1);
    });
}
