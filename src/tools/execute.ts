import type { Stats } from 'node:fs';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ToolArgs, ValidCall } from '../agent/validate';
import { displayPath, Focus, isInside, pathProblem } from '../context/paths';
import { isBinaryBuffer, renderTree, walk } from '../context/tree';
import type { CheckpointStore } from '../edits/checkpoints';
import { summarizeDiff } from '../edits/diff';
import { applyEdits } from '../edits/matcher';
import { countLines, decodeText, encodeText, findPlaceholders, toLf } from '../edits/text';
import { classifyCommand, CommandPolicy } from '../exec/policy';
import { runCommand } from '../exec/run';
import { isSensitiveFile, maskSecrets } from '../secrets/filter';
import type { Approval, ToolItem } from '../ui/protocol';

/** What only VS Code can do. Tests run without it. */
export interface HostHooks {
  /** the file has unsaved changes in an editor */
  isDirty?(file: string): boolean;
  /** saves the editor's changes; false when that failed */
  save?(file: string): Promise<boolean>;
  /** error diagnostics of a file as "line N: message"; `settle` waits for language servers first */
  errors?(file: string, settle: boolean): Promise<string[]>;
  /** a modal question; true when the user picked `action` */
  confirm?(message: string, action: string): Promise<boolean>;
}

export interface Decision {
  choice: string;
  text?: string;
}

export interface ToolEnv {
  /** project root: relative paths and commands start here */
  base: string;
  workspaceRoots: readonly string[];
  focus: Focus;
  auto: boolean;
  autoScope: 'edits' | 'editsAndSafeCommands';
  policy: CommandPolicy;
  shell: 'powershell' | 'pwsh';
  excludes: readonly string[];
  newFileEol: '\n' | '\r\n';
  signal: AbortSignal;
  checkpoints: CheckpointStore;
  hooks: HostHooks;
  /** shows a card on the tool's row and waits for the user; { choice: 'stop' } when Stop is pressed */
  ask(approval: Approval): Promise<Decision>;
  /** live changes to the tool's row */
  update(patch: Partial<ToolItem>): void;
  /** "Add to focus" on the outside-the-focus card */
  addToFocus(file: string): Promise<void>;
  /** keeps both versions of a change for the diff editor */
  rememberDiff(file: string, before: string, after: string): void;
}

export interface ToolOutcome {
  /** what the model gets */
  content: string;
  state: 'done' | 'error' | 'rejected' | 'stopped';
  meta?: string;
  details?: string;
  masked?: number;
  /** set when the change can be undone */
  checkpoint?: string;
  /** the user turned down a change: the turn ends after this call */
  endTurn?: boolean;
  /** counts toward the limit of automatic correction retries */
  failed?: boolean;
}

const MAX_READ_LINES = 400;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 1024 * 1024;
const MAX_HITS = 50;
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;

const fail = (content: string, meta = 'error'): ToolOutcome => ({ content: `Error: ${content}`, state: 'error', meta, details: content, failed: true });
const stopped = (): ToolOutcome => ({ content: 'Stopped: the user pressed Stop.', state: 'stopped', meta: 'stopped' });

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** The row title for a call: "Read src/app.ts", "Run npm test". */
export function toolTitle(call: ValidCall, base: string): { title: string; path?: string } {
  const rel = (p: string): string => displayPath(path.resolve(base, p), base);
  const abs = (p: string): string => path.resolve(base, p);
  switch (call.name) {
    case 'read_file':
      return { title: `Read ${rel(call.args.path)}`, path: abs(call.args.path) };
    case 'list_files':
      return { title: `List ${rel(call.args.path ?? '.')}` };
    case 'search_code':
      return { title: `Search "${call.args.query.length > 60 ? `${call.args.query.slice(0, 57)}…` : call.args.query}"` };
    case 'ask_user':
      return { title: 'Question' };
    case 'replace_in_file':
      return { title: `Edit ${rel(call.args.path)}`, path: abs(call.args.path) };
    case 'write_file':
      return { title: `Write ${rel(call.args.path)}`, path: abs(call.args.path) };
    case 'delete_file':
      return { title: `Delete ${rel(call.args.path)}`, path: abs(call.args.path) };
    case 'run_command': {
      const c = call.args.command.replace(/\s+/g, ' ');
      return { title: `Run ${c.length > 80 ? `${c.slice(0, 77)}…` : c}` };
    }
  }
}

type Resolved = { abs: string; rel: string };

