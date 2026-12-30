import { IS_WINDOWS } from '../context/paths';
import type { EditBlock } from '../edits/matcher';
import type { ToolName } from '../shared/protocol';
import { cut, oneLine } from '../shared/text';
import { TOOL_NAMES } from './tools';

export interface ToolArgs {
  read_file: { path: string; offset?: number; limit?: number };
  list_files: { path?: string; depth?: number };
  search_code: { query: string; path?: string; regex?: boolean };
  ask_user: { question: string; options: string[]; recommended?: string };
  replace_in_file: { path: string; edits: EditBlock[] };
  write_file: { path: string; content: string };
  delete_file: { path: string };
  run_command: { purpose?: string; command: string; folder?: string };
  run_diag_script: { purpose: string; script: string; computer?: string };
  check_system: { computer?: string };
  read_link: { url?: string; operation?: string; schema?: string; filter?: string; part?: number; section?: string; find?: string };
  read_skill: { name: string; path?: string };
  save_page: { title: string; summary: string; content: string; topic?: string; sources?: string[]; brain?: string };
}

export type ValidCall = { [K in ToolName]: { name: K; args: ToolArgs[K] } }[ToolName];

export type Validation = { ok: true; call: ValidCall } | { ok: false; name: string; error: string };

const NAME_ALIASES: Record<string, ToolName> = {
  read: 'read_file',
  readfile: 'read_file',
  cat: 'read_file',
  open_file: 'read_file',
  view_file: 'read_file',
  get_file: 'read_file',
  list: 'list_files',
  ls: 'list_files',
  list_dir: 'list_files',
  list_directory: 'list_files',
  list_folder: 'list_files',
  tree: 'list_files',
  api: 'read_link',
  openapi: 'read_link',
  swagger: 'read_link',
  api_docs: 'read_link',
  read_api_docs: 'read_link',
  fetch_api: 'read_link',
  read_page: 'read_link',
  open_page: 'read_link',
  fetch_page: 'read_link',
  read_url: 'read_link',
  fetch_url: 'read_link',
  open_url: 'read_link',
  read_web: 'read_link',
  read_document: 'read_link',
  read_doc: 'read_link',
  fetch_link: 'read_link',
  open_link: 'read_link',
  search: 'search_code',
  grep: 'search_code',
  find: 'search_code',
  search_files: 'search_code',
  ask: 'ask_user',
  ask_question: 'ask_user',
  ask_followup_question: 'ask_user',
  edit: 'replace_in_file',
  edit_file: 'replace_in_file',
  replace: 'replace_in_file',
  str_replace: 'replace_in_file',
  apply_diff: 'replace_in_file',
  search_replace: 'replace_in_file',
  write: 'write_file',
  create_file: 'write_file',
  write_to_file: 'write_file',
  save_file: 'write_file',
  delete: 'delete_file',
  remove_file: 'delete_file',
  rm: 'delete_file',
  run: 'run_command',
  bash: 'run_command',
  shell: 'run_command',
  exec: 'run_command',
  execute: 'run_command',
  execute_command: 'run_command',
  terminal: 'run_command',
  powershell: 'run_command',
  diag_script: 'run_diag_script',
  diagnostic_script: 'run_diag_script',
  run_diag: 'run_diag_script',
  run_diagnostic: 'run_diag_script',
  run_diagnostic_script: 'run_diag_script',
  run_script: 'run_diag_script',
  execute_script: 'run_diag_script',
  run_powershell: 'run_diag_script',
  run_powershell_script: 'run_diag_script',
  powershell_script: 'run_diag_script',
  check_computer: 'check_system',
  check_os: 'check_system',
  system_check: 'check_system',
  system_info: 'check_system',
  detect_system: 'check_system',
  detect_os: 'check_system',
};

/** "functions.readFile", "Read-File" and "read" all become read_file. */
export function normalizeToolName(raw: string): string {
  let n = raw.trim().replace(/^functions?[.:]/i, '');
  n = n.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[-\s]+/g, '_').toLowerCase();
  if (TOOL_NAMES.has(n)) return n;
  return aliasOf(NAME_ALIASES, n) ?? aliasOf(NAME_ALIASES, n.replace(/_/g, '')) ?? n;
}

/** Only the table's own entries: "constructor" is a name every object has. */
function aliasOf(table: Record<string, string>, name: string): string | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

/**
 * Repairs what small models get wrong in JSON: a trailing comma before a closing bracket, and raw
 * line breaks and tabs inside a string, which is how they write file contents. A comma inside a
 * string stays: it is code that goes into a file. The JSON ends at the first ``` outside a string.
 */
