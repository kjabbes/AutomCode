import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ToolArgs, ValidCall } from '../agent/validate';
import { findOperation, findSchema, operationText, outlineText, schemaProblem, schemaText } from '../api/render';
import type { LoadedApi } from '../api/types';
import { INBOX, WIKI } from '../brains/brain';
import { classifyLink } from '../link/classify';
import type { LoadedLink } from '../link/classify';
import { linksIn, MAX_LINKS_PER_CHAT, pageAddress, readLink } from '../link/read';
import { pageFind, pageOverview, pagePart, pageSection, pageTitle, partCount } from '../page/page';
import type { LoadedPage } from '../page/page';
import { IS_WINDOWS, isInside, pathProblem, realPathOrUndefined, samePath } from '../context/paths';
import { kindOf } from '../context/kinds';
import { isAllAttached, isAllBrains, isEverything, Place } from '../context/place';
import { unreadIn } from '../context/scans';
import { weight } from '../context/tokens';
import { isBinaryBuffer, MAX_IGNORED, renderTree, startOfFile, walk, WalkResult } from '../context/tree';
import { type DocumentText, partOf } from '../documents/text';
import { toLf } from '../edits/text';
import { computerIn } from '../exec/remote';
import { classifyHost, createGuardedFetch, isAllowlisted } from '../net/guard';
import { isSensitiveFile } from '../secrets/files';
import { countMasked, MASK, maskedLine, maskSecrets, maskSecretsKeepingLines } from '../secrets/filter';
import { MAX_FILE_BYTES, type ToolItem } from '../shared/protocol';
import { cut, escapeRegExp, few, plural } from '../shared/text';
import { bodyForModel, escapeTags, loadSkill, MAX_FILE, parseSkill } from '../skills/skills';
import { deleteFileTool, replaceInFileTool, writeFileTool } from './change';
import { at, fail, isOutcome, mayHoldSecrets, missing, type Resolved, resolvePath, seenOf, statOrUndefined, stopped, titleText, type ToolEnv, type ToolOutcome } from './env';
import { savePage } from './learn';
import { matchLines, SlowPatternError, WorkerMatcher } from './lineMatch';
import { checkSystemTool, runCommandTool, runDiagScriptTool } from './run';

const MAX_READ_LINES = 400;

/** read_file cuts a longer line, such as a minified bundle's, after masking */
const MAX_LINE_CHARS = 2000;

/** a larger file is not read */
const MAX_SEARCH_FILE_BYTES = 1024 * 1024;

const MAX_HITS = 50;

/** a search stops after this many hits, folder entries or milliseconds, and says so */
const MAX_COUNTED_HITS = 1000;

const MAX_SEARCH_ENTRIES = 20_000;

const SEARCH_TIMEOUT_MS = 15_000;

/** Whether a row's title says all of it. */
const inTitle = (text: string): boolean => titleText(text) === maskSecrets(text).text;

/** The row title for a call: "Read src/app.ts", "Run npm test". */
export function toolTitle(call: ValidCall, place: Place): Pick<ToolItem, 'title' | 'path' | 'purpose'> {
  const on = (verb: string, raw: string, creating = false): { title: string; path?: string } => {
    const meant = place.resolve(raw, creating);
    return 'abs' in meant ? { title: `${verb} ${place.label(meant.abs)}`, path: meant.abs } : { title: `${verb} ${raw}` };
  };
  switch (call.name) {
    case 'read_file':
      return on('Read', call.args.path);
    case 'list_files':
      if (isEverything(call.args.path) && place.folders.length > 0) return { title: `List ${place.folders.map((f) => place.label(f)).join(', ')}` };
      return { title: on('List', call.args.path ?? '.').title };
    case 'search_code':
      return { title: `Search "${maskedLine(call.args.query, 60)}"` };
    case 'ask_user':
      return { title: 'Question' };
    case 'replace_in_file':
      return on('Edit', call.args.path);
    case 'write_file':
      return on('Write', call.args.path, true);
    case 'delete_file':
      return on('Delete', call.args.path);
    case 'read_skill':
      return { title: `Read skill ${call.args.name}` };
    case 'read_link':
      return { title: `Read ${linkAddressTitle(call.args.url)}` };
    case 'run_command': {
      const { purpose, command, folder = '' } = call.args;
      const cwd = isEverything(folder) ? { abs: place.main } : place.resolve(folder);
      const where = 'abs' in cwd ? place.label(cwd.abs) : folder;
      return { title: `Run ${titleText(command)}${where === '.' ? '' : ` in ${where}`}`, purpose: purpose && maskSecrets(purpose).text };
    }
    case 'run_diag_script': {
      const { purpose, computer } = call.args;
      const at = computerIn(computer);
      return { title: `Script${'name' in at && at.name ? ` on ${at.name}` : ''}: ${titleText(purpose)}`, purpose: inTitle(purpose) ? undefined : maskSecrets(purpose).text };
    }
    case 'check_system': {
      const at = computerIn(call.args.computer);
      return { title: `System check: ${'problem' in at ? titleText(call.args.computer ?? '') : (at.name ?? 'this PC')}` };
    }
    case 'save_page':
      return { title: `Save ${titleText(call.args.title)}` };
  }
}

