import { existsSync, realpathSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { purposeOf, type ToolArgs, type ValidCall } from '../agent/validate';
import type { ChatFolder, SavedScript } from '../diag/folder';
import { missingCommands, missingNames } from '../diag/lookup';
import { foundNothing, shortErrors, squeeze, squeezeWideTables, unshown } from '../diag/output';
import { asVerdict, rateScript, ScriptPlace, unchecked } from '../diag/rate';
import { commandsLike, commandsOf, Computer, knownComputer, parseSystem, systemCheck, systemLabel, systemText } from '../diag/system';
import { findOperation, findSchema, operationText, outlineText, schemaProblem, schemaText } from '../api/render';
import type { LoadedApi } from '../api/types';
import { HEAD_FILE, INBOX, WIKI } from '../brains/brain';
import type { BrainGate } from '../brains/gate';
import { classifyLink } from '../link/classify';
import type { LoadedLink } from '../link/classify';
import { linksIn, MAX_LINKS_PER_CHAT, pageAddress, readLink } from '../link/read';
import { pageFind, pageOverview, pagePart, pageSection, pageTitle, partCount } from '../page/page';
import type { LoadedPage } from '../page/page';
import { behindWildcard, canonical, displayPath, Focus, IS_WINDOWS, isInside, pathProblem, placeOfWord, realPathOrUndefined, samePath } from '../context/paths';
import { kindOf } from '../context/kinds';
import { isAllAttached, isAllBrains, isEverything, listed, Place, withoutLead } from '../context/place';
import { unreadIn } from '../context/scans';
import { placesAway } from '../context/share';
import { charsThatFit, weight } from '../context/tokens';
import { isBinaryBuffer, MAX_IGNORED, renderTree, startOfFile, walk, WalkResult } from '../context/tree';
import type { DocumentReader } from '../documents/reader';
import { partOf, type DocumentText } from '../documents/text';
import { type Added, CheckpointStore, readIfExists } from '../edits/checkpoints';
import { DiffSummary, summarizeDiff } from '../edits/diff';
import { applyEdits, type EditBlock, secretsAfter } from '../edits/matcher';
import { countLines, decodeText, encodeText, findMaskedLines, findPlaceholders, TextFormat, toLf } from '../edits/text';
import { isToolSetting, namelessContent, namesGit, onlyReading, workingTrees } from '../exec/git';
import { allowsReading, behindOption, besideOwn, classifyCommand, classifyDiagCommand, CommandPolicy, diagPolicyOf, isGitView, PathCheck, tokenize, Verdict, withoutCd } from '../exec/policy';
import { computerIn, connectionProblem, runThere, There, Via } from '../exec/remote';
import { plainText, programFolders, psQuoted, runCommand, RunResult, shQuoted, systemVariables } from '../exec/run';
import { classifyHost, createGuardedFetch, isAllowlisted } from '../net/guard';
import { countMasked, isSensitiveFile, MASK, maskedLine, maskSecrets, maskSecretsKeepingLines, maskTexts } from '../secrets/filter';
import { type Approval, MAX_FILE_BYTES, type ToolItem } from '../shared/protocol';
import { cut, escapeRegExp, few, plural } from '../shared/text';
import { bodyForModel, escapeTags, loadSkill, MAX_FILE, parseSkill, SkillMeta } from '../skills/skills';
import { savePage } from './learn';
import { matchLines, SlowPatternError, WorkerMatcher } from './lineMatch';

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
  /** the user switched Auto on while the card was open, and Auto needs no card for this step */
  auto?: boolean;
}

export interface ToolEnv {
  /** about a quarter of the model's context, in characters of prose (see weight): no single result may fill it */
  resultChars: number;
  /** where the chat works: what a path means, and where commands run */
  place: Place;
  /** false in an untrusted workspace: executeTool then runs nothing, whichever tool was asked for */
  trusted: boolean;
  /** the skills read_skill may read: the ones the user called in this chat */
  skills: readonly SkillMeta[];
  /** what needs no question */
  focus: Focus;
  /** the user's second brains: reading their pages needs no question either, and it says which notes the model may not have */
  brains?: BrainGate;
  /** folders the user denied since the last message: no second card about them */
  denied: string[];
  /** both are read when a step needs them: the user can switch Auto while a script is still being checked */
  readonly auto: boolean;
  readonly autoScope: 'edits' | 'editsAndSafeCommands';
  policy: CommandPolicy;
  /** AutomCode's own folder: a change in it always asks, because its instructions are there */
  home: string;
  /** Diag mode: nothing is changed. A command runs if it is on the list of classifyDiagCommand, or if the check of scripts finds that it only reads */
  readOnly: boolean;
  /** Diag mode: the chat's own folder in the cache. Scripts run there, and the tools that read may look into it */
  scratch?: ChatFolder;
  /** Diag mode: the computers whose system this chat knows, by name in small letters, this PC under ''. check_system adds to it */
  computers: Map<string, Computer>;
  /** Diag mode: the commands for this PC that the model was given, a line for each task */
  commands: string;
  /** Diag mode: the scripts that went back to the model in this chat, because of names that don't exist */
  doubted: Set<string>;
  /** Diag mode: the computers that the user said no to in this turn, in small letters */
  refused: Set<string>;
  /** what starts in place of ssh, with its first arguments: tests have a stand-in */
  ssh?: readonly string[];
  /** the links read in this chat, by address: read_link adds to it */
  links: Map<string, LoadedLink>;
  /** hosts allowed for this chat only ("Allow for this chat"); read_link adds to it */
  chatHosts: Set<string>;
  /** what the user wrote in this chat: a link in it is one the user gave */
  written: readonly string[];
  /** the files that this chat has read, changed or got: only these can be the source of a page */
  seen: readonly string[];
  /** the ones whose text the model has in front of it (context/compact.ts): only these can be written anew */
  inSight: readonly string[];
  /** the ones it has changed, as long as the change stands: the user has allowed that, so nobody is asked again if the chat may go there */
  changed: readonly string[];
  /** the hosts the settings allow */
  allowedHosts: readonly string[];
  shell: 'powershell' | 'pwsh';
  excludes: readonly string[];
  newFileEol: '\n' | '\r\n';
  signal: AbortSignal;
  checkpoints: CheckpointStore;
  hooks: HostHooks;
  /**
   * Shows a card on the tool's row and waits for the user; { choice: 'stop' } when Stop is pressed. `inAuto`: the
   * choice that answers the card when the user switches Auto on meanwhile, or undefined when Auto asks too.
   */
  ask(approval: Approval, inAuto?: () => string | undefined): Promise<Decision>;
  /** why this step needs a card or none, for the diagnostic mode */
  trace?(what: string, text: () => string): void;
  /** live changes to the tool's row */
  update(patch: Partial<ToolItem>): void;
  /** "Add to focus" on the outside-the-focus card; what is new also counts for the call that asked */
  addToFocus(path: string): Promise<Pick<ToolEnv, 'place' | 'focus'>>;
  /** keeps both versions of a change for the diff editor */
  rememberDiff(file: string, before: string, after: string): void;
  /** shows the model a picture with its next request, or says why that can't be */
  openPicture?(file: string, name: string): Promise<ToolOutcome>;
  /** reads PDF, Word, Excel and PowerPoint files */
  documents: Pick<DocumentReader, 'read'>;
  /** has the model write down a page of a PDF that is a picture. True when that page isn't unread any more; an outcome ends the call */
  readPage?(file: string, data: Buffer, page: number): Promise<boolean | ToolOutcome>;
}

