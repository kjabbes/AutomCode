/**
 * Everything a "/" at the start of a message can mean: the commands, a call of a skill, and the rows
 * of the menu above the composer. Shared by the webview and the extension host.
 */
import type { SkillsInfo } from '../ui/protocol';

const COMMANDS = [
  { name: 'compact', hint: 'Summarise older turns to free context', icon: 'compact' },
  { name: 'handoff', hint: 'Write a handoff document', icon: 'handoff' },
  { name: 'new', hint: 'Start a new chat', icon: 'plus' },
  { name: 'undo', hint: 'Undo the last change', icon: 'undo' },
] as const;

/** A command, as the chat runs it (chat/session.ts). Only /skills takes a word: whether the AI picks skills by itself. */
export type Command = { name: (typeof COMMANDS)[number]['name'] } | { name: 'skills'; set?: 'on' | 'off' };

export interface SlashRow {
  group: 'Commands' | 'Skills';
  /** "/compact", "/windows-service-check", "Choose a skills folder…" */
  label: string;
  hint: string;
  icon: (typeof COMMANDS)[number]['icon'] | 'settings' | 'list' | 'book' | 'folder';
  /** run: `text` is sent at once; insert: it goes into the field; folder: the host asks for a skills folder */
  act: 'run' | 'insert' | 'folder';
  text: string;
}

/** The command a message is; undefined when it is none, so it goes to the model. */
export function commandIn(text: string): Command | undefined {
  const [, name, word] = /^\/([a-z]+)(?:\s+(on|off))?$/i.exec(text.trim())?.map((s) => s?.toLowerCase()) ?? [];
  if (name === 'skills') return word === 'on' || word === 'off' ? { name, set: word } : { name };
  const command = COMMANDS.find((c) => c.name === name);
  return command && !word ? { name: command.name } : undefined;
}

/** True for a name that a skill can't be called by, because a command has it. */
export function isCommandName(name: string): boolean {
  return commandIn(`/${name}`) !== undefined;
}

/**
 * The word after "/" at the start of a message, up to a space or the end, and the text behind it.
 * It calls a skill when one has exactly this name; a path such as "/usr/bin" is never a call.
 */
export function callIn(text: string): { name: string; rest: string } | undefined {
  const m = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return m ? { name: m[1], rest: m[2] ?? '' } : undefined;
}

/** What was typed after "/", while the field holds nothing but the start of a name or of "/skills on". */
export function slashWord(field: string): string | undefined {
  return /^\/([\w-]*|skills\s+\w*)$/i.exec(field)?.[1].toLowerCase().replace(/\s+/, ' ');
}

/**
 * The menu's rows for what stands in the field, in two groups. Commands match from their start; a
 * skill also matches from any word of its name, those that start with the text first.
 */
export function slashRows(field: string, skills: SkillsInfo): SlashRow[] {
  const typed = slashWord(field);
  if (typed === undefined) return [];
  const rows: SlashRow[] = COMMANDS.filter((c) => c.name.startsWith(typed)).map((c) => ({ group: 'Commands', label: `/${c.name}`, hint: c.hint, icon: c.icon, act: 'run', text: `/${c.name}` }));

  const other = skills.on ? 'off' : 'on';
  if (skills.folder === 'unset') {
    if ('skills'.startsWith(typed)) rows.push({ group: 'Skills', label: 'Choose a skills folder…', hint: 'It has one folder per skill, each with a SKILL.md', icon: 'folder', act: 'folder', text: '' });
  } else if (`skills ${other}`.startsWith(typed)) {
    const hint = skills.on ? 'Automatic skills are on. Stop the AI from picking skills by itself' : 'Automatic skills are off. Let the AI pick skills for each message';
    rows.push({ group: 'Skills', label: `/skills ${other}`, hint, icon: 'settings', act: 'run', text: `/skills ${other}` });
  }
  if (typed && 'skills'.startsWith(typed)) rows.push({ group: 'Skills', label: '/skills', hint: 'Show the skills folder and what is in it', icon: 'list', act: 'run', text: '/skills' });

  const starts = skills.list.filter((s) => s.name.startsWith(typed));
  const contains = skills.list.filter((s) => !s.name.startsWith(typed) && s.name.includes(`-${typed}`));
  for (const s of [...starts, ...contains]) rows.push({ group: 'Skills', label: `/${s.name}`, hint: s.description, icon: 'book', act: 'insert', text: `/${s.name} ` });
  return rows;
}

/** The row that is selected when the menu shows these rows: the one typed in full, else the one selected before, else the first. */
export function rowToSelect(rows: readonly SlashRow[], field: string, before?: string): number {
  const exact = rows.findIndex((r) => r.label === field.trim().toLowerCase());
  if (exact >= 0) return exact;
  return Math.max(0, rows.findIndex((r) => r.label === before));
}