/** Checks a path from the model and asks before anything outside the focus. */
async function resolvePath(raw: string, env: ToolEnv): Promise<Resolved | ToolOutcome> {
  const problem = pathProblem(raw, { allowUnc: env.base.startsWith('\\\\') });
  if (problem) return fail(problem);
  const abs = path.resolve(env.base, raw);
  const rel = displayPath(abs, env.base);
  if (await env.focus.contains(abs)) return { abs, rel };
  const outsideWorkspace = !env.workspaceRoots.some((r) => isInside(abs, r));
  const d = await env.ask({ type: 'outside', path: rel, outsideWorkspace });
  if (d.choice === 'stop') return stopped();
  if (d.choice !== 'once' && d.choice !== 'add') {
    return { content: `The user didn't allow access to ${rel}, which is outside the focus.`, state: 'rejected', meta: 'not allowed' };
  }
  if (d.choice === 'add') await env.addToFocus(abs);
  return { abs, rel };
}

const isOutcome = (r: Resolved | ToolOutcome): r is ToolOutcome => 'state' in r;

async function statOrUndefined(p: string): Promise<Stats | undefined> {
  try {
    return await stat(p);
  } catch {
    return undefined;
  }
}

/** The workspace folder a path belongs to: its .gitignore files count from there. */
function rootOf(abs: string, env: ToolEnv): string | undefined {
  return env.workspaceRoots.find((r) => isInside(abs, r));
}

async function readFileTool(args: ToolArgs['read_file'], env: ToolEnv): Promise<ToolOutcome> {
  const r = await resolvePath(args.path, env);
  if (isOutcome(r)) return r;
  const st = await statOrUndefined(r.abs);
  if (!st) return fail(`${r.rel} doesn't exist.`, 'not found');
  if (st.isDirectory()) return fail(`${r.rel} is a folder. Use list_files to see what's in it.`);
  if (st.size > MAX_FILE_BYTES) return fail(`${r.rel} is too large to read (${Math.round(st.size / 1048576)} MB).`);
  if (isSensitiveFile(r.abs)) {
    const d = await env.ask({ type: 'sensitive', path: r.rel });
    if (d.choice === 'stop') return stopped();
    if (d.choice !== 'send') return { content: `The user chose not to share ${r.rel}, because it may contain secrets.`, state: 'rejected', meta: 'not shared' };
  }
  const buf = await readFile(r.abs);
  if (isBinaryBuffer(buf)) return { content: `${r.rel} is a binary file; it can't be shown as text.`, state: 'done', meta: 'binary' };
  const text = toLf(buf.toString('utf8')).replace(/^\uFEFF/, '');
  const lines = text === '' ? [] : text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  const total = lines.length;
  if (total === 0) return { content: `${r.rel} is empty.`, state: 'done', meta: 'empty' };
  const offset = Math.min(Math.max(args.offset ?? 1, 1), total);
  const limit = Math.min(Math.max(args.limit ?? MAX_READ_LINES, 1), MAX_READ_LINES);
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  const end = offset - 1 + slice.length;
  const masked = maskSecrets(slice.join('\n'));
  let content = `${r.rel} (lines ${offset}-${end} of ${total})\n${masked.text}`;
  if (end < total) content += `\n[Lines ${end + 1}-${total} not shown. Call read_file with offset=${end + 1} to read on.]`;
  if (masked.count) content += `\n[${plural(masked.count, 'secret value')} masked.]`;
  const partial = offset > 1 || end < total;
  return { content, state: 'done', meta: partial ? `lines ${offset}-${end} of ${total}` : plural(total, 'line'), masked: masked.count };
}