export interface ToolOutcome {
  /** what the model gets */
  content: string;
  state: 'done' | 'error' | 'rejected' | 'stopped';
  meta?: string;
  details?: string;
  /** a line below the row, for what must be seen without opening it */
  notice?: string;
  masked?: number;
  /** a script that ran and found nothing */
  empty?: boolean;
  /** set when the change can be undone */
  checkpoint?: string;
  /** the turn ends after this call: the user turned down a change, or nothing is left to do */
  endTurn?: boolean;
  /** counts toward the limit of automatic correction retries */
  failed?: boolean;
  /** a script ran: by itself in Auto, or because the user pressed Run */
  ran?: 'auto' | 'asked';
}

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
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
/** The system check takes a second here. Another computer has to be reached first. */
const CHECK_TIMEOUT_MS = 30_000;
const CHECK_THERE_TIMEOUT_MS = 60_000;
/** A running command shows this much of the end of its output. */
const LIVE_CHARS = 8000;
/** A row keeps this much of the output. */
const DETAIL_CHARS = 20_000;
/** The output of a script that is kept in its file, in bytes. */
const MAX_SCRIPT_OUTPUT = 1024 * 1024;
/** The end of a command's output that is kept while it runs, in characters: far more than the model gets, because padding goes first. */
const MAX_COMMAND_OUTPUT = 512 * 1024;

export const fail = (content: string, meta = 'error'): ToolOutcome => ({ content: `Error: ${content}`, state: 'error', meta, details: content, failed: true });
export const stopped = (): ToolOutcome => ({ content: 'Stopped: the user pressed Stop.', state: 'stopped', meta: 'stopped' });

/** One line of what the model or the user typed, for a row's title. A secret in it is masked too, and first: some show only at the start of their line. */
export const titleText = (text: string): string => maskedLine(text, 80);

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

interface Resolved {
  abs: string;
  /** as the model writes it */
  rel: string;
  /** as the user sees it */
  label: string;
}

const at = (abs: string, place: Place): Resolved => ({ abs, rel: place.show(abs), label: place.label(abs) });

/** The answer names the folder, so a model that looks in the wrong one can tell. */
function missing({ abs, rel }: Resolved, { place }: ToolEnv, hint = ''): ToolOutcome {
  const inside = place.projects.some((p) => isInside(abs, p));
  const where = !inside ? `. You work in ${place.title}` : place.named ? '' : ` in ${place.name(place.main)}/`;
  return fail(`${rel} doesn't exist${place.projects.length > 0 ? where : ''}.${hint}`, 'not found');
}

/**
 * For a path that should lead to an attached file or into a brain, and doesn't. A new file can go anywhere in the project,
 * but not where a brain would be: chats would look there from then on, and no longer into the brains themselves.
 */