/**
 * The folders behind a path that stands for several: all brains for "brains", and all attached files for "attached", unless
 * the project has a folder of that name. Without a project, no path means what the scripts of this chat printed, or the brains.
 */
async function severalFolders(raw: string | undefined, env: ToolEnv): Promise<Resolved[]> {
  const { place, brains, scratch } = env;
  if (isAllAttached(raw)) {
    const meant = place.resolve(raw as string);
    if (!('abs' in meant) || !place.attached.some((dir) => samePath(dir, meant.abs))) return [];
    const there = await Promise.all(place.attached.map(statOrUndefined));
    return place.attached.filter((_, i) => there[i]).map((abs) => ({ abs, rel: 'attached', label: 'attached' }));
  }
  const own = isAllBrains(raw) ? place.resolve(raw as string) : undefined;
  const nowhere = isEverything(raw) && place.folders.length === 0;
  if (nowhere && scratch) return [at(scratch.dir, place)];
  const all = own ? !('abs' in own && (await statOrUndefined(own.abs))) : nowhere;
  return all ? (brains?.brains ?? []).map((b) => at(b.dir, place)) : [];
}

/** The pages in a folder of a brain. In the focus it is listed and searched like any other folder. */
const brainPages = async (abs: string, env: ToolEnv): Promise<{ rel: string; file: string }[] | undefined> =>
  env.brains && !(await env.focus.contains(abs)) ? env.brains.pagesIn(abs) : undefined;

async function readFileTool(args: ToolArgs['read_file'], env: ToolEnv): Promise<ToolOutcome> {
  const r = await resolvePath(args.path, env, 'read');
  if (isOutcome(r)) return r;
  const st = await statOrUndefined(r.abs);
  if (!st) return missing(r, env);
  if (st.isDirectory()) return fail(`${r.rel} is a folder. Use list_files to see what's in it.`);
  if (st.size > MAX_FILE_BYTES) return fail(`${r.rel} is too large to read (${Math.round(st.size / 1048576)} MB).`);
  if (await mayHoldSecrets(r.abs)) {
    const d = await env.ask({ type: 'sensitive', path: r.label });
    if (d.choice === 'stop') return stopped();
    if (d.choice !== 'send') return { content: `The user chose not to share ${r.rel}, because it may contain secrets.`, state: 'rejected', meta: 'not shared' };
  }
  const data = await readFile(r.abs);
  // the pages of a scan are read when the part asked for has them, until it is full
  for (;;) {
    const { unread, ...outcome } = await partOfFile(r, data, args, env);
    if (unread !== undefined) env.update({ meta: `reading page ${unread}` });
    const more = unread !== undefined && (await env.readPage?.(r.abs, data, unread));
    if (env.signal.aborted) return stopped();
    if (typeof more === 'object') return more;
    if (!more) return outcome;
  }
}