async function listFilesTool(args: ToolArgs['list_files'], env: ToolEnv): Promise<ToolOutcome> {
  const r = await resolvePath(args.path ?? '.', env);
  if (isOutcome(r)) return r;
  const st = await statOrUndefined(r.abs);
  if (!st) return fail(`${r.rel} doesn't exist.`, 'not found');
  if (!st.isDirectory()) return { content: `${r.rel} is a file, not a folder.`, state: 'done', meta: 'file' };
  const depth = Math.min(Math.max(args.depth ?? 2, 1), 4);
  const result = await walk(r.abs, { maxDepth: depth, maxEntries: 400, ignoreBase: rootOf(r.abs, env) ?? r.abs, excludes: env.excludes, signal: env.signal });
  const label = r.rel === '.' ? './' : `${r.rel}/`;
  const count = result.entries.length + result.more;
  return { content: renderTree(result, label), state: 'done', meta: `${count} ${count === 1 ? 'entry' : 'entries'}` };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function searchCodeTool(args: ToolArgs['search_code'], env: ToolEnv): Promise<ToolOutcome> {
  let re: RegExp;
  try {
    re = new RegExp(args.regex ? args.query : escapeRegExp(args.query), 'i');
  } catch (e) {
    return fail(`Invalid regular expression: ${(e as Error).message}`);
  }
  let roots: string[];
  if (args.path) {
    const r = await resolvePath(args.path, env);
    if (isOutcome(r)) return r;
    roots = [r.abs];
  } else {
    roots = [...env.focus.roots];
  }
  const hits: string[] = [];
  let more = 0;
  let skippedSensitive = 0;
  const deadline = Date.now() + 15_000;
  const searchFile = async (abs: string): Promise<void> => {
    if (isSensitiveFile(abs)) {
      skippedSensitive++;
      return;
    }
    const st = await statOrUndefined(abs);
    if (!st || !st.isFile() || st.size > MAX_SEARCH_FILE_BYTES) return;
    const buf = await readFile(abs).catch(() => undefined);
    if (!buf || isBinaryBuffer(buf)) return;
    const lines = toLf(buf.toString('utf8')).split('\n');
    const rel = displayPath(abs, env.base);
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      if (hits.length < MAX_HITS) {
        const line = lines[i].trim();
        hits.push(`${rel}:${i + 1}: ${line.length > 200 ? `${line.slice(0, 197)}…` : line}`);
      } else {
        more++;
      }
    }
  };
  for (const root of roots) {
    const st = await statOrUndefined(root);
    if (!st) continue;
    if (st.isFile()) {
      await searchFile(root);
      continue;
    }
    const result = await walk(root, { maxDepth: 30, maxEntries: 20_000, ignoreBase: rootOf(root, env) ?? root, excludes: env.excludes, signal: env.signal });
    for (const e of result.entries) {
      if (env.signal.aborted) return stopped();
      if (e.dir) continue;
      if (Date.now() > deadline || more > 1000) break;
      await searchFile(path.join(root, ...e.rel.split('/')));
    }
  }
  const masked = maskSecrets(hits.join('\n'));
  let content = hits.length ? masked.text : `No matches for "${args.query}".`;
  if (more) content += `\n[${MAX_HITS} of ${MAX_HITS + more} hits shown. Narrow the query or the path.]`;
  if (skippedSensitive) content += `\n[${plural(skippedSensitive, 'file')} that may hold secrets ${skippedSensitive === 1 ? 'was' : 'were'} not searched.]`;
  if (masked.count) content += `\n[${plural(masked.count, 'secret value')} masked.]`;
  const total = hits.length + more;
  return { content, state: 'done', meta: total === 0 ? 'no matches' : plural(total, 'hit'), masked: masked.count };
}

async function askUserTool(args: ToolArgs['ask_user'], env: ToolEnv): Promise<ToolOutcome> {
  const d = await env.ask({ type: 'question', question: args.question, options: args.options, recommended: args.recommended });
  if (d.choice === 'stop') return stopped();
  const answer = d.text ?? '';
  return { content: `The user answered: ${answer}`, state: 'done', meta: answer.length > 40 ? `${answer.slice(0, 37)}…` : answer, details: `${args.question}\n→ ${answer}` };
}

/** Saves an editor's unsaved changes first, with the user's OK, so nothing of theirs is lost. */
async function settleUnsaved(r: Resolved, env: ToolEnv): Promise<ToolOutcome | undefined> {
  if (!env.hooks.isDirty?.(r.abs)) return undefined;
  const d = await env.ask({ type: 'unsaved', path: r.rel });
  if (d.choice === 'stop') return stopped();
  if (d.choice !== 'save') {
    return { content: `${r.rel} has unsaved changes and the user kept them; nothing was changed.`, state: 'rejected', meta: 'not changed', endTurn: true };
  }
  if (!(await env.hooks.save?.(r.abs))) return fail(`Couldn't save the open editor of ${r.rel}.`);
  return undefined;
}

interface Change {
  abs: string;
  rel: string;
  /** bytes before the change; undefined for a new file */
  before: Buffer | undefined;
  beforeText: string;
  afterText: string;
  format: { eol: '\n' | '\r\n'; bom: boolean };
}