function repairJson(text: string): string {
  const closing = /\s*[}\]]/y;
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString && ch === '\\') {
      out += ch + (text[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === '"') inString = !inString;
    if (inString) {
      out += ch === '\n' ? '\\n' : ch === '\r' ? '\\r' : ch === '\t' ? '\\t' : ch;
      continue;
    }
    if (text.startsWith('```', i)) break;
    closing.lastIndex = i + 1;
    if (ch !== ',' || !closing.test(text)) out += ch;
  }
  return out;
}

/** Parses JSON the way models write it: in code fences, with the mistakes above, sometimes twice encoded. */
export function parseLenient(raw: string): unknown {
  const text = raw.trim().replace(/^```[a-z]*/i, '');
  for (const t of [text, repairJson(text)]) {
    try {
      const v = JSON.parse(t) as unknown;
      return typeof v === 'string' && /^\s*[{[]/.test(v) ? parseLenient(v) : v;
    } catch {
      // try the next repair
    }
  }
  throw new Error('not JSON');
}

const KEY_ALIASES: Record<string, string> = {
  file: 'path',
  filepath: 'path',
  file_path: 'path',
  filename: 'path',
  file_name: 'path',
  target_file: 'path',
  relative_path: 'path',
  dir: 'path',
  directory: 'path',
  folder: 'path',
  cmd: 'command',
  script: 'command',
  shell_command: 'command',
  contents: 'content',
  text: 'content',
  code: 'content',
  file_text: 'content',
  new_content: 'content',
  file_content: 'content',
  pattern: 'query',
  search_query: 'query',
  term: 'query',
  keyword: 'query',
  changes: 'edits',
  replacements: 'edits',
  blocks: 'edits',
  diffs: 'edits',
  old: 'search',
  old_str: 'search',
  old_string: 'search',
  old_text: 'search',
  original: 'search',
  search_text: 'search',
  find: 'search',
  new: 'replace',
  new_str: 'replace',
  new_string: 'replace',
  new_text: 'replace',
  replacement: 'replace',
  replace_text: 'replace',
  prompt: 'question',
  link: 'url',
  href: 'url',
  uri: 'url',
  endpoint: 'operation',
  operationid: 'operation',
  message: 'question',
  choices: 'options',
  answers: 'options',
  suggestions: 'options',
  default: 'recommended',
  recommendation: 'recommended',
  start_line: 'offset',
  line: 'offset',
  from_line: 'offset',
  start: 'offset',
  count: 'limit',
  max_lines: 'limit',
  num_lines: 'limit',
  lines: 'limit',
  max_depth: 'depth',
  level: 'depth',
  computer_name: 'computer',
  computername: 'computer',
  host: 'computer',
  hostname: 'computer',
  host_name: 'computer',
  server: 'computer',
  machine: 'computer',
  target: 'computer',
};

function renameKeys(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const lower = k.toLowerCase();
    const key = aliasOf(KEY_ALIASES, lower) ?? lower;
    // a model that fills in two names of an argument means the one with a value: an empty "replace" would delete
    if (out[key] === undefined || out[key] === null || out[key] === '') out[key] = v;
  }
  return out;
}

const asString = (v: unknown): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);

function asInt(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : undefined;
  return n !== undefined && Number.isFinite(n) ? Math.trunc(n) : undefined;
}

const asBool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : undefined);

function asStringList(given: unknown): string[] | undefined {
  let v = given;
  if (typeof v === 'string' && /^\s*\[\s*"[\s\S]*\]\s*$/.test(v)) {
    try {
      v = parseLenient(v);
    } catch {
      // a text that only looks like a list in JSON
    }
  }
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : typeof x === 'object' && x ? (asString((x as Record<string, unknown>).label) ?? JSON.stringify(x)) : String(x))).filter((s) => s.trim() !== '');
  if (typeof v === 'string') return v.split(/\r?\n|\s*\|\s*/).map((s) => s.replace(/^\s*(?:[-*]|\d+[.)])\s*/, '').trim()).filter(Boolean);
  return undefined;
}

function editBlocks(args: Record<string, unknown>): EditBlock[] | string {
  let edits = args.edits;
  if (typeof edits === 'string') {
    try {
      edits = parseLenient(edits);
    } catch {
      return 'edits must be a list of {"search": "...", "replace": "..."} objects.';
    }
  }
  if (edits === undefined && ('search' in args || 'replace' in args)) edits = [{ search: args.search, replace: args.replace }];
  if (edits && !Array.isArray(edits) && typeof edits === 'object') edits = [edits];
  if (!Array.isArray(edits) || edits.length === 0) return 'edits must be a non-empty list of {"search": "...", "replace": "..."} objects.';
  const out: EditBlock[] = [];
  for (const [i, e] of edits.entries()) {
    if (typeof e !== 'object' || e === null) return `Edit ${i + 1} must be an object with search and replace.`;
    const block = renameKeys(e as Record<string, unknown>);
    const search = asString(block.search);
    const replace = asString(block.replace) ?? (block.replace === null ? '' : undefined);
    if (search === undefined) return `Edit ${i + 1} has no search text.`;
    if (replace === undefined) return `Edit ${i + 1} has no replace text (use "" to delete).`;
    out.push({ search, replace });
  }
  return out;
}

/** The script without the code fence some models put around it. */
function unfenced(script: string): string {
  return (/^\s*```[^\n]*\n([\s\S]*?)\n?[ \t]*```\s*$/.exec(script)?.[1] ?? script).trimEnd();
}

/** `powershell -NoProfile -Command "…"`, with nothing around it. */
const WRAPPED = /^\s*(?:powershell|pwsh)(?:\.exe)?(?:\s+-(?:NoLogo|NoProfile|NonInteractive|ExecutionPolicy\s+\w+))*\s+(?:-(?:Command|c)\s+)?(?:"((?:[^"\\`]|[\\`][\s\S]|"")*)"|'((?:[^']|'')*)')\s*$/i;

/**
 * The script that a model wrote as the text of a second PowerShell. It runs in PowerShell anyway, and the check
 * of scripts sees nothing but a text there.
 */
function unwrapped(script: string): string {
  const [, double, single] = (IS_WINDOWS && WRAPPED.exec(script)) || [];
  return double?.replace(/[\\`"]"/g, '"').replace(/`\$/g, '$') ?? single?.replace(/''/g, "'") ?? script;
}

const MAX_PURPOSE = 200;

/** On one line, and cut like that, a purpose leaves the command below it and the buttons of its card in view. */
const shortPurpose = (text: string): string => cut(oneLine(text), MAX_PURPOSE);

/** What a script without a purpose says about itself: its first comment, except for #Requires, #region and #! */
export function purposeOf(script: string): string {
  return shortPurpose(/^[ \t]*#+[ \t]+(\S.*)$/m.exec(script)?.[1] ?? 'Check this PC');
}

/** What a call is for, under any of the usual names. */
function givenPurpose(a: Record<string, unknown>): string | undefined {
  const given = [a.purpose, a.description, a.reason, a.title].map(asString).find((p) => p?.trim());
  return given && shortPurpose(given);
}

function required(value: string | undefined, name: string, tool: string): string | undefined {
  return value === undefined || value.trim() === '' ? `${tool} needs "${name}".` : undefined;
}

/** Repairs what can be repaired, then checks the arguments of one call. */
export function validateCall(rawName: string, rawArgs: unknown, allowed: readonly ToolName[]): Validation {
  const name = normalizeToolName(rawName);
  if (!TOOL_NAMES.has(name)) return { ok: false, name: rawName, error: `There is no tool called "${rawName}". Available: ${allowed.join(', ')}.` };
  if (!allowed.includes(name as ToolName)) {
    return { ok: false, name, error: `${name} isn't available in this mode. Available: ${allowed.join(', ')}.` };
  }

  let parsed: unknown = rawArgs;
  if (typeof parsed === 'string') {
    try {
      parsed = parseLenient(parsed);
    } catch {
      return { ok: false, name, error: `The arguments for ${name} aren't valid JSON. Send them as a JSON object.` };
    }
  }
  if (parsed === null || parsed === undefined) parsed = {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, name, error: `The arguments for ${name} must be a JSON object.` };
  let obj = parsed as Record<string, unknown>;
  // {"arguments": {...}} or {"parameters": {...}} wrappers
  for (const wrapper of ['arguments', 'parameters', 'args', 'input']) {
    const inner = obj[wrapper];
    if (Object.keys(obj).length <= 2 && inner && (typeof inner === 'object' || typeof inner === 'string')) {
      try {
        const v = typeof inner === 'string' ? parseLenient(inner) : inner;
        if (v && typeof v === 'object' && !Array.isArray(v)) obj = v as Record<string, unknown>;
      } catch {
        // keep the outer object
      }
    }
  }
  const a = renameKeys(obj);
  const tool = name as ToolName;

  switch (tool) {
    case 'read_file': {
      const path = asString(a.path);
      const error = required(path, 'path', tool);
      if (error) return { ok: false, name, error };
      return { ok: true, call: { name: tool, args: { path: path as string, offset: asInt(a.offset), limit: asInt(a.limit) } } };
    }
    case 'read_link': {
      // every argument is optional: read_link with only a link reads its overview
      const part = asInt(a.part) ?? asInt(a.page);
      const args = {
        url: asString(a.url),
        operation: asString(a.operation),
        schema: asString(a.schema),
        filter: asString(a.filter),
        part,
        section: asString(a.section) ?? asString(a.heading),
        find: asString(a.find) ?? asString(a.search) ?? asString(a.query),
      };
      return { ok: true, call: { name: tool, args } };
    }
    case 'read_skill': {
      // names are lowercase; a model may write one the way the user calls it, "/pdf-helper"
      const skill = (asString(a.name) ?? asString(a.skill))?.trim().replace(/^\//, '').toLowerCase();
      const error = required(skill, 'name', tool);
      if (error) return { ok: false, name, error };
      return { ok: true, call: { name: tool, args: { name: skill as string, path: asString(a.path) } } };
    }
    case 'list_files':
      return { ok: true, call: { name: tool, args: { path: asString(a.path), depth: asInt(a.depth) } } };
    case 'search_code': {
      // {"regex": "foo.*"} means a regular expression query
      let query = asString(a.query) ?? asString(a.search);
      let regex = asBool(a.regex);
      if (query === undefined && typeof a.regex === 'string') {
        query = a.regex;
        regex = true;
      }
      const error = required(query, 'query', tool);
      if (error) return { ok: false, name, error };
      return { ok: true, call: { name: tool, args: { query: query as string, path: asString(a.path), regex } } };
    }
    case 'ask_user': {
      const question = asString(a.question) ?? asString(a.content);
      const error = required(question, 'question', tool);
      if (error) return { ok: false, name, error };
      const options = (asStringList(a.options) ?? []).slice(0, 4);
      return { ok: true, call: { name: tool, args: { question: question as string, options, recommended: asString(a.recommended) } } };
    }
    case 'replace_in_file': {
      const path = asString(a.path);
      const error = required(path, 'path', tool);
      if (error) return { ok: false, name, error };
      const edits = editBlocks(a);
      if (typeof edits === 'string') return { ok: false, name, error: edits };
      return { ok: true, call: { name: tool, args: { path: path as string, edits } } };
    }
    case 'write_file': {
      const path = asString(a.path);
      const error = required(path, 'path', tool);
      if (error) return { ok: false, name, error };
      const content = asString(a.content);
      if (content === undefined) return { ok: false, name, error: 'write_file needs "content" (the complete file).' };
      return { ok: true, call: { name: tool, args: { path: path as string, content } } };
    }
    case 'delete_file': {
      const path = asString(a.path);
      const error = required(path, 'path', tool);
      if (error) return { ok: false, name, error };
      return { ok: true, call: { name: tool, args: { path: path as string } } };
    }
    case 'run_command': {
      const given = asString(a.command)?.trim();
      const command = given && allowed.includes('run_diag_script') ? unwrapped(given) : given;
      const error = required(command, 'command', tool);
      if (error) return { ok: false, name, error };
      // renameKeys has turned "folder" into "path"
      const folder = [a.path, a.cwd, a.workdir, a.working_directory].map(asString).find((f) => f?.trim());
      const purpose = givenPurpose(a);
      return { ok: true, call: { name: tool, args: { ...(purpose && { purpose }), command: command as string, ...(folder && { folder }) } } };
    }
    case 'run_diag_script': {
      // renameKeys has turned "script" into "command", and "code" into "content"
      const script = unwrapped(unfenced(asString(a.command) ?? asString(a.content) ?? ''));
      const error = required(script, 'script', tool);
      if (error) return { ok: false, name, error };
      const computer = asString(a.computer);
      return { ok: true, call: { name: tool, args: { purpose: givenPurpose(a) ?? purposeOf(script).trim(), script, ...(computer ? { computer } : {}) } } };
    }
    case 'check_system':
      return { ok: true, call: { name: tool, args: { computer: asString(a.computer) } } };
    case 'save_page': {
      const { title = '', summary = '', content = '' } = { title: asString(a.title), summary: asString(a.summary), content: asString(a.content) };
      const error = required(title, 'title', tool) ?? required(summary, 'summary', tool) ?? required(content, 'content', tool);
      if (error) return { ok: false, name, error };
      return { ok: true, call: { name: tool, args: { title, summary, content, topic: asString(a.topic), sources: asStringList(a.sources), brain: asString(a.brain) } } };
    }
  }
}
