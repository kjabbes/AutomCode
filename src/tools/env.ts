import { existsSync, type Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { ChatFolder } from '../diag/folder';
import { Computer } from '../diag/system';
import { HEAD_FILE } from '../brains/brain';
import type { BrainGate } from '../brains/gate';
import type { LoadedLink } from '../link/classify';
import { canonical, displayPath, Focus, isInside, pathProblem, samePath } from '../context/paths';
import { listed, Place, withoutLead } from '../context/place';
import { placesAway } from '../context/share';
import type { DocumentReader } from '../documents/reader';
import { CheckpointStore } from '../edits/checkpoints';
import { isToolSetting } from '../exec/git';
import { CommandPolicy } from '../exec/policy';
import { programFolders } from '../exec/run';
import { isSensitiveFile } from '../secrets/files';
import { maskedLine } from '../secrets/filter';
import type { Approval, ToolItem } from '../shared/protocol';
import { SkillMeta } from '../skills/skills';

/** What every tool gets and gives back, and the checks that all paths of a model go through (ARCHITECTURE.md, section 10). */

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

export const fail = (content: string, meta = 'error'): ToolOutcome => ({ content: `Error: ${content}`, state: 'error', meta, details: content, failed: true });

export const stopped = (): ToolOutcome => ({ content: 'Stopped: the user pressed Stop.', state: 'stopped', meta: 'stopped' });

/** One line of what the model or the user typed, for a row's title. A secret in it is masked too, and first: some show only at the start of their line. */
export const titleText = (text: string): string => maskedLine(text, 80);

export interface Resolved {
  abs: string;
  /** as the model writes it */
  rel: string;
  /** as the user sees it */
  label: string;
}

export const at = (abs: string, place: Place): Resolved => ({ abs, rel: place.show(abs), label: place.label(abs) });

/** The answer names the folder, so a model that looks in the wrong one can tell. */
export function missing({ abs, rel }: Resolved, { place }: ToolEnv, hint = ''): ToolOutcome {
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

/** A file the user attached: AutomCode's own copy of it, so reading it needs no question. Not what a link in there leads to. */
async function isAttached(abs: string, { place }: ToolEnv): Promise<boolean> {
  const inside = place.attached.filter((dir) => isInside(abs, dir));
  if (inside.length === 0) return false;
  const real = await canonical(abs);
  return (await Promise.all(inside.map(canonical))).some((dir) => isInside(real, dir));
}

/**
 * Checks a path from the model. What isn't there is an error at once, unless the call creates it, so nobody
 * is asked about it. What is outside the focus asks first, except to read a brain or an attached file, and to change a
 * page of a brain or a file that this chat has written: such a change has a card of its own. A denied folder stays
 * denied until the user's next message.
 */
export async function resolvePath(given: string, env: ToolEnv, use: 'read' | 'change' | 'create', hint?: string): Promise<Resolved | ToolOutcome> {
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

export const isOutcome = (r: Resolved | ToolOutcome): r is ToolOutcome => 'state' in r;

/** What the model may see of a file's text, or that the file stays in the user's network. It can't change what it can't see either. */
export async function seenOf(r: Resolved, text: string, { brains }: ToolEnv): Promise<string | ToolOutcome> {
  const seen = brains ? await brains.pass(r.abs, text) : text;
  if (seen !== undefined) return seen;
  return { content: `${r.rel} stays in the user's network, and you run outside it. Do without it, and say so if it matters.`, state: 'rejected', meta: 'stays in your network' };
}

/**
 * A file that may hold secrets, by the name the model used or by its real name on disk: an 8.3
 * short name such as CREDEN~1.JSO, or a link named like an ordinary file, leads to the real one.
 */
export async function mayHoldSecrets(abs: string): Promise<boolean> {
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

export async function statOrUndefined(p: string): Promise<Stats | undefined> {
  try {
    return await stat(p);
  } catch {
    return undefined;
  }
}