/** Shows the diff card when needed, then writes the file with a checkpoint for Undo. */
async function applyChange(c: Change, env: ToolEnv): Promise<ToolOutcome> {
  const isNew = c.before === undefined;
  const sum = summarizeDiff(c.beforeText, c.afterText);
  const meta = isNew ? `new · ${plural(countLines(c.afterText), 'line')}` : `+${sum.added} −${sum.removed}`;
  env.rememberDiff(c.abs, c.beforeText, c.afterText);
  env.update({ meta, diff: true, path: c.abs });

  const inside = await env.focus.contains(c.abs);
  if (!env.auto || !inside || isSensitiveFile(c.abs)) {
    const d = await env.ask({ type: 'edit', path: c.rel, isNew, added: sum.added, removed: sum.removed, diff: sum.preview });
    if (d.choice === 'stop') return stopped();
    if (d.choice !== 'apply') return { content: `The user rejected the change to ${c.rel}. Nothing was changed.`, state: 'rejected', meta: 'rejected', endTurn: true };
  }

  const errorsBefore = isNew ? [] : ((await env.hooks.errors?.(c.abs, false).catch(() => [])) ?? []);
  const after = encodeText(c.afterText, c.format);
  await mkdir(path.dirname(c.abs), { recursive: true });
  const checkpoint = await env.checkpoints.save(c.abs, c.before, after);
  await writeFile(c.abs, after);

  let content = isNew ? `Created ${c.rel} (${plural(countLines(c.afterText), 'line')}).` : `Changed ${c.rel} (+${sum.added} −${sum.removed}).`;
  if (env.hooks.errors) {
    const strip = (e: string): string => e.replace(/^line \d+: /, '');
    const now = await env.hooks.errors(c.abs, true).catch(() => []);
    const fresh = now.filter((e) => !errorsBefore.some((b) => strip(b) === strip(e))).slice(0, 20);
    if (fresh.length) content += `\nErrors reported for ${c.rel} after the change:\n${fresh.join('\n')}`;
  }
  return { content, state: 'done', meta, checkpoint };
}

async function replaceInFileTool(args: ToolArgs['replace_in_file'], env: ToolEnv): Promise<ToolOutcome> {
  const r = await resolvePath(args.path, env);
  if (isOutcome(r)) return r;
  const st = await statOrUndefined(r.abs);
  if (!st) return fail(`${r.rel} doesn't exist. Use write_file to create it.`, 'not found');
  if (!st.isFile()) return fail(`${r.rel} isn't a file.`);
  const unsaved = await settleUnsaved(r, env);
  if (unsaved) return unsaved;
  const buf = await readFile(r.abs);
  const dec = decodeText(buf);
  if (!dec.ok) return fail(dec.reason);
  const result = applyEdits(dec.text, args.edits);
  if (!result.ok) {
    const which = args.edits.length > 1 ? `Edit ${result.index + 1} of ${args.edits.length}` : 'The edit';
    return fail(`${which} failed in ${r.rel}: ${result.error}\nNothing was changed. Read the file again and copy the search text exactly.`, 'no match');
  }
  if (result.text === dec.text) return fail(`The edits leave ${r.rel} unchanged.`, 'no change');
  const placeholders = findPlaceholders(result.text, dec.text);
  if (placeholders.length) {
    return fail(`Refused: the new text contains "${placeholders[0]}", which would delete code. Write the actual code.`, 'placeholder');
  }
  return applyChange({ abs: r.abs, rel: r.rel, before: buf, beforeText: dec.text, afterText: result.text, format: dec }, env);
}

async function writeFileTool(args: ToolArgs['write_file'], env: ToolEnv): Promise<ToolOutcome> {
  const r = await resolvePath(args.path, env);
  if (isOutcome(r)) return r;
  const st = await statOrUndefined(r.abs);
  if (st && !st.isFile()) return fail(`${r.rel} is a folder.`);
  let afterText = toLf(args.content);
  if (!st) {
    env.update({ title: `Create ${r.rel}` });
    const placeholders = findPlaceholders(afterText, '');
    if (placeholders.length) return fail(`Refused: the file contains "${placeholders[0]}". Write the complete content.`, 'placeholder');
    return applyChange({ abs: r.abs, rel: r.rel, before: undefined, beforeText: '', afterText, format: { eol: env.newFileEol, bom: false } }, env);
  }
  env.update({ title: `Rewrite ${r.rel}` });
  const unsaved = await settleUnsaved(r, env);
  if (unsaved) return unsaved;
  const buf = await readFile(r.abs);
  const dec = decodeText(buf);
  if (!dec.ok) return fail(dec.reason);
  if (dec.text.endsWith('\n') && afterText !== '' && !afterText.endsWith('\n')) afterText += '\n';
  if (afterText === dec.text) return { content: `${r.rel} already has exactly this content.`, state: 'done', meta: 'no change' };
  const placeholders = findPlaceholders(afterText, dec.text);
  if (placeholders.length) {
    return fail(`Refused: the new content contains "${placeholders[0]}", which would delete code. Write the complete file, or use replace_in_file.`, 'placeholder');
  }
  return applyChange({ abs: r.abs, rel: r.rel, before: buf, beforeText: dec.text, afterText, format: dec }, env);
}