/** What read_file shows of a file. `unread`: a page in it is a picture that nobody has read yet. */
async function partOfFile(r: Resolved, data: Buffer, args: ToolArgs['read_file'], env: ToolEnv): Promise<ToolOutcome & { unread?: number }> {
  const kind = kindOf(data, r.abs);
  const read = kind.sort === 'document' ? await env.documents.read(data, kind.format, env.signal) : undefined;
  if (env.signal.aborted) return stopped();
  const doc: DocumentText | undefined = read && 'text' in read ? read : undefined;
  const text = await seenOf(r, kind.sort === 'text' ? toLf(kind.text) : (doc?.text ?? ''), env);
  if (typeof text !== 'string') return text;
  if (kind.sort === 'picture' && env.openPicture) return env.openPicture(r.abs, r.rel);
  if (kind.sort !== 'text' && !doc) return { content: `${r.rel} can't be shown as text (${kind.label}).${read && 'why' in read ? ` ${read.why}` : ''}`, state: 'done', meta: kind.label };
  // the whole file is masked first: the name of a value can stand above the part, and so can the beginning of a private key
  const lines = text === '' ? [] : maskSecretsKeepingLines(text).split('\n');
  if (text.endsWith('\n')) lines.pop();
  const total = lines.length;
  if (total === 0) return { content: `${r.rel} is empty.`, state: 'done', meta: 'empty' };
  const offset = Math.min(Math.max(args.offset ?? 1, 1), total);
  const limit = Math.min(Math.max(args.limit ?? MAX_READ_LINES, 1), MAX_READ_LINES);
  // the result budget ends a read too, so one file can't fill the context; the offset note stays exact
  const slice: string[] = [];
  let used = 0;
  for (const l of lines.slice(offset - 1, offset - 1 + limit)) {
    const size = weight(l.slice(0, MAX_LINE_CHARS)) + 1;
    if (slice.length > 0 && used + size > env.resultChars) break;
    slice.push(l);
    used += size;
  }
  const end = offset - 1 + slice.length;
  // once more for a private key that is in the part as a whole: it takes one line
  const masked = maskSecrets(slice.join('\n')).text;
  const count = countMasked(masked) - countMasked(text.split('\n').slice(offset - 1, end).join('\n'));
  const shown = masked
    .split('\n')
    .map((l) => (l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}… [line cut at ${MAX_LINE_CHARS} of ${l.length} characters]` : l))
    .join('\n');
  const place = `lines ${offset}-${end} of ${total}`;
  let content = `${r.rel} (${doc ? `text of the ${kind.label}, ${place}` : place})\n${doc ? headOf(lines, offset - 1) : ''}${shown}`;
  if (end < total) content += `\n[Lines ${end + 1}-${total} not shown. Call read_file with offset=${end + 1} to read on.]`;
  if (doc?.missing) content += `\n[${doc.missing}]`;
  // without the second sentence, models take a script to get around such a line
  if (count) content += `\n[${plural(count, 'secret value')} masked.${doc ? '' : ` A change can take a line with ${MASK} as it is: its value stays in the file, or goes with the line.`}]`;
  const partial = offset > 1 || end < total;
  return { content, state: 'done', meta: partial ? place : plural(total, 'line'), masked: count, unread: doc?.scans && unreadIn(lines, offset - 1, end) };
}

/** What stands above a part of a document: its page, slide or heading. For a sheet its columns, too, or nobody knows what the numbers are. */
function headOf(lines: readonly string[], from: number): string {
  const at = partOf(lines, from);
  if (at === undefined || at === from) return '';
  const head = lines.slice(at, lines[at].startsWith('[Sheet ') ? Math.min(at + 3, from) : at + 1);
  return `${head.join('\n')}\n…\n`;
}

async function listFilesTool(args: ToolArgs['list_files'], env: ToolEnv): Promise<ToolOutcome> {
  // without a folder, all the chat works in, so a model that only looks around needs no card
  const everything = isEverything(args.path);
  let folders = everything ? env.place.folders.map((f) => at(f, env.place)) : [];
  if (folders.length === 0) folders = [...(await severalFolders(args.path, env)), ...(everything ? await severalFolders('attached', env) : [])];
  if (folders.length === 0) {
    const r = await resolvePath(args.path ?? '.', env, 'read');
    if (isOutcome(r)) return r;
    if (!(await statOrUndefined(r.abs))?.isDirectory()) return { content: `${r.rel} is a file, not a folder.`, state: 'done', meta: 'file' };
    folders = [r];
  }
  const depth = Math.min(Math.max(args.depth ?? 2, 1), 4);
  const maxEntries = Math.ceil(400 / folders.length);
  const trees: string[] = [];
  let count = 0;
  let capped = false;
  for (const { abs, rel } of folders) {
    const pages = await brainPages(abs, env);
    const found: WalkResult = pages
      ? { entries: pages.slice(0, maxEntries).map((p) => ({ rel: p.rel, dir: false })), ignored: [], more: Math.max(0, pages.length - maxEntries), cut: new Set() }
      : await walk(abs, { maxDepth: depth, maxEntries, ignoreBase: env.place.projectOf(abs) ?? abs, excludes: env.excludes, signal: env.signal });
    const result = (await env.brains?.visible(abs, found, env.signal)) ?? found;
    trees.push(renderTree(result, rel === '.' ? './' : `${rel}/`));
    const waiting = pages && (await env.brains?.waitingIn(abs));
    if (waiting) trees.push(`  ${INBOX}/ (${plural(waiting, 'new note')}, which you can't open until the user has moved ${waiting === 1 ? 'it' : 'them'} to ${WIKI}/)`);
    count += result.entries.length + result.more;
    if (result.capped) capped = true;
  }
  return { content: trees.join('\n'), state: 'done', meta: capped ? `over ${count - 1} entries` : `${count} ${count === 1 ? 'entry' : 'entries'}` };
}

async function searchCodeTool(args: ToolArgs['search_code'], env: ToolEnv): Promise<ToolOutcome> {
  let re: RegExp;
  try {
    re = new RegExp(args.regex ? args.query : escapeRegExp(args.query), 'i');
  } catch (e) {
    return fail(`Invalid regular expression: ${(e as Error).message}`);
  }
  const everywhere = isEverything(args.path);
  let roots = everywhere ? [...env.focus.roots] : [];
  if (roots.length === 0) roots = (await severalFolders(args.path, env)).map((b) => b.abs);
  // the files that the user attached in this chat belong to it. Those of other chats are only searched when the path names them
  const attached = everywhere ? env.seen.filter((f) => env.place.attached.some((dir) => isInside(f, dir))) : [];
  roots.push(...attached);
  if (roots.length === 0 && !everywhere) {
    const r = await resolvePath(args.path as string, env, 'read');
    if (isOutcome(r)) return r;
    roots = [r.abs];
  }
  const hits: string[] = [];
  let more = 0;
  let maskedHits = 0;
  let skippedSensitive = 0;
  let skippedLarge = 0;
  /** reading all documents of a project can take minutes, so only the ones that the model names or the user attached are searched */
  const documents: string[] = [];
  /** why some files weren't searched; without it "no matches" would claim too much */
  let incomplete = '';
  /** what Git ignores in the folders that were searched */
  const ignored: [root: string, found: WalkResult][] = [];
  const searched = new Set<string>();
  const deadline = Date.now() + SEARCH_TIMEOUT_MS;
  // a pattern from the model runs in a worker, so one that backtracks forever can't hang VS Code
  const worker = args.regex ? new WorkerMatcher(re) : undefined;
  /** `named`: the model wants this file and no other, so it is searched as far as read_file reads, and the answer says why it can't be */
  const searchFile = async (abs: string, sensitive = isSensitiveFile(abs), named = false): Promise<void> => {
    // pins can overlap: a folder, and a file in it
    const key = IS_WINDOWS ? abs.toLowerCase() : abs;
    if (searched.has(key)) return;
    searched.add(key);
    if (sensitive) {
      skippedSensitive++;
      return;
    }
    const st = await statOrUndefined(abs);
    if (!st || !st.isFile()) return;
    const meant = named || env.place.attached.some((dir) => isInside(abs, dir));
    if (st.size > (meant ? MAX_FILE_BYTES : MAX_SEARCH_FILE_BYTES)) {
      if (!(await startOfFile(abs, 8192).then(isBinaryBuffer, () => true))) skippedLarge++;
      return;
    }
    const buf = await readFile(abs).catch(() => undefined);
    const kind = buf && kindOf(buf, abs);
    if (kind?.sort === 'document' && !meant) documents.push(env.place.show(abs));
    const read = kind?.sort === 'document' && meant ? await env.documents.read(buf as Buffer, kind.format, env.signal) : undefined;
    const doc = read && 'text' in read ? read.text : undefined;
    if (kind?.sort !== 'text' && doc === undefined) {
      if (kind && (named || read)) incomplete = `${env.place.show(abs)} can't be searched as text (${kind.label}).${read && 'why' in read ? ` ${read.why}` : ''}`;
      return;
    }
    if (read && 'text' in read && read.missing) incomplete = `${env.place.show(abs)}: ${read.missing}`;
    const original = doc ?? toLf((kind as { text: string }).text);
    // The search runs on the masked text: a query can't learn a secret from which lines match, and
    // the line numbers still point at the right lines.
    const text = maskSecretsKeepingLines(original);
    const found = worker ? await worker.match(text, env.signal) : matchLines(re, text);
    if (found.length === 0) return;
    const allowed = env.brains ? await env.brains.pass(abs, original) : original;
    if (allowed === undefined) return;
    const lines = text.split('\n');
    const originals = original.split('\n');
    const passed = allowed === original ? originals : allowed.split('\n');
    const rel = env.place.show(abs);
    for (const i of found) {
      if (passed[i] !== originals[i]) continue;
      if (hits.length < MAX_HITS) {
        const line = lines[i].trim();
        if (countMasked(line) > countMasked(originals[i])) maskedHits++;
        const part = doc === undefined ? undefined : partOf(lines, i);
        const where = part === undefined || part === i ? '' : ` (${lines[part].replace(/^\[|\]$|^#+ /g, '')})`;
        hits.push(`${rel}:${i + 1}${where}: ${cut(line, 200)}`);
      } else {
        more++;
      }
    }
  };
  try {
    search: for (const root of roots) {
      const st = await statOrUndefined(root);
      if (!st) continue;
      if (st.isFile()) {
        // a path the model named: by its real name too (an 8.3 short name or a link)
        await searchFile(root, await mayHoldSecrets(root), !attached.includes(root));
        continue;
      }
      let files = (await brainPages(root, env))?.map((p) => p.file);
      if (!files) {
        const result = await walk(root, { maxDepth: 30, maxEntries: MAX_SEARCH_ENTRIES, ignoreBase: env.place.projectOf(root) ?? root, excludes: env.excludes, signal: env.signal });
        if (result.ignored.length > 0) ignored.push([root, { ...result, entries: [] }]);
        if (result.more > 0) incomplete = `Only the first ${MAX_SEARCH_ENTRIES} files and folders of ${env.place.show(root)} were searched: narrow the path.`;
        files = result.entries.filter((e) => !e.dir).map((e) => path.join(root, ...e.rel.split('/')));
      }
      for (const file of files) {
        if (env.signal.aborted) return stopped();
        if (hits.length + more > MAX_COUNTED_HITS) {
          incomplete = 'The search stopped there: narrow the query or the path.';
          break search;
        }
        if (Date.now() > deadline) {
          incomplete = `The search stopped after ${SEARCH_TIMEOUT_MS / 1000} seconds, before it had read every file: narrow the path.`;
          break search;
        }
        await searchFile(file);
      }
    }
  } catch (e) {
    if (env.signal.aborted) return stopped();
    if (e instanceof SlowPatternError) {
      return fail(`${e.message} Simplify it: nested repeats such as (a+)+ can run for hours on some lines. Or search for plain text (regex false).`, 'too slow');
    }
    throw e;
  } finally {
    worker?.dispose();
  }
  if (env.signal.aborted) return stopped();
  const total = hits.length + more;
  const many = incomplete !== '' && total > MAX_COUNTED_HITS;
  const counted = many ? `over ${MAX_COUNTED_HITS} hits` : plural(total, 'hit');
  let content = hits.length ? hits.join('\n') : `No matches for "${args.query}".`;
  if (total === 0 && everywhere && env.focus.roots.length > 0 && env.brains?.brains.some((b) => !env.focus.containsLexically(b.dir))) content += '\n[The user\'s brains weren\'t searched: that takes the path "brains".]';
  if (total === 0 && documents.length > 0) content += `\n[PDF and Office files are only searched when the path names them: ${few(documents, 5)}.]`;
  if (total === 0) {
    const names = await Promise.all(ignored.map(async ([root, found]) => ((await env.brains?.visible(root, found, env.signal)) ?? found).ignored.map((e) => `${env.place.show(path.join(root, ...e.rel.split('/')))}${e.dir ? '/' : ''}`)));
    if (names.flat().length > 0) content += `\n[Git ignores these, so they are only searched when the path names them: ${few(names.flat(), MAX_IGNORED)}.]`;
  }
  if (more) content += `\n[${MAX_HITS} of ${counted} shown. ${incomplete || 'Narrow the query or the path.'}]`;
  else if (incomplete) content += `\n[${incomplete}]`;
  if (skippedLarge) content += `\n[${plural(skippedLarge, 'file')} over 1 MB ${skippedLarge === 1 ? 'was' : 'were'} not searched.]`;
  if (skippedSensitive) content += `\n[${plural(skippedSensitive, 'file')} that may hold secrets ${skippedSensitive === 1 ? 'was' : 'were'} not searched.]`;
  if (maskedHits) content += `\n[${plural(maskedHits, 'secret value')} masked.]`;
  return { content, state: 'done', meta: `${total === 0 ? 'no matches' : counted}${incomplete && !many ? ' · incomplete' : ''}`, masked: maskedHits };
}

async function askUserTool(args: ToolArgs['ask_user'], env: ToolEnv): Promise<ToolOutcome> {
  const d = await env.ask({ type: 'question', question: args.question, options: args.options, recommended: args.recommended });
  if (d.choice === 'stop') return stopped();
  const answer = d.text ?? '';
  return { content: `The user answered: ${answer}`, state: 'done', meta: maskedLine(answer, 40), details: `${args.question}\n→ ${answer}` };
}

/**
 * read_skill: the full text of a skill, or one file of its folder. Read only. A file must stay
 * inside the skill folder, be text, at most 64 KB, and not hold secrets by its name; it is masked
 * like any other file the model reads, and a script is shown, never run.
 */
async function readSkillTool(args: ToolArgs['read_skill'], env: ToolEnv): Promise<ToolOutcome> {
  const skill = env.skills.find((s) => s.name === args.name);
  if (!skill) return fail(`No skill called "${args.name}". Skills: ${env.skills.map((s) => s.name).join(', ') || 'none'}.`, 'not found');
  // the folder can change during a turn, so it is checked again
  const now = await loadSkill(skill.dir, skill.name).catch(() => ({ problem: "SKILL.md can't be read" }));
  if ('problem' in now) return fail(`The skill ${skill.name} can't be used any more: ${now.problem}.`, 'not found');
  if (!args.path) {
    const text = await readFile(path.join(skill.dir, 'SKILL.md'), 'utf8');
    const parsed = parseSkill(text);
    return { content: bodyForModel('body' in parsed ? parsed.body : text), state: 'done', meta: skill.name };
  }
  const problem = pathProblem(args.path);
  if (problem) return fail(problem, 'not allowed');
  const target = path.resolve(skill.dir, args.path);
  if (!isInside(target, skill.dir)) return fail(`${args.path} is not a file of the skill ${skill.name}.`, 'not found');
  // the real place on disk must still be inside the skill: a link out of it is refused
  const real = realPathOrUndefined(target);
  const root = realpathSync.native(skill.dir);
  if (!real || !isInside(real, root)) return fail(`${args.path} is not a file of the skill ${skill.name}.`, 'not found');
  const st = await statOrUndefined(real);
  if (!st || !st.isFile()) return fail(`${args.path} is not a file.`, 'not found');
  if (isSensitiveFile(real)) return fail(`${args.path} may hold secrets, so it isn't sent.`, 'not shared');
  if (st.size > MAX_FILE) return fail(`${args.path} is larger than 64 KB.`, 'too large');
  const buf = await readFile(real);
  if (isBinaryBuffer(buf)) return fail(`${args.path} is a binary file.`, 'binary');
  const masked = maskSecrets(toLf(buf.toString('utf8')));
  return { content: escapeTags(masked.text), state: 'done', meta: args.path, masked: masked.count };
}

/** Where the row says a link is, before it is read: its host and path. */
function linkAddressTitle(url: string | undefined): string {
  if (!url) return 'the link in this chat';
  try {
    const u = new URL(url);
    return cut(`${u.host}${u.pathname}`, 70);
  } catch {
    return cut(url, 70);
  }
}

/** The row's title once the link is read: what it turned out to be, and its title. */
function readTitle(loaded: LoadedLink): string {
  return loaded.kind === 'api' ? `Read API ${cut(loaded.api.title, 70)}` : `Read page ${pageTitle(loaded.page)}`;
}

const addressOf = (loaded: LoadedLink): string => (loaded.kind === 'api' ? loaded.api.link : loaded.page.link);

/**
 * True for an address that the user wrote, or that stands on something read from a link in this chat. "Allow for this chat"
 * is for those. One that the model puts together can carry words of the project to the host, so it asks each time.
 */
function isGiven(address: string, env: ToolEnv): boolean {
  const read = [...env.links.values()].map((l) => (l.kind === 'api' ? JSON.stringify(l.api.doc) : l.page.text));
  return [...env.written, ...read].some((text) => linksIn(text).includes(address));
}

/**
 * Reads a link, once per chat. A host the settings don't allow asks first, once for each new host.
 * The answer depends on what the link holds: an API description (operation, schema, filter), or a
 * web page or text document (part, section, find). With none of those, the overview comes first.
 */
async function readLinkTool(args: ToolArgs['read_link'], env: ToolEnv): Promise<ToolOutcome> {
  let address = args.url?.trim();
  if (!address) {
    const known = [...env.links.values()];
    if (known.length === 1) address = addressOf(known[0]);
    else if (known.length === 0) return fail('Give the link to read: the address that starts with http:// or https://.', 'no link');
    else return fail(`Several links are read in this chat: ${known.map(addressOf).join(', ')}. Give the link to use.`, 'no link');
  }
  let link: URL;
  try {
    link = pageAddress(new URL(address)); // another #part is the same page
  } catch {
    return fail(`"${address}" isn't a link.`, 'not a link');
  }
  if (link.protocol !== 'http:' && link.protocol !== 'https:') return fail(`Only http and https links can be read, not ${link.protocol}`, 'not a link');
  // refused before the question: a public address over plain http would be blocked by the guard anyway
  if (classifyHost(link.hostname) === 'remote' && link.protocol !== 'https:') {
    return fail(`${link.host} is a public address, and public addresses need https. Give the https link.`, 'not read');
  }

  let loaded = env.links.get(link.href);
  if (!loaded) {
    if (env.links.size >= MAX_LINKS_PER_CHAT) {
      return fail(`This chat already has ${MAX_LINKS_PER_CHAT} links read. Start a New chat to read another.`, 'limit');
    }
    const given = isGiven(link.href, env);
    if (!isAllowlisted(link, env.allowedHosts) && !(given && env.chatHosts.has(link.host))) {
      const d = await env.ask({ type: 'network', url: link.href, host: link.host, kind: classifyHost(link.hostname), given });
      if (d.choice === 'stop') return stopped();
      if (d.choice === 'deny') return { content: `The user didn't allow reading ${link.href}.`, state: 'rejected', meta: 'not read' };
      if (d.choice === 'chat') env.chatHosts.add(link.host);
    }
    // the link's host is allowed for this one read, and redirects stay on it
    const got = await readLink(createGuardedFetch(() => [...env.allowedHosts, ...env.chatHosts, link.host]), link, env.signal);
    if (!got.ok) return got.stopped ? stopped() : fail(got.error, 'not read');
    const classified = classifyLink(got.text, got.contentType, link, got.bytes);
    if (!classified.ok) return fail(classified.error, 'not read');
    loaded = classified.loaded;
    env.links.set(link.href, loaded);
  }
  env.update({ title: readTitle(loaded) });
  return loaded.kind === 'api' ? apiAnswer(loaded.api, args) : pageAnswer(loaded.page, args);
}

function apiAnswer(api: LoadedApi, args: ToolArgs['read_link']): ToolOutcome {
  const op = args.operation?.trim();
  const schema = args.schema?.trim();
  let text: string;
  let meta: string;
  if (op) {
    const found = findOperation(api, op);
    if ('problem' in found) return fail(found.problem, 'not found');
    text = operationText(api, found.op);
    meta = `${found.op.method} ${found.op.path}`;
  } else if (schema) {
    const name = findSchema(api, schema);
    if (name === undefined) return fail(schemaProblem(api, schema), 'not found');
    text = schemaText(api, name);
    meta = `schema ${name}`;
  } else {
    text = outlineText(api, args.filter?.trim() || undefined);
    meta = `${api.format} · ${api.operations.length} operations`;
  }
  const pageArgs = args.part !== undefined || args.section?.trim() || args.find?.trim();
  const note = pageArgs ? 'part, section and find work on web pages; for an API description use operation, schema or filter.\n\n' : '';
  const masked = maskSecrets(note + text);
  return { content: masked.text, state: 'done', meta, details: masked.text, masked: masked.count || undefined };
}

function pageAnswer(page: LoadedPage, args: ToolArgs['read_link']): ToolOutcome {
  const section = args.section?.trim();
  const find = args.find?.trim();
  const apiArgs = args.operation?.trim() || args.schema?.trim() || args.filter?.trim();
  const note = apiArgs ? 'operation, schema and filter work on API descriptions; for a web page use part, section or find.\n\n' : '';
  let text: string;
  let meta: string;
  if (section) {
    const got = pageSection(page, section);
    if ('problem' in got) return fail(got.problem, 'not found');
    text = got.text;
    meta = `section ${cut(section, 40)}`;
  } else if (find) {
    const got = pageFind(page, find);
    if ('problem' in got) return fail(got.problem, 'not found');
    text = got.text;
    meta = `find "${cut(find, 40)}"`;
  } else if (args.part !== undefined) {
    const got = pagePart(page, args.part);
    if ('problem' in got) return fail(got.problem, 'not found');
    text = got.text;
    meta = `part ${args.part} of ${got.parts}`;
  } else {
    const parts = partCount(page);
    const first = pagePart(page, 1);
    text = `${pageOverview(page)}\n\n${'problem' in first ? first.problem : first.text}`;
    meta = `${parts} ${parts === 1 ? 'part' : 'parts'} · ${page.chars} characters`;
  }
  const masked = maskSecrets(note + text).text;
  // the page text was masked when it was read, so the row counts the masked values in this answer
  const count = masked.split(MASK).length - 1;
  return { content: masked, state: 'done', meta, details: masked, masked: count || undefined };
}

export async function executeTool(call: ValidCall, env: ToolEnv): Promise<ToolOutcome> {
  if (env.signal.aborted) return stopped();
  // the one place every tool passes, including the links read before an answer
  if (!env.trusted) return fail("This workspace isn't trusted, so AutomCode's tools are off. Trust the workspace to let it read and change files.", 'not trusted');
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
    case 'run_diag_script':
      return runDiagScriptTool(call.args, env);
    case 'check_system':
      return checkSystemTool(call.args, env);
    case 'read_link':
      return readLinkTool(call.args, env);
    case 'read_skill':
      return readSkillTool(call.args, env);
    case 'save_page':
      return savePage(call.args, env);
  }
}
