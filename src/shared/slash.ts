/**
 * Everything a "/" at the start of a message can mean: a mode, a command, a call of a skill, and the
 * rows of the menu above the composer. At the end, the same for an "@" in front of a second brain's name.
 * Shared by the webview and the extension host.
 */
import { MODES } from './protocol';
import type { Mode, SkillEntry } from './protocol';

/** What each mode is for. The menu, the footer's tooltips and /skills show it. */
export const MODE_HINT: Record<Mode, string> = {
  ask: 'Questions and explanations. AutomCode reads, but changes nothing.',
  plan: 'A step-by-step plan before any code',
  build: 'Change files and run commands',
  diag: 'Find problems in code, on this PC or on another computer. Reads files and runs checks; a script that could change something always asks.',
};

const MODE_ICON = { ask: 'help', plan: 'list', build: 'edit', diag: 'search' } as const;

const COMMANDS = [
  { name: 'brains', hint: 'Connect your second brains, and switch them on or off', icon: 'library' },
  { name: 'compact', hint: 'Summarise older turns to free context', icon: 'compact' },
  { name: 'handoff', hint: 'Write a handoff document', icon: 'handoff' },
  { name: 'learn', hint: 'Save what this chat found out as a page in a second brain', icon: 'library' },
  { name: 'new', hint: 'Start a new chat', icon: 'plus' },
  { name: 'remember', hint: 'Add a note to the project notes, and correct older ones', icon: 'bookmark' },
  { name: 'skills', hint: 'Show the modes and skills, and open their instructions', icon: 'book' },
  { name: 'undo', hint: 'Undo the last change', icon: 'undo' },
] as const;

type CommandName = (typeof COMMANDS)[number]['name'];

/** A command, as the chat runs it (chat/session.ts). A mode's name alone is one too: it only switches. */
export type Command =
  | { name: Exclude<CommandName, 'learn' | 'remember'> }
  | { name: 'learn'; what: string }
  | { name: 'remember'; note: string }
  | { name: 'mode'; mode: Mode };

export interface SlashRow {
  group: 'Modes' | 'Commands' | 'Skills' | 'Second brains';
  /** "/plan", "/compact", "/windows-service-check", "@homelab" */
  label: string;
  hint: string;
  icon: (typeof MODE_ICON)[Mode] | (typeof COMMANDS)[number]['icon'];
  /** run: `text` is sent at once; insert: it goes into the field, for the user to go on */
  act: 'run' | 'insert';
  text: string;
  /** where the cursor goes in the text; missing: behind it */
  cursor?: number;
}

/** The first word behind the "/", in lower case, and the text behind it. */
function firstWord(text: string): { word: string; rest: string } | undefined {
  const m = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return m ? { word: m[1].toLowerCase(), rest: m[2] ?? '' } : undefined;
}

/** The mode a message chooses with its first word, and the text behind it, which is sent in that mode. */
export function modeIn(text: string): { mode: Mode; rest: string } | undefined {
  const first = firstWord(text);
  const mode = MODES.find((x) => x === first?.word);
  return first && mode ? { mode, rest: first.rest } : undefined;
}

/** The command a message is; undefined when it is none, so it goes to the model. Only /learn and /remember take a text. */
export function commandIn(text: string): Command | undefined {
  const chosen = modeIn(text);
  if (chosen) return chosen.rest ? undefined : { name: 'mode', mode: chosen.mode };
  const first = firstWord(text);
  const name = COMMANDS.find((c) => c.name === first?.word)?.name;
  if (!first || !name) return undefined;
  if (name === 'learn') return { name, what: first.rest };
  if (name === 'remember') return { name, note: first.rest };
  return first.rest ? undefined : { name };
}

/** What already has this name, so that no skill can be called by it. */
export function reservedName(name: string): 'mode' | 'command' | undefined {
  const command = commandIn(`/${name}`);
  return command && (command.name === 'mode' ? 'mode' : 'command');
}

/** True for a name that a skill can't be called by, because a mode or a command has it. */
export function isCommandName(name: string): boolean {
  return reservedName(name) !== undefined;
}

/**
 * The word after "/" at the start of a message, up to a space or the end, and the text behind it.
 * It calls a skill when one has exactly this name; a path such as "/usr/bin" is never a call.
 */
export function callIn(text: string): { name: string; rest: string } | undefined {
  const m = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return m ? { name: m[1], rest: m[2] ?? '' } : undefined;
}

/** What was typed after "/", while the field holds nothing but the start of a name. */
export function slashWord(field: string): string | undefined {
  return /^\/([\w-]*)$/.exec(field)?.[1].toLowerCase();
}

/**
 * The menu's rows for what stands in the field, in three groups. Modes and commands match from their
 * start; a skill also matches from any word of its name, those that start with the text first.
 */