async function deleteFileTool(args: ToolArgs['delete_file'], env: ToolEnv): Promise<ToolOutcome> {
  const r = await resolvePath(args.path, env);
  if (isOutcome(r)) return r;
  const st = await statOrUndefined(r.abs);
  if (!st) return fail(`${r.rel} doesn't exist.`, 'not found');
  if (!st.isFile()) return fail(`${r.rel} is a folder; AutomCode only deletes files.`);
  const buf = await readFile(r.abs);
  const lines = isBinaryBuffer(buf) ? 0 : countLines(toLf(buf.toString('utf8')));
  const inside = await env.focus.contains(r.abs);
  if (!env.auto || !inside || isSensitiveFile(r.abs) || env.hooks.isDirty?.(r.abs)) {
    const d = await env.ask({ type: 'delete', path: r.rel, lines });
    if (d.choice === 'stop') return stopped();
    if (d.choice !== 'delete') return { content: `The user kept ${r.rel}; it wasn't deleted.`, state: 'rejected', meta: 'kept', endTurn: true };
  }
  const checkpoint = await env.checkpoints.save(r.abs, buf, undefined);
  await unlink(r.abs);
  return { content: `Deleted ${r.rel}.`, state: 'done', meta: 'deleted', checkpoint };
}

async function runCommandTool(args: ToolArgs['run_command'], env: ToolEnv): Promise<ToolOutcome> {
  const verdict = classifyCommand(args.command, env.policy, { base: env.base, inside: (p) => env.focus.containsLexically(p) });
  const runsByItself = env.auto && env.autoScope === 'editsAndSafeCommands' && verdict.safe;
  if (!runsByItself) {
    const d = await env.ask({ type: 'command', command: args.command, cwd: displayPath(env.base, path.dirname(env.base)), reason: verdict.reason });
    if (d.choice === 'stop') return stopped();
    if (d.choice !== 'run') return { content: "The user didn't run this command.", state: 'rejected', meta: 'not run', endTurn: true };
  }
  let live = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = (): void => {
    timer = undefined;
    env.update({ details: maskSecrets(live).text });
  };
  env.update({ meta: 'running…' });
  const res = await runCommand(args.command, {
    cwd: env.base,
    shell: env.shell,
    timeoutMs: COMMAND_TIMEOUT_MS,
    signal: env.signal,
    onOutput: (text) => {
      live = (live + text).slice(-8000);
      timer ??= setTimeout(flush, 250);
    },
  });
  clearTimeout(timer);
  if (res.error) return fail(res.error);
  const masked = maskSecrets(res.output.trimEnd());
  const output = masked.text || '(no output)';
  const details = masked.text.slice(-20_000) || '(no output)';
  const note = res.truncated ? ' (only the end of the output is shown)' : '';
  if (res.stopped) return { content: `Stopped by the user. Output so far:\n${output}`, state: 'stopped', meta: 'stopped', details, masked: masked.count };
  if (res.timedOut) {
    return { content: `The command didn't finish within ${COMMAND_TIMEOUT_MS / 60000} minutes and was stopped. Output so far${note}:\n${output}`, state: 'error', meta: 'timed out', details, masked: masked.count };
  }
  return { content: `Exit code ${res.exitCode ?? 'unknown'}${note}\n${output}`, state: 'done', meta: `exit ${res.exitCode ?? '?'}`, details, masked: masked.count };
}

export async function executeTool(call: ValidCall, env: ToolEnv): Promise<ToolOutcome> {
  if (env.signal.aborted) return stopped();
  switch (call.name) {
    case 'read_file':
      return readFileTool(call.args, env);
    case 'list_files':
      return listFilesTool(call.args, env);
    case 'search_code':
      return searchCodeTool(call.args, env);
    case 'ask_user':
      return askUserTool(call.args, env);
    case 'replace_in_file':
      return replaceInFileTool(call.args, env);
    case 'write_file':
      return writeFileTool(call.args, env);
    case 'delete_file':
      return deleteFileTool(call.args, env);
    case 'run_command':
      return runCommandTool(call.args, env);
  }
}