function aboutOthers(raw: string, { brains, place }: ToolEnv, creating: boolean): string | undefined {
  const from = withoutLead(raw);
  if (!creating && place.attached.length > 0 && /^attached[\\/]/i.test(from)) return `${raw} doesn't exist. list_files with the path "attached" shows the files the user attached.`;
  const name = /^brains[\\/]+([^\\/]*)/i.exec(from)?.[1];
  if (!brains || name === undefined) return undefined;
  const state = brains.stateOf(name);
  // the project can have a folder brains/ of its own, or the folder of a brain in it
  const own = state ? path.join('brains', name, HEAD_FILE) : 'brains';
  if (creating && (state === 'on' || place.projects.some((p) => existsSync(path.join(p, own))))) return undefined;
  if (state === 'off' || state === 'unusable') {
    const why = state === 'off' ? `is switched off, so you can't read or change it. Only the user can switch it on, by typing /brains into this chat, or for one message by writing @${name} in it.` : `can't be used right now, so you can't read or change it: ${brains.whyNot(name)}`;
    return `The brain ${name} ${why} That is no terminal command. Don't run anything and don't create a folder for it: tell the user now.`;
  }
  if (brains.brains.length === 0) return undefined;
  const all = `The brains are ${listed(brains.brains.map((b) => `brains/${b.name}`))}. brains/<name>/wiki/index.md has one line for each page.`;
  return state === 'on' || !name ? `${raw} doesn't exist. ${all}` : `There is no brain called ${name}. ${all}`;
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

/** A file the user attached: AutomCode's own copy of it, so reading it needs no question. Not what a link in there leads to. */
async function isAttached(abs: string, { place }: ToolEnv): Promise<boolean> {
  const inside = place.attached.filter((dir) => isInside(abs, dir));
  if (inside.length === 0) return false;
  const real = await canonical(abs);
  return (await Promise.all(inside.map(canonical))).some((dir) => isInside(real, dir));
}

/** The pages in a folder of a brain. In the focus it is listed and searched like any other folder. */
const brainPages = async (abs: string, env: ToolEnv): Promise<{ rel: string; file: string }[] | undefined> =>
  env.brains && !(await env.focus.contains(abs)) ? env.brains.pagesIn(abs) : undefined;

/**
 * Checks a path from the model. What isn't there is an error at once, unless the call creates it, so nobody
 * is asked about it. What is outside the focus asks first, except to read a brain or an attached file, and to change a
 * page of a brain or a file that this chat has written: such a change has a card of its own. A denied folder stays
 * denied until the user's next message.
 */
async function resolvePath(given: string, env: ToolEnv, use: 'read' | 'change' | 'create', hint?: string): Promise<Resolved | ToolOutcome> {
  const { place } = env;
  const ofBrain = env.brains?.onShare(given);
  const problem = pathProblem(given, { allowUnc: ofBrain !== undefined || place.main.startsWith('\\\\') });
  if (problem) return fail(problem);
  const raw = ofBrain ? place.show(ofBrain) : given; // from here on, it is the same as brains/<name>/...
  const meant = place.resolve(raw, use === 'create');
  const scratch = use === 'read' ? await inScratch(raw, 'abs' in meant ? meant.abs : undefined, env) : undefined;
  if (scratch) return scratch;
  const about = aboutOthers(raw, env, use === 'create');
  if ('problem' in meant) return fail(about ?? meant.problem, 'not found');
  let { abs } = meant;
  let st = await statOrUndefined(abs);
  const page = !st && use === 'read' ? env.brains?.named(abs) : undefined;
  if (page) {
    env.update({ path: page });
    abs = page;
    st = await statOrUndefined(abs);
  }
  const r = at(abs, place);
  if (!st && about) return fail(about, 'not found');
  if (!st && use !== 'create') return missing(r, env, hint);
  if (await env.focus.contains(abs)) return r;
  const isFolder = st?.isDirectory() === true;
  if (use === 'read' && (await isAttached(abs, env))) return r;
  // the card that shows the change is enough: the user has read the path and the new text there
  if (env.changed.some((f) => samePath(f, abs)) || ((use === 'read' || !isFolder) && (await env.brains?.isOpen(abs, isFolder)))) return r;
  const lost = !st && (await env.brains?.outsideWiki(abs));
  if (lost) return fail(lost, 'not in the wiki');

  const { add, deny } = place.beyond(abs, isFolder);
  const denied = env.denied.find((d) => isInside(abs, d));
  const covered = denied ?? deny;
  const all = !samePath(covered, abs);
  const short = (p: string): string => place.short(p, isFolder || !samePath(p, abs));
  if (!denied) {
    const d = await env.ask({ type: 'outside', path: r.label, full: abs, works: place.title, add: add && short(add), deny: all ? short(covered) : undefined, outsideWorkspace: !place.inWorkspace(abs) });
    if (d.choice === 'stop') return stopped();
    if (d.choice === 'once') return r;
    if (d.choice === 'add' && add) {
      Object.assign(env, await env.addToFocus(add));
      return at(abs, env.place); // with a second project, paths start with the folder's name from now on
    }
    env.denied.push(deny);
  }
  const rest = all ? `, and without the rest of ${place.show(covered).replace(/\/?$/, '/')}` : '';
  const where = place.title && ` You work in ${place.title}.`;
  return {
    content: `The user didn't allow access to ${r.rel}. Do without it${rest}, and say so if it matters.${where}`,
    state: 'rejected',
    meta: 'not allowed',
    details: denied && `You denied access to ${short(denied)} before, so AutomCode didn't ask again. Your next message ends that.`,
    failed: denied !== undefined,
  };
}

/**
 * The chat's own folder, for the tools that read. The result of a script names its output file without a
 * folder, so a bare name counts too, unless the project has a file of that name.
 */
async function inScratch(raw: string, abs: string | undefined, env: ToolEnv): Promise<Resolved | undefined> {
  if (!env.scratch) return undefined;
  const own = path.join(env.scratch.dir, raw);
  const bare = path.basename(raw) === raw && !(abs && (await statOrUndefined(abs))) && (await statOrUndefined(own)) !== undefined;
  const file = bare ? own : abs;
  if (!file || !(await env.scratch.holds(file))) return undefined;
  if (bare) env.update({ path: file });
  const rel = displayPath(file, env.scratch.dir);
  return { abs: file, rel, label: rel };
}

const isOutcome = (r: Resolved | ToolOutcome): r is ToolOutcome => 'state' in r;

/** What the model may see of a file's text, or that the file stays in the user's network. It can't change what it can't see either. */
async function seenOf(r: Resolved, text: string, { brains }: ToolEnv): Promise<string | ToolOutcome> {
  const seen = brains ? await brains.pass(r.abs, text) : text;
  if (seen !== undefined) return seen;
  return { content: `${r.rel} stays in the user's network, and you run outside it. Do without it, and say so if it matters.`, state: 'rejected', meta: 'stays in your network' };
}

/**
 * A file that may hold secrets, by the name the model used or by its real name on disk: an 8.3
 * short name such as CREDEN~1.JSO, or a link named like an ordinary file, leads to the real one.
 */
async function mayHoldSecrets(abs: string): Promise<boolean> {
  return isSensitiveFile(abs) || isSensitiveFile(await canonical(abs).catch(() => abs));
}

/**
 * Auto never changes these files by itself: the ones that may hold secrets, what can make a program start without a question,
 * such as the settings of Git and VS Code, and AutomCode's own, such as a mode's instructions.
 */
export async function alwaysAsks(abs: string, env: ToolEnv): Promise<boolean> {
  const real = await canonical(abs);
  // both of its names count from the project, which can lie below a folder such as .vscode itself, or behind a link
  const project = env.place.projectOf(abs);
  const names = [[abs, project], [real, project && (await canonical(project))]] as const;
  // a folder of PATH can be a link too, such as ~/bin to the one of the project
  const folders = programFolders(process.env);
  const off = await placesAway(folders);
  const inPath = [...folders, ...(await Promise.all(folders.filter((d) => !off.has(d)).map(canonical)))];
  return (await mayHoldSecrets(abs)) || names.some(([p, from]) => isToolSetting(p, path.relative(from ?? path.parse(p).root, p), inPath)) || isInside(real, await canonical(env.home));
}

async function statOrUndefined(p: string): Promise<Stats | undefined> {
  try {
    return await stat(p);
  } catch {
    return undefined;
  }
}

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

/** Saves an editor's unsaved changes first, with the user's OK, so nothing of theirs is lost. */
export async function settleUnsaved(r: Resolved, env: ToolEnv): Promise<ToolOutcome | undefined> {
  if (!env.hooks.isDirty?.(r.abs)) return undefined;
  const d = await env.ask({ type: 'unsaved', path: r.label });
  if (d.choice === 'stop') return stopped();
  if (d.choice !== 'save') {
    return { content: `${r.rel} has unsaved changes and the user kept them; nothing was changed.`, state: 'rejected', meta: 'not changed', endTurn: true };
  }
  if (!(await env.hooks.save?.(r.abs))) return fail(`Couldn't save the open editor of ${r.rel}.`);
  return undefined;
}

/** The text of a document isn't what is in its file, so no change of a text can be written into it. */
function onlyRead(r: Resolved, buf: Buffer): ToolOutcome | undefined {
  const { sort, label } = kindOf(buf, r.abs);
  return sort === 'document' ? fail(`${r.rel}: you can read the text of this ${label}, but not change the file. Offer the user the new text, or write it into a new text file.`, 'only read') : undefined;
}

export interface Change extends Resolved {
  /** bytes before the change; undefined for a new file */
  before: Buffer | undefined;
  beforeText: string;
  afterText: string;
  /** the edits that made it. Without them, the model wrote all of the text (write_file) */
  edits?: EditBlock[];
  format: TextFormat;
}

/** Writes the file with a checkpoint for Undo, unless it changed since it was read: then `again` says what to do. `added`: what its Undo takes out of a second file. */
export async function writeChange(c: Change, again: string, env: ToolEnv, added?: Added): Promise<ToolOutcome | { checkpoint: string }> {
  // a card can stay open for long: what the user typed or saved in the file meanwhile must not be lost
  const unsaved = await settleUnsaved(c, env);
  if (unsaved) return unsaved;
  const now = await readIfExists(c.abs);
  if (c.before ? !now?.equals(c.before) : now !== undefined) return fail(`${c.rel} changed in the meantime, so nothing was written. ${again}`, 'file changed');
  if (env.signal.aborted) return stopped(); // in Auto there was no card for Stop to answer
  const after = encodeText(c.afterText, c.format);
  await mkdir(path.dirname(c.abs), { recursive: true });
  const checkpoint = await env.checkpoints.save(c.abs, c.before, after, added);
  await writeFile(c.abs, after);
  return { checkpoint };
}

/** What a change does, for its row: "+12 −4" or "new · 3 lines". The diff editor gets both versions. `limit`: so many lines go on its card. */
export function proposeChange(c: Change, env: ToolEnv, limit?: number): DiffSummary & { meta: string } {
  const sum = summarizeDiff(c.beforeText, c.afterText, undefined, limit);
  const meta = c.before ? `+${sum.added} −${sum.removed}` : `new · ${plural(countLines(c.afterText), 'line')}`;
  env.rememberDiff(c.abs, c.beforeText, c.afterText);
  env.update({ meta, diff: true, path: c.abs });
  return { ...sum, meta };
}

/**
 * Refuses new text that would lose what it stands for, then shows the diff card when needed and
 * writes the file.
 */
async function applyChange(given: Change, env: ToolEnv): Promise<ToolOutcome> {
  const c = { ...given, afterText: (await env.brains?.mended(given.abs, given.beforeText, given.afterText)) ?? given.afterText };
  const placeholder = findPlaceholders(c.afterText, c.beforeText)[0];
  if (placeholder) {
    return fail(`Refused: "${placeholder}" stands for code that was left out, and writing it would lose that code. Write the actual code. To change only part of a file, use replace_in_file: the lines outside its search text stay as they are.`, 'placeholder');
  }
  // in Auto inside the focus there is no card, so without this check the mask would overwrite the real secret unseen
  const masked = findMaskedLines(c.afterText, c.beforeText)[0];
  if (masked) {
    // in a whole file the line can stand for one that is there. In an edit such a line has its value again, so this one is new
    const how = c.before && !c.edits ? 'Change only the other lines, with replace_in_file.' : 'Write a value of your own in the new line, or leave it out.';
    return fail(`Refused: "${masked}" contains ${MASK}, the mark for a secret value you weren't shown, and writing it would put the mark in place of the real value. ${how}`, 'masked');
  }
  const { shown, gone } = secretsAfter(c.beforeText, c.afterText, c.edits);
  if (shown) {
    return fail(`Refused: after this change, a secret value that you weren't shown would stand in ${c.rel} without its name, and so in clear text. Take its whole line, with ${MASK} in it, into the search text, and write into the new text what shall stand there instead.`, 'shows a secret');
  }
  const isNew = c.before === undefined;
  const dropped = isNew ? undefined : await env.brains?.droppedFrom(c.abs, c.beforeText, c.afterText);
  if (dropped) return fail(dropped, 'would drop lines');
  await env.brains?.pass(c.abs, c.afterText); // the chat has the new text by now, so it counts as read
  const sum = proposeChange(c, env);

  const inside = await env.focus.contains(c.abs);
  const mayInAuto = inside && !(await alwaysAsks(c.abs, env));
  env.trace?.('May this change be made without a card?', () => `${env.auto && mayInAuto ? 'Yes' : 'No'}. Auto is ${env.auto ? 'on' : 'off'}. ${mayInAuto ? 'Auto may change this file.' : inside ? 'This file always asks (alwaysAsks).' : 'The file is outside the focus.'}`);
  if (!env.auto || !mayInAuto) {
    const d = await env.ask({ type: 'edit', path: c.label, isNew, added: sum.added, removed: sum.removed, diff: sum.preview }, () => (mayInAuto ? 'apply' : undefined));
    if (d.choice === 'stop') return stopped();
    if (d.choice !== 'apply') return { content: `The user rejected the change to ${c.rel}. Nothing was changed.`, state: 'rejected', meta: 'rejected', endTurn: true };
  }

  const errorsBefore = isNew ? [] : ((await env.hooks.errors?.(c.abs, false).catch(() => [])) ?? []);
  const written = await writeChange(c, 'Read the file again and make the change in what it says now.', env);
  if ('state' in written) return written;

  let content = isNew ? `Created ${c.rel} (${plural(countLines(c.afterText), 'line')}).` : `Changed ${c.rel} (+${sum.added} −${sum.removed}).`;
  // the model may only have forgotten the line, and in Auto nobody saw a card
  if (gone > 0) content += `\n${plural(gone, 'secret value')} ${gone === 1 ? 'is' : 'are'} no longer in the file.`;
  const left = await env.brains?.missingLines(c.abs, isNew);
  if (left) content += `\n${left}`;
  if (env.hooks.errors) {
    const strip = (e: string): string => e.replace(/^line \d+: /, '');
    const errorsNow = await env.hooks.errors(c.abs, true).catch(() => []);
    const fresh = errorsNow.filter((e) => !errorsBefore.some((b) => strip(b) === strip(e))).slice(0, 20);
    // a diagnostic can quote the code it is about, a secret value included
    if (fresh.length) content += `\nErrors reported for ${c.rel} after the change:\n${maskSecrets(fresh.join('\n')).text}`;
  }
  return { content, state: 'done', meta: sum.meta, checkpoint: written.checkpoint };
}

async function replaceInFileTool(args: ToolArgs['replace_in_file'], env: ToolEnv): Promise<ToolOutcome> {
  const r = await resolvePath(args.path, env, 'change', ' Use write_file to create it.');
  if (isOutcome(r)) return r;
  const st = await statOrUndefined(r.abs);
  if (!st) return missing(r, env);
  if (!st.isFile()) return fail(`${r.rel} isn't a file.`);
  if (st.size > MAX_FILE_BYTES) return fail(`${r.rel} is too large to edit (${Math.round(st.size / 1048576)} MB).`);
  const unsaved = await settleUnsaved(r, env);
  if (unsaved) return unsaved;
  const buf = await readFile(r.abs);
  const document = onlyRead(r, buf);
  if (document) return document;
  const dec = decodeText(buf);
  if (!dec.ok) return fail(dec.reason);
  const seen = await seenOf(r, dec.text, env);
  if (typeof seen !== 'string') return seen;
  // a miss shows the lines closest to the search text, but none of a file that may hold secrets:
  // the model hasn't been shown them, and only read_file asks the user first
  const result = applyEdits(dec.text, args.edits, seen === dec.text && !(await mayHoldSecrets(r.abs)));
  if (!result.ok) {
    const which = args.edits.length > 1 ? `Edit ${result.index + 1} of ${args.edits.length}` : 'The edit';
    return fail(`${which} failed in ${r.rel}: ${result.error}\nNothing was changed. Read the file again and copy the search text exactly.`, 'no match');
  }
  if (result.text === dec.text) return fail(`The edits leave ${r.rel} unchanged.`, 'no change');
  return applyChange({ ...r, before: buf, beforeText: dec.text, afterText: result.text, edits: args.edits, format: dec }, env);
}

async function writeFileTool(args: ToolArgs['write_file'], env: ToolEnv): Promise<ToolOutcome> {
  const r = await resolvePath(args.path, env, 'create');
  if (isOutcome(r)) return r;
  const st = await statOrUndefined(r.abs);
  if (st && !st.isFile()) return fail(`${r.rel} is a folder.`);
  let afterText = toLf(args.content);
  if (!st) {
    env.update({ title: `Create ${r.label}` });
    return applyChange({ ...r, before: undefined, beforeText: '', afterText, format: { eol: env.newFileEol, bom: false } }, env);
  }
  env.update({ title: `Rewrite ${r.label}` });
  const unsaved = await settleUnsaved(r, env);
  if (unsaved) return unsaved;
  const buf = await readFile(r.abs);
  const document = onlyRead(r, buf);
  if (document) return document;
  const dec = decodeText(buf);
  if (!dec.ok) return fail(dec.reason);
  const seen = await seenOf(r, dec.text, env);
  if (typeof seen !== 'string') return seen;
  if (seen !== dec.text) return fail(`Refused: some lines of ${r.rel} stay in the user's network, and a new text for the whole file would lose them. Change the other lines with replace_in_file.`, 'not all shown');
  if (dec.text.endsWith('\n') && afterText !== '' && !afterText.endsWith('\n')) afterText += '\n';
  if (afterText === dec.text) return { content: `${r.rel} already has exactly this content.`, state: 'done', meta: 'no change' };
  // models take a file that no list shows for missing, or they have read it long ago and write what they still remember
  if (st.size > 0 && !env.inSight.some((f) => samePath(f, r.abs))) {
    return fail(`${r.rel} exists already, and you don't have its text in front of you. Nothing was changed. Read it with read_file first. Then change it with replace_in_file, or write all of it again with what has to stay.`, 'not read yet');
  }
  return applyChange({ ...r, before: buf, beforeText: dec.text, afterText, format: dec }, env);
}

async function deleteFileTool(args: ToolArgs['delete_file'], env: ToolEnv): Promise<ToolOutcome> {
  const r = await resolvePath(args.path, env, 'change');
  if (isOutcome(r)) return r;
  const st = await statOrUndefined(r.abs);
  if (!st) return missing(r, env);
  if (!st.isFile()) return fail(`${r.rel} is a folder; AutomCode only deletes files.`);
  const buf = await readFile(r.abs);
  const text = isBinaryBuffer(buf) ? '' : toLf(buf.toString('utf8'));
  const seen = await seenOf(r, text, env);
  if (typeof seen !== 'string') return seen;
  const lines = countLines(text);
  const own = (await env.focus.contains(r.abs)) && !(await alwaysAsks(r.abs, env));
  const mayInAuto = (): boolean => own && !env.hooks.isDirty?.(r.abs);
  if (!env.auto || !mayInAuto()) {
    const d = await env.ask({ type: 'delete', path: r.label, lines }, () => (mayInAuto() ? 'delete' : undefined));
    if (d.choice === 'stop') return stopped();
    if (d.choice !== 'delete') return { content: `The user kept ${r.rel}; it wasn't deleted.`, state: 'rejected', meta: 'kept', endTurn: true };
  }
  // read again after the card: Undo brings back what was deleted, not what the file held before
  const last = await readIfExists(r.abs);
  if (!last) return fail(`${r.rel} doesn't exist any more.`, 'not found');
  if (env.signal.aborted) return stopped();
  const checkpoint = await env.checkpoints.save(r.abs, last, undefined);
  await unlink(r.abs);
  return { content: `Deleted ${r.rel}.`, state: 'done', meta: 'deleted', checkpoint };
}

/** Where a command runs: the folder the model names, else the chat's project. */
async function commandFolder(folder: string | undefined, env: ToolEnv): Promise<string | ToolOutcome> {
  const { place } = env;
  if (folder === undefined || isEverything(folder)) return place.main;
  // a project needs no question, also when only a part of it is pinned: build and test commands start at its root
  const meant = place.resolve(folder);
  if ('abs' in meant && place.projects.some((p) => samePath(p, meant.abs))) return meant.abs;
  const r = await resolvePath(folder, env, 'change');
  return isOutcome(r) ? r : r.abs;
}

/** Where a command or a script runs, for the check of it. In a `foreign` folder it asks anyway, and Git doesn't start before the answer. */
function placeOf(text: string, cwd: string, foreign: boolean, env: ToolEnv) {
  const guards = (p: string, real?: string): boolean => env.brains?.guards(p, real) === true;
  const trees = once(workingTrees);
  const git = env.brains !== undefined && namesGit(text);
  return {
    base: cwd,
    inside: (p: string): boolean => env.focus.containsLexically(p),
    realPath: once(realPathOrUndefined),
    namelessContent: foreign ? undefined : namelessContent,
    guards(p: string, real?: string): boolean {
      const shown = git && real !== undefined ? trees(real) : [];
      // all are asked: for a model inside, that is noted
      return [guards(p, real), ...shown.map((tree) => guards(tree))].includes(true);
    },
  } satisfies ScriptPlace & PathCheck;
}

/** Remembers each answer. In a line with a hundred wildcards, each one leads to the same links, and looking them up again took seconds. */
function once<T>(look: (p: string) => T): (p: string) => T {
  const found = new Map<string, T>();
  return (p) => {
    if (!found.has(p)) found.set(p, look(p));
    return found.get(p) as T;
  };
}

/** What a text names that can be on a server, whatever stands around it: the drives of Windows, and elsewhere every folder. The checks go by the name of a network path. */
const farPlaces = (text: string): string[] =>
  IS_WINDOWS ? (text.match(/(?<![\w$])[a-z]:(?![\w:])/gi) ?? []).map((drive) => `${drive}\\`) : tokenize(text).flatMap((t) => /(?:^|=)(\/.*)/.exec(t)?.[1] ?? []);

async function runCommandTool(args: ToolArgs['run_command'], env: ToolEnv): Promise<ToolOutcome> {
  const cwd = await commandFolder(args.folder, env);
  if (typeof cwd !== 'string') return cwd;
  const { place } = env;
  if (!(await statOrUndefined(cwd))?.isDirectory()) return fail(`${place.show(cwd)} isn't a folder, so the command didn't run.`, 'not found');
  const written = args.command;
  args = { ...args, command: withoutCd(written, cwd) };
  const temporary = place.projects.length === 0 && samePath(cwd, place.main);
  // VS Code's trust is for the workspace. Elsewhere, even git status can start a program that the folder's own settings name
  const foreign = !temporary && !place.inWorkspace(cwd);
  const folder = temporary ? "this chat's temporary folder" : foreign ? cwd : place.name(cwd);
  const where = placeOf(args.command, cwd, foreign, env);
  const words = tokenize(args.command).map(behindOption);
  const named = words.map((t) => placeOfWord(t, cwd));
  // a command can print a note in more ways than one, such as git diff, so what counts is where it can look
  const places = [cwd, ...env.focus.roots, ...named];
  const far = farPlaces(args.command);
  const off = await placesAway([...places, ...far]);
  const lost = [...named, ...far].find((p) => off.has(p));
  let verdict: Verdict;
  if (lost) verdict = { safe: false, reason: `Needs your OK: ${lost} can't be reached.` };
  else verdict = env.readOnly ? classifyDiagCommand(args.command, where, diagPolicyOf(env.policy)) : classifyCommand(args.command, env.policy, where);
  if (env.readOnly) {
    // models often send a pipe here, so what only reads goes the way of a script. The rest is refused without a card
    if (!verdict.safe) return runDiagScriptTool({ purpose: args.purpose ?? purposeOf(args.command), script: args.command }, env, { verdict, cwd, folder, foreign });
  } else if (!lost && !verdict.safe && env.denied.length === 0 && allowsReading(env.policy)) {
    // it can still be several commands that only read, or one that only the check of scripts knows
    const left = besideOwn(args.command, env.policy, where);
    if (left !== '') {
      env.update({ meta: 'checking…' });
      const rating = await rateScript(left ?? args.command, { ...where, policy: env.policy }, { shell: env.shell, signal: env.signal });
      if (env.signal.aborted) return stopped();
      // the shell would refuse it too, so there is nothing to ask the user: the model corrects it
      if (rating.broken) return { ...fail(`Nothing ran: the command has a syntax error. ${rating.problem}`, 'syntax error'), details: `${rating.problem}\n\n${args.command}` };
      verdict = asVerdict(rating, verdict);
    }
    // it runs as the user's own command does alone, with the whole environment
    if (left === '' || (left && verdict.safe)) verdict = { safe: true, reason: 'Safe: your own list has it.' };
  }
  if (foreign && verdict.safe) verdict = { ...verdict, safe: false, reason: 'Needs your OK: the folder is outside the workspace.' };
  // a wildcard also finds links, and they lead somewhere else
  const linked = words.filter((_w, i) => !off.has(named[i])).flatMap((w) => behindWildcard(w, cwd)).map((w) => placeOfWord(w, cwd));
  const guarded = [...new Set([...places, ...linked])].filter((p) => where.guards(p, off.has(p) ? undefined : where.realPath(p)));
  if (guarded.length > 0) verdict = { ...verdict, safe: false, reason: `${verdict.safe ? 'Needs your OK: it' : `${verdict.reason} It`} can print notes that stay in your network, and the model runs outside it.` };
  const mayInAuto = (): boolean => env.autoScope === 'editsAndSafeCommands' && verdict.safe;
  env.trace?.('May this command run without a card?', () => `${env.auto && mayInAuto() ? 'Yes' : 'No'}. Auto is ${env.auto ? 'on' : 'off'}, automcode.auto.scope is ${env.autoScope}. ${verdict.reason}`);
  // the title is one masked line of what the model wrote, cut when it is long, and with the answer the card is gone: then the
  // opened row shows what ran
  const all = titleText(written) === written ? undefined : args.command;
  const inRow = (text: string): string => (all === undefined ? text : withOutput(all, text));
  if (!env.auto || !mayInAuto()) {
    // not masked: the user approves what runs, and a part that looks like a secret could be the harmful one
    const { command } = args;
    const purpose = args.purpose && maskSecrets(args.purpose).text;
    const d = await env.ask({ type: 'command', purpose, command, cwd: folder, reason: verdict.reason }, () => (mayInAuto() ? 'run' : undefined));
    if (d.choice === 'stop') return stopped();
    if (d.choice !== 'run') return { content: "The user didn't run this command.", state: 'rejected', meta: 'not run', details: all, endTurn: true };
  }
  const live = liveOutput(env, inRow);
  const reads = !lost && (verdict.reads || isGitView(args.command, where));
  env.update({ meta: 'running…' });
  const res = await runCommand(args.command, {
    cwd,
    shell: env.shell,
    timeoutMs: COMMAND_TIMEOUT_MS,
    signal: env.signal,
    maxChars: MAX_COMMAND_OUTPUT,
    readable: true,
    env: reads ? await onlyReading(env.home) : undefined,
    onOutput: live.add,
  });
  live.end();
  if (res.error) return fail(res.error);
  // masked first, then cut to the result budget: the model gets the end, and no secret half-masked
  const masked = maskSecrets(squeezeWideTables(res.output.trimEnd()));
  const room = charsThatFit(masked.text, env.resultChars, true);
  const output = masked.text.slice(masked.text.length - room) || '(no output)';
  const details = inRow(masked.text.slice(-DETAIL_CHARS) || '(no output)');
  const note = res.truncated || masked.text.length > room ? ' (only the end of the output is shown)' : '';
  const held = reads && /Binary files .+ differ$|\| +Bin \d+ -> \d+ bytes$|^-\t-\t/m.test(output) ? `\n${HELD_BACK}` : '';
  if (res.stopped) return { content: `Stopped by the user. Output so far:\n${output}`, state: 'stopped', meta: 'stopped', details, masked: masked.count };
  if (res.timedOut) {
    return { content: `The command didn't finish within ${COMMAND_TIMEOUT_MS / 60000} minutes and was stopped. Output so far${note}:\n${output}`, state: 'error', meta: 'timed out', details, masked: masked.count };
  }
  return { content: `Exit code ${res.exitCode ?? 'unknown'}${note}\n${output}${held}`, state: 'done', meta: `exit ${res.exitCode ?? '?'}`, details, masked: masked.count };
}

/** For the model, which would tell the user that .env is a binary file. */
const HELD_BACK = '[A file that may hold secrets counts as binary here. read_file asks the user before it shows one.]';

/** Shows the end of a running command's output on its row, four times a second at most. */
function liveOutput(env: ToolEnv, details: (output: string) => string): { add(text: string): void; end(): void } {
  let live = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = (): void => {
    timer = undefined;
    // masked first, then cut: of a secret cut in two, the second half would show
    env.update({ details: details(maskSecrets(plainText(live)).text.slice(-LIVE_CHARS)) });
  };
  return {
    add: (text) => {
      live = (live + text).slice(-8 * LIVE_CHARS);
      timer ??= setTimeout(flush, 250);
    },
    end: () => clearTimeout(timer),
  };
}

/**
 * For the model. PowerShell says nothing when a script filters by a property that doesn't exist, and models
 * invent some. Those of this PC were looked up before; of another computer nothing is known.
 */
const noOutput = (there: boolean): string =>
  `(no output: nothing matched${there ? ", or the script filters by a property that doesn't exist. Format-List * on one object shows the real ones" : ''})`;

/** For the model: an output without the values would be filled with made-up ones. */
const objectShown = (name: string): string =>
  `\n[The output shows objects such as ${name} in place of values. Don't guess the values: read them in the script with a calculated column, as in @{n='DNS';e={$_.DNSServer.ServerAddresses}}.]`;

/** The start of a long output, up to the end of a line, and a note about the rest. */
function startOf(text: string, maxChars: number, rest: (nextLine: number) => string): string {
  if (text.length <= maxChars) return text || '(no output)';
  const end = text.lastIndexOf('\n', maxChars);
  const shown = text.slice(0, end > 0 ? end : maxChars);
  const lines = countLines(shown);
  return `${shown}\n[Not complete: only lines 1-${lines} of ${countLines(text)} are shown. ${rest(lines + 1)}]`;
}

/** A script and what it printed, for its row. */
const withOutput = (script: string, output: string, title = 'Output'): string => `${script}\n\n── ${title} ──\n${output}`;

interface ScriptRun {
  /** another computer; without it, the script runs on this PC */
  there?: There;
  /** a PowerShell script, else one for sh */
  windows: boolean;
  /** where it starts on this PC */
  cwd: string;
  timeoutMs: number;
  /** nobody approved it */
  alone?: boolean;
  /** the check found that it only reads */
  reads?: boolean;
}

/**
 * Runs a saved script as the user, on this PC or on another computer, and keeps its output next to it. The
 * output is masked first and cut later: no secret ends up half-masked in the file or in the result.
 */
async function runScript(script: string, saved: SavedScript, { there, windows, cwd, timeoutMs, alone, reads }: ScriptRun, scratch: ChatFolder, env: ToolEnv): Promise<{ res: RunResult; text: string; masked: number; empty: boolean }> {
  const live = liveOutput(env, (output) => withOutput(script, output));
  const variables = alone ? systemVariables() : undefined;
  const opts = { cwd, shell: env.shell, timeoutMs, signal: env.signal, maxChars: MAX_SCRIPT_OUTPUT, onOutput: live.add };
  const res = there
    ? await runThere(there, { script, file: saved.file, windows }, opts, env.ssh)
    : // Write-Host prints at once, while PowerShell holds a table back to measure its columns: without 6>&1,
      // which puts both into one stream, the headings would come before all tables.
      await runCommand(IS_WINDOWS ? `& ${psQuoted(saved.file)} 6>&1` : `sh ${shQuoted(saved.file)}`, { ...opts, readable: true, env: reads ? await onlyReading(env.home, variables) : variables });
  live.end();
  const printed = squeeze(res.output.trimEnd());
  const masked = maskSecrets(windows ? shortErrors(printed) : printed);
  if (!res.error) {
    const bytes = Buffer.from(masked.text, 'utf8');
    await scratch.create(); // the script may have removed it
    await writeFile(saved.output, bytes.length > MAX_SCRIPT_OUTPUT ? bytes.subarray(0, MAX_SCRIPT_OUTPUT) : bytes, { mode: 0o600 });
  }
  return { res, text: masked.text, masked: masked.count, empty: foundNothing(printed) };
}

/** What Diag can still do for a computer that it can't reach. */
const byHand = (name: string): string =>
  `Write one read-only script for it in a code block that starts with the line "# Remote: ${name}", and ask the user to run it there and paste the output back. If you don't know which system it runs, ask that first.`;

/**
 * check_system: which system a computer runs, once per chat (ARCHITECTURE.md, section 11). The right commands
 * depend on it, so Diag starts with this PC, and a script for another computer waits for the check. Another
 * computer is contacted only after the user has chosen how, on a card.
 */
async function checkSystemTool({ computer }: ToolArgs['check_system'], env: ToolEnv): Promise<ToolOutcome> {
  const { scratch } = env;
  if (!scratch) return fail('Only Diag mode checks a system.', 'not in this mode');
  const at = computerIn(computer);
  if ('problem' in at) return fail(at.problem, 'not a name');
  const { name } = at;
  const known = knownComputer(env.computers, name);
  if (known) return { content: systemText(known), state: 'done', meta: systemLabel(known.system) };

  let there: There | undefined;
  if (name) {
    // PowerShell remoting signs in as the Windows user, so it can't take another one
    const ways: Via[] = IS_WINDOWS && !name.includes('@') ? ['ssh', 'winrm'] : ['ssh'];
    // a no counts for the whole turn: small models ask for the same computer again and again
    const d = env.refused.has(name.toLowerCase()) ? { choice: 'deny' } : await env.ask({ type: 'connect', computer: name, ways });
    if (d.choice === 'stop') return stopped();
    const via = ways.find((w) => w === d.choice);
    if (!via) {
      env.refused.add(name.toLowerCase());
      return { content: `The user didn't allow a connection to ${name}. To examine this PC, leave computer out. For ${name}: ${byHand(name)}`, state: 'rejected', meta: 'not connected' };
    }
    there = { name, via };
  }
  env.update({ meta: there ? 'connecting…' : 'checking…' });
  const timeoutMs = there ? CHECK_THERE_TIMEOUT_MS : CHECK_TIMEOUT_MS;
  let details = '';
  // over SSH nothing is known yet: a Windows computer has no sh, so PowerShell is the second try
  for (const windows of !there ? [IS_WINDOWS] : there.via === 'ssh' ? [false, true] : [true]) {
    const script = systemCheck(windows);
    const saved = await scratch.saveCheck(name ?? 'this PC', script, windows);
    env.update({ path: saved.file });
    const { res, text } = await runScript(script, saved, { there, windows, cwd: scratch.dir, timeoutMs, alone: true }, scratch, env);
    details = withOutput(script, text || '(no output)');
    if (res.stopped) return { ...stopped(), details };
    const problem = res.timedOut ? `It didn't answer within ${timeoutMs / 1000} seconds.` : there ? connectionProblem(there, res) : res.error;
    if (problem) {
      const why = name ? `AutomCode couldn't connect to ${name}. ${problem}` : problem;
      return { ...fail(name ? `${why} ${byHand(name)}` : why, name ? 'not connected' : 'error'), details: `${why}\n\n${details}` };
    }
    const system = parseSystem(res.output);
    if (system) {
      const found: Computer = { there, system };
      env.computers.set((name ?? '').toLowerCase(), found);
      return { content: systemText(found), state: 'done', meta: systemLabel(system), details };
    }
  }
  return { ...fail(`The check couldn't tell which system ${name ?? 'this PC'} runs.${name ? ` ${byHand(name)}` : ''}`, 'unknown system'), details };
}

/** A call of run_command that isn't on Diag's list of commands. */
interface OtherCommand {
  /** says why it isn't */
  verdict: Verdict;
  /** the folder it runs in, and its name for the card */
  cwd: string;
  folder: string;
  /** that is outside the workspace, where every command asks */
  foreign: boolean;
}

/**
 * run_diag_script: a script that examines a computer (ARCHITECTURE.md, section 11), this PC unless it names
 * another one. It is rated first. In Auto a script that only reads runs by itself on this PC; every other
 * one waits for the user, who sees all of it. What runs is a file with exactly the rated text; a script the
 * user turned down leaves none. A `command` runs here too, in its own folder, but only if it reads and
 * nothing else.
 */
async function runDiagScriptTool({ purpose, script, computer }: ToolArgs['run_diag_script'], env: ToolEnv, command?: OtherCommand): Promise<ToolOutcome> {
  const { scratch } = env;
  if (!scratch) return fail('Scripts only run in Diag mode.', 'not in this mode');
  env.update({ meta: 'checking…', details: script });
  const at = computerIn(computer);
  if ('problem' in at) return { ...fail(at.problem, 'not a name'), details: script };
  const target = at.name ? knownComputer(env.computers, at.name) : undefined;
  if (at.name && !target) {
    // the script was written without knowing the system, so it waits: the model gets the commands that fit
    env.update({ title: `System check: ${at.name}`, details: undefined });
    const check = await checkSystemTool({ computer: at.name }, env);
    return check.state === 'done' ? { ...check, content: `Your script didn't run yet, because the system had to be checked first. ${check.content}` } : check;
  }
  const there = target?.there;
  const windows = target ? target.system.family === 'windows' : IS_WINDOWS;
  const cwd = command?.cwd ?? scratch.dir;
  // nothing is known about the files of another computer, so a path there is judged by its name alone
  const paths: ScriptPlace = there
    ? { base: windows ? 'C:\\' : '/', realPath: () => undefined, windows }
    : {
        ...placeOf(script, cwd, command?.foreign === true, env),
        inside: (p) => env.focus.containsLexically(p) || isInside(p, scratch.dir),
        // a command belongs to the project. A script looks at the whole PC, and so does a command without a project
        everywhere: !command || env.place.projects.length === 0,
        policy: diagPolicyOf(env.policy),
      };
  const how = { shell: env.shell, signal: env.signal };
  const [away] = there ? [] : await placesAway(farPlaces(script));
  const rating = away ? unchecked(`${away} can't be reached.`) : await rateScript(script, paths, how);
  if (env.signal.aborted) return { ...stopped(), details: script };
  if (command && rating.verdict !== 'readonly') {
    const why = asVerdict(rating, command.verdict).reason.replace(/^Needs your OK: /, '');
    return fail(`In Diag, run_command only runs read-only commands. This one isn't allowed: ${why} For a check that only reads, use run_diag_script.`, 'not in Diag');
  }
  // PowerShell would refuse it too, so there is nothing to ask the user: the model corrects it
  if (rating.broken) {
    const like = commandsLike(script, commandsOf(target, env.commands));
    const how = like ? ` These commands work, so take the one that fits as it is:\n${like}` : '';
    return { ...fail(`Nothing ran: the script has a syntax error. ${rating.problem} Correct it and call run_diag_script again.${how}`, 'syntax error'), details: `${rating.problem}\n\n${script}` };
  }
  // the same for names that this PC doesn't have; those of another computer aren't known here
  const back = (why: string, meta: string): ToolOutcome => ({ ...fail(`Nothing ran. ${why} Correct the script and call run_diag_script again.`, meta), details: `${why}\n\n${script}` });
  const missing = there ? [] : await missingCommands(rating.unfamiliar ?? [], how);
  if (missing.length > 0) {
    return back(missing.map((m) => `This PC has no command ${m.name}.${m.similar.length ? ` It has ${m.similar.join(', ')}.` : ''}`).join(' '), 'unknown command');
  }
  // the same for parameters, variables and properties. PowerShell shows a variable or a property that doesn't exist
  // as empty, and calculates with it as 0. A script comes back once: when the model sends the same one again, it
  // runs, because the names could be right after all
  if (rating.verdict === 'readonly' && !env.doubted.has(script)) {
    const unset = (rating.unset ?? []).map((v) => (/^_\w/.test(v) ? `$${v} is empty: a dot is missing in $_.${v.slice(1)}.` : `The script reads $${v}, but never sets it.`));
    const gaps = (there ? [] : await missingNames(script, how)).map(({ command, names, known }) =>
      command
        ? `${command} has no parameter ${names.join(', ')}. It has ${known.join(', ')}.`
        : `The script reads ${names.join(', ')}, which these objects don't have. They have ${known.join(', ')}.`,
    );
    if (unset.length + gaps.length > 0) {
      env.doubted.add(script);
      return back([...unset, ...gaps].join(' '), 'unknown name');
    }
  }
  if (env.signal.aborted) return { ...stopped(), details: script };
  const { outside = [] } = rating;
  // without a path, a command looks at the folder it runs in, or where that leads
  const notes = paths.guards?.(cwd, paths.realPath(cwd)) === true;
  // after a Deny too: a script can reach that folder in more ways than the check of it sees
  const asks = there !== undefined || command?.foreign || notes || outside.length > 0 || env.denied.length > 0;
  const mayInAuto = (): boolean => !asks && env.autoScope === 'editsAndSafeCommands' && rating.verdict === 'readonly';
  let alone = env.auto && mayInAuto();
  env.trace?.('May this script run without a card?', () => `${alone ? 'Yes' : 'No'}. Auto is ${env.auto ? 'on' : 'off'}, automcode.auto.scope is ${env.autoScope}. The check of the script (src/diag/rate.ts) says:\n\n${JSON.stringify({ ...rating, otherComputer: there !== undefined, outsideWorkspace: command?.foreign === true, notesThatStay: notes, deniedFolders: env.denied.length }, maskTexts)}`);
  if (!alone) {
    // not masked: the user approves what runs, and a part that looks like a secret could be the harmful one
    const { changing, problem } = rating;
    const folder = command && (command.foreign ? `${command.folder} (outside the workspace)` : command.folder);
    const unknown = notes ? [...rating.unknown, `${folder ?? cwd}: notes there stay in your network`] : rating.unknown;
    const d = await env.ask({ type: 'script', purpose, script, changing, unknown, problem, ...(there && { computer: there.name }), ...(folder && { folder }), ...(outside.length > 0 && { outside }) }, () => (mayInAuto() ? 'run' : undefined));
    if (d.choice === 'stop') return { ...stopped(), details: script };
    if (d.choice !== 'run') return { content: "The user didn't run this script.", state: 'rejected', meta: 'not run', details: script, endTurn: true };
    alone = d.auto === true;
  }

  const saved = await scratch.save(purpose, script, windows);
  env.update({ meta: there ? `running on ${there.name}…` : 'running…', path: saved.file });
  const { res, ...out } = await runScript(script, saved, { there, windows, cwd, timeoutMs: COMMAND_TIMEOUT_MS, alone, reads: rating.verdict === 'readonly' }, scratch, env);
  const ran = alone ? 'auto' : 'asked';
  const lost = there && !res.stopped && !res.timedOut ? connectionProblem(there, res) : undefined;
  if (lost) {
    const why = `The connection to ${there?.name} failed. ${lost}`;
    return { ...fail(why, 'not connected'), details: `${why}\n\n${withOutput(script, out.text)}`, ran };
  }
  if (res.error) return { ...fail(res.error), ran };
  if (!there && res.exitCode !== 0 && /PSSecurityException|about_Execution_Policies/.test(res.output) && res.output.includes(path.basename(saved.file))) {
    const why = "Windows didn't run the script: a policy on this PC allows only signed scripts. AutomCode doesn't work around it.";
    return { ...fail(`${why} Tell the user. Single commands such as Get-Service still work with run_command.`, 'blocked by a policy'), details: `${why}\n\n${script}`, ran };
  }

  const note = res.truncated ? ' (the output was longer than 1 MB, so its start is missing)' : '';
  // room for the exit code and the notes, so the session doesn't cut the result a second time
  const object = windows ? unshown(out.text) : undefined;
  const hint = object ? objectShown(object) : '';
  const output = out.text
    ? startOf(
        out.text,
        charsThatFit(out.text, Math.max(200, env.resultChars - 500 - hint.length)),
        (next) => `The rest can change the answer, so don't answer yet: filter more in the script and run it again, or read on: read_file with path "${path.basename(saved.output)}" and offset ${next}, or search_code with that path.`,
      ) + hint
    : windows ? noOutput(there !== undefined) : '(no output)';
  const shown = startOf(out.text, DETAIL_CHARS, () => `All of it is in ${saved.output}`);
  const result = { masked: out.masked, ran } as const;
  if (res.stopped) return { ...result, content: `Stopped by the user${note}. Output so far:\n${output}`, state: 'stopped', meta: 'stopped', details: withOutput(script, shown) };
  if (res.timedOut) {
    const why = `The script didn't finish within ${COMMAND_TIMEOUT_MS / 60000} minutes and was stopped.`;
    return { ...result, content: `${why} Output so far${note}:\n${output}`, state: 'error', meta: 'timed out', details: `${why}\n\n${withOutput(script, shown)}` };
  }
  const exit = res.exitCode ?? 'unknown';
  const where = there ? ` on ${there.name}` : '';
  return { ...result, empty: out.empty, content: `Exit code ${exit}${where}${note}\n${output}`, state: 'done', meta: `exit ${exit}`, details: withOutput(script, shown, `Output${where}, exit code ${exit}`) };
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