export function slashRows(field: string, skills: readonly SkillEntry[]): SlashRow[] {
  const typed = slashWord(field);
  if (typed === undefined) return [];
  // Enter runs it. Tab puts `text` into the field, with a space behind a name that a text can follow
  const rows: SlashRow[] = MODES.filter((m) => m.startsWith(typed)).map((m) => ({ group: 'Modes', label: `/${m}`, hint: MODE_HINT[m], icon: MODE_ICON[m], act: 'run', text: `/${m} ` }));
  for (const c of COMMANDS.filter((x) => x.name.startsWith(typed))) {
    const label = `/${c.name}`;
    rows.push({ group: 'Commands', label, hint: c.hint, icon: c.icon, ...(c.name === 'remember' ? { act: 'insert', text: `${label} ` } : { act: 'run', text: c.name === 'learn' ? `${label} ` : label }) });
  }

  for (const s of fitting(skills, typed)) rows.push({ group: 'Skills', label: `/${s.name}`, hint: s.description, icon: 'book', act: 'insert', text: `/${s.name} ` });
  return rows;
}

/** The entries whose name starts with a text in small letters, and then those with a later word that does. */
function fitting(entries: readonly SkillEntry[], typed: string): SkillEntry[] {
  const starts = entries.filter((e) => e.name.toLowerCase().startsWith(typed));
  return [...starts, ...entries.filter((e) => !starts.includes(e) && e.name.toLowerCase().includes(`-${typed}`))];
}

/** The row that is selected when the menu shows these rows: the one typed in full, else the one selected before, else the first. `typed`: the field up to the cursor. */
export function rowToSelect(rows: readonly SlashRow[], typed: string, before?: string): number {
  const exact = rows.findIndex((r) => typed.toLowerCase().endsWith(r.label.toLowerCase()));
  if (exact >= 0) return exact;
  return Math.max(0, rows.findIndex((r) => r.label === before));
}

// ---------- "@" in front of the name of a second brain ----------

/** What a brain's name consists of (isBrainName in brains/brain.ts). */
const IN_NAME = '[\\p{L}\\p{N}_-]';
/** An "@" that can start one, also in **bold** or in brackets. In "ann@example.com" it doesn't. */
const AT = '(?<![^\\s(,*[])@';
/**
 * Code and quotes: an "@" in there is no word of the user. A code block without an end goes on to the end of the text.
 * A sign that opens a quote stands in none, or a long row of them without an end would take half a minute.
 */
const NOT_OWN = /(```|~~~)[\s\S]*?(?:\1|(?![\s\S]))|`[^`\n]*`|^[ \t]*>.*$|(?<![^\s(])"[^"\n]*"|“[^“”\n]*”|„[^„“”\n]*[“”]|«[^«»\n]*»|»[^«»\n]*«/gm;
/** The whole name, and nothing behind it that makes it a package, a function, an address or the like: "@types/node", "@Component(". */
const NAMED = new RegExp(`${AT}(${IN_NAME}+)(?!${IN_NAME}|[@/\\\\(]|[.:][\\p{L}\\p{N}])`, 'gu');

/** The words behind an "@" in a message, in small letters. One of them can be the name of a second brain, and every other one is ordinary text. */
export function namesIn(message: string): Set<string> {
  return new Set([...message.replace(NOT_OWN, '`').matchAll(NAMED)].map((m) => m[1].toLowerCase()));
}

/** A message without the names of these brains. */
export function withoutNames(message: string, brains: Iterable<string>): string {
  const names = new Set([...brains].map((n) => n.toLowerCase()));
  return message.replace(NAMED, (word, name: string) => (names.has(name.toLowerCase()) ? ' ' : word)).trim();
}

/** True when a message says more than the names behind an "@": "/learn @homelab." only says where the page goes. */
export const saysMore = (message: string): boolean => /[\p{L}\p{N}]/u.test(withoutNames(message, namesIn(message)));

/** The "@" right in front of the cursor, or with the start of a name between the two: where it is, and that start in small letters. */
export function atWord(field: string, cursor: number): { from: number; typed: string } | undefined {
  const m = new RegExp(`${AT}(${IN_NAME}*)$`, 'u').exec(field.slice(0, cursor));
  return m ? { from: m.index, typed: m[1].toLowerCase() } : undefined;
}

/** The menu's rows for that: the brains whose name fits. None once the only one that does is there in full, so that Enter sends the message. */
export function atRows(field: string, cursor: number, brains: readonly SkillEntry[]): SlashRow[] {
  const at = atWord(field, cursor);
  if (!at) return [];
  // letters behind the cursor belong to the word, and the name takes the place of all of it
  const behind = field.slice(cursor).replace(new RegExp(`^${IN_NAME}+`, 'u'), '');
  const word = field.slice(at.from, field.length - behind.length).toLowerCase();
  // at the end of a line, a space goes behind the name, for the user to go on
  const rest = /^(?:\n|$)/.test(behind) ? ` ${behind}` : behind;
  const rows = fitting(brains, at.typed).map(({ name, description }): SlashRow => {
    const text = `${field.slice(0, at.from)}@${name}`;
    return { group: 'Second brains', label: `@${name}`, hint: description, icon: 'library', act: 'insert', text: text + rest, cursor: text.length + (rest.startsWith(' ') ? 1 : 0) };
  });
  // in code or in a quote, a name wouldn't count
  const offered = rows.filter((r) => namesIn(r.text).has(r.label.slice(1).toLowerCase()));
  return offered.length === 1 && offered[0].label.toLowerCase() === word ? [] : offered;
}
