/**
 * Everything a "/" at the start of a message can mean: a mode, a command, a call of a skill, and the
 * rows of the menu above the composer. Shared by the webview and the extension host.
 */
import { MODES } from '../ui/protocol';
import type { Mode, SkillEntry } from '../ui/protocol';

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
  { name: 'new', hint: 'Start a new chat', icon: 'plus' },
  { name: 'remember', hint: 'Add a note to the project notes, and correct older ones', icon: 'bookmark' },
  { name: 'skills', hint: 'Show the modes and skills, and open their instructions', icon: 'book' },
  { name: 'undo', hint: 'Undo the last change', icon: 'undo' },
] as const;

type CommandName = (typeof COMMANDS)[number]['name'];

/** A command, as the chat runs it (chat/session.ts). A mode's name alone is one too: it only switches. */
export type Command = { name: Exclude<CommandName, 'remember'> } | { name: 'remember'; note: string } | { name: 'mode'; mode: Mode };

export interface SlashRow {
  group: 'Modes' | 'Commands' | 'Skills';
  /** "/plan", "/compact", "/windows-service-check" */
  label: string;
  hint: string;
  icon: (typeof MODE_ICON)[Mode] | (typeof COMMANDS)[number]['icon'];
  /** run: `text` is sent at once; insert: it goes into the field, for the user to go on */
  act: 'run' | 'insert';
  text: string;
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

/** The command a message is; undefined when it is none, so it goes to the model. Only /remember takes a text. */
export function commandIn(text: string): Command | undefined {
  const chosen = modeIn(text);
  if (chosen) return chosen.rest ? undefined : { name: 'mode', mode: chosen.mode };
  const first = firstWord(text);
  const name = COMMANDS.find((c) => c.name === first?.word)?.name;
  if (!first || !name) return undefined;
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
  // Enter switches the mode; Tab leaves a space behind the name, for the text to send in it
  const rows: SlashRow[] = MODES.filter((m) => m.startsWith(typed)).map((m) => ({ group: 'Modes', label: `/${m}`, hint: MODE_HINT[m], icon: MODE_ICON[m], act: 'run', text: `/${m} ` }));
  for (const c of COMMANDS.filter((x) => x.name.startsWith(typed))) {
    const label = `/${c.name}`;
    rows.push({ group: 'Commands', label, hint: c.hint, icon: c.icon, ...(c.name === 'remember' ? { act: 'insert', text: `${label} ` } : { act: 'run', text: label }) });
  }

  const starts = skills.filter((s) => s.name.startsWith(typed));
  const contains = skills.filter((s) => !s.name.startsWith(typed) && s.name.includes(`-${typed}`));
  for (const s of [...starts, ...contains]) rows.push({ group: 'Skills', label: `/${s.name}`, hint: s.description, icon: 'book', act: 'insert', text: `/${s.name} ` });
  return rows;
}

/** The row that is selected when the menu shows these rows: the one typed in full, else the one selected before, else the first. */
export function rowToSelect(rows: readonly SlashRow[], field: string, before?: string): number {
  const exact = rows.findIndex((r) => r.label === field.trim().toLowerCase());
  if (exact >= 0) return exact;
  return Math.max(0, rows.findIndex((r) => r.label === before));
}
