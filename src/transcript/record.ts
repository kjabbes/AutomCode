import path from 'node:path';
import { heldLine, KEPT } from '../brains/gate';
import { maskSecrets } from '../secrets/filter';
import { type AssistantItem, type CardItem, type Mode, MODE_LABEL, type RowTool, type ThreadItem, type ToolItem } from '../shared/protocol';
import { plural } from '../shared/text';
import { visibleText } from '../shared/think';
import { plain } from '../skills/skills';
import { clock, day } from './slug';

/** What the transcript's header says about the session. */
export interface RecordMeta {
  started: Date;
  slug: string;
  /** "src/auth/, package.json" or "the whole workspace" */
  focus: string;
  model: string;
  /** "Local (127.0.0.1:11434)" */
  endpoint: string;
  mode: Mode;
}

export interface Stamped {
  at: Date;
  text: string;
}

const CHANGE_TOOLS = new Set<RowTool>(['replace_in_file', 'write_file', 'delete_file', 'remember', 'save_page']);

/** A change in the Changes table of the transcript and in the handoff. */
export interface ChangeRow {
  id: string;
  file: string;
  /** "+12 −4", "new · 3 lines", "deleted" */
  change: string;
  status: 'Applied' | 'Applied in Auto' | 'Undone' | 'Rejected' | 'Kept';
  checkpoint?: number;
}

/** What JSON makes of a value: dates become text. */
type Json<T> = T extends Date ? string : T extends object ? { [K in keyof T]: Json<T[K]> } : T;

/** A record as a saved chat holds it (chat/saved.ts). */
export type SavedRecord = Json<ReturnType<SessionRecord['toJSON']>>;

/**
 * What a chat keeps for its transcript and handoff next to the thread items: when each item
 * appeared, the user's decisions, problems, and the changes with their checkpoint numbers.
 */
export class SessionRecord {
  readonly decisions: Stamped[] = [];
  readonly problems: Stamped[] = [];
  private readonly seen = new Map<string, Date>();
  private readonly checkpoints = new Map<string, number>();
  private readonly sizes = new Map<string, string>();
  private readonly auto = new Set<string>();
  private readonly asked = new Set<string>();

  constructor(
    readonly meta: RecordMeta,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** For JSON.stringify: all of it, so a chat that is opened again goes on with the same transcript. */
  toJSON() {
    const { meta, decisions, problems, seen, checkpoints, sizes, auto, asked } = this;
    return { meta, decisions, problems, seen: [...seen], checkpoints: [...checkpoints], sizes: [...sizes], auto: [...auto], asked: [...asked] };
  }

  static from(saved: SavedRecord): SessionRecord {
    const record = new SessionRecord({ ...saved.meta, started: new Date(saved.meta.started) });
    for (const { at, text } of saved.decisions) record.decisions.push({ at: new Date(at), text });
    for (const { at, text } of saved.problems) record.problems.push({ at: new Date(at), text });
    for (const [id, at] of saved.seen) record.seen.set(id, new Date(at));
    for (const [id, n] of saved.checkpoints) record.checkpoints.set(id, n);
    for (const [id, size] of saved.sizes) record.sizes.set(id, size);
    for (const id of saved.auto) record.auto.add(id);
    for (const id of saved.asked) record.asked.add(id);
    return record;
  }

  /** The first time an item shows up is its time in the transcript. */
  saw(id: string): void {
    if (!this.seen.has(id)) this.seen.set(id, this.now());
  }

  timeOf(id: string): Date {
    return this.seen.get(id) ?? this.meta.started;
  }

  decision(text: string): void {
    this.decisions.push({ at: this.now(), text });
  }

  problem(text: string): void {
    this.problems.push({ at: this.now(), text });
  }

  /** A card was shown for this tool row, so applying it was the user's decision. */
  askedFor(id: string): void {
    this.asked.add(id);
  }

  /** What a change row showed before the user decided: "+12 −4", "new · 3 lines". */
  changeSize(id: string, size: string): void {
    this.sizes.set(id, size);
  }

  /** A change was written: it gets the next checkpoint number. */
  applied(id: string): number {
    const n = this.checkpoints.size + 1;
    this.checkpoints.set(id, n);
    if (!this.asked.has(id)) this.auto.add(id);
    return n;
  }

  /** A script ran without a card. */
  ranInAuto(id: string): void {
    this.auto.add(id);
  }

  checkpointOf(id: string): number | undefined {
    return this.checkpoints.get(id);
  }

  /** Changes in thread order: applied, undone, and those the user turned down after seeing the diff. */
  changes(items: readonly ThreadItem[]): ChangeRow[] {
    const rows: ChangeRow[] = [];
    for (const t of items) {
      if (t.kind !== 'tool' || !CHANGE_TOOLS.has(t.tool)) continue;
      const checkpoint = this.checkpoints.get(t.id);
      const size = t.tool === 'delete_file' ? 'deleted' : (this.sizes.get(t.id) ?? t.meta ?? '');
      const file = fileOf(t);
      if (checkpoint !== undefined && t.state === 'undone') rows.push({ id: t.id, file, change: size, status: 'Undone', checkpoint });
      else if (checkpoint !== undefined) rows.push({ id: t.id, file, change: size, status: this.auto.has(t.id) ? 'Applied in Auto' : 'Applied', checkpoint });
      else if (t.state === 'rejected' && this.sizes.has(t.id)) rows.push({ id: t.id, file, change: size, status: t.tool === 'delete_file' ? 'Kept' : 'Rejected' });
      else if (t.state === 'rejected' && t.tool === 'delete_file' && t.meta === 'kept') rows.push({ id: t.id, file, change: size, status: 'Kept' });
    }
    return rows;
  }

  /** Failed replies and tool calls from the thread, and the problems noted on the way, by time. */
  errors(items: readonly ThreadItem[]): Stamped[] {
    const out: Stamped[] = [...this.problems];
    for (const it of items) {
      if (it.kind === 'assistant' && it.status === 'error') out.push({ at: this.timeOf(it.id), text: `The reply failed: ${firstLine(it.error ?? 'unknown error')}` });
      if (it.kind === 'tool' && it.state === 'error') out.push({ at: this.timeOf(it.id), text: `${it.title}: ${firstLine(it.details ?? it.meta ?? 'failed')}` });
    }
    return out.sort((a, b) => a.at.getTime() - b.at.getTime());
  }

  /** One line per tool step: "Edit src/a.ts · +12 −4 · Applied (checkpoint 3)". */
  toolLine(t: ToolItem): string {
    const parts = [t.title];
    const checkpoint = this.checkpoints.get(t.id);
    const size = this.sizes.get(t.id);
    if (CHANGE_TOOLS.has(t.tool) && checkpoint !== undefined) {
      if (t.tool !== 'delete_file' && size) parts.push(size);
      const how = t.state === 'undone' ? 'Undone' : this.auto.has(t.id) ? 'Applied in Auto' : 'Applied';
      parts.push(`${how} (checkpoint ${checkpoint})`);
    } else if (CHANGE_TOOLS.has(t.tool) && t.state === 'rejected' && size) {
      parts.push(size, 'Rejected');
    } else {
      // "error" says no more than "failed"
      if (t.meta && !(t.state === 'error' && t.meta === 'error')) parts.push(t.meta);
      if (t.state === 'error') parts.push('failed');
      else if (t.state === 'stopped' && t.meta !== 'stopped') parts.push('stopped');
      if (this.auto.has(t.id)) parts.push('ran in Auto');
    }
    if (t.masked) parts.push(`${plural(t.masked, 'secret')} masked`);
    if (t.purpose) parts.push(plain(t.purpose));
    return parts.join(' · ');
  }
}

/** "Edit src/a.ts" → "src/a.ts". The row of a note has the note in its title. */
export function fileOf(t: ToolItem): string {
  return t.tool === 'remember' ? path.basename(t.path ?? '') : t.title.replace(/^\S+\s/, '');
}

/** What the user attached to these messages: "error.png (PNG picture, 1920×1080), notes.txt (text file, 12 lines)" */
export const attachedTo = (items: readonly ThreadItem[]): string =>
  [...new Set(items.flatMap((i) => (i.kind === 'user' ? (i.files ?? []) : [])).map((f) => `${plain(f.label)} (${f.what})`))].join(', ');

export function firstLine(s: string): string {
  const line = s.replace(/^Error:\s*/, '').trim().split('\n')[0] ?? '';
  return line.length > 200 ? `${line.slice(0, 197)}…` : line;
}

/**
 * Text that ends inside a code block would swallow the rest of the file; close the block. As in
 * Markdown, only a fence of the same kind, at least as long, closes it: ``` doesn't close ~~~.
 */
export function closeFences(text: string): string {
  let open: string | undefined;
  for (const line of text.split('\n')) {
    const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m) continue;
    if (!open) {
      // backticks in the info string make it plain text, not a fence
      if (!(m[1][0] === '`' && m[2].includes('`'))) open = m[1];
    } else if (m[1][0] === open[0] && m[1].length >= open.length && m[2].trim() === '') {
      open = undefined;
    }
  }
  return open ? `${text}\n${open}` : text;
}

const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

export function changesTable(rows: readonly ChangeRow[]): string[] {
  return [
    '| File | Change | Status | Checkpoint |',
    '|---|---|---|---|',
    ...rows.map((r) => `| ${cell(r.file)} | ${cell(r.change || '–')} | ${r.status} | ${r.checkpoint ?? '–'} |`),
  ];
}

function cardLine(c: CardItem): string {
  if (c.card === 'plan') return c.state === 'open' ? '- Plan card: waiting for a decision' : `- Plan card: ${c.choice === 'build' ? 'Build this plan' : 'Keep planning'}`;
  return `- Paused: ${c.text ?? ''}${c.state === 'closed' ? ` → ${c.choice === 'continue' ? 'Continue' : 'Stop'}` : ''}`;
}

function assistantHeading(m: AssistantItem, at: Date): string {
  const who = m.routed && m.model ? ` · ${m.model}${m.server ? ` on ${m.server}` : ''}` : '';
  return `### ${clock(at)} · AutomCode${who}`;
}

/** The Markdown transcript of a chat (ARCHITECTURE.md, section 16), with every secret masked. `localNotes`: the notes in it that stay in the user's network. */
export function renderTranscript(record: SessionRecord, items: readonly ThreadItem[], localNotes: Iterable<string> = []): string {
  const m = record.meta;
  const lines: string[] = [
    `# AutomCode session · ${day(m.started)} ${clock(m.started)} · ${m.slug}`,
    `Focus: ${m.focus} · Model: ${m.model} · Endpoint: ${m.endpoint} · Started in: ${MODE_LABEL[m.mode]}`,
    '',
    '_Written by AutomCode as the chat goes on. Values that look like secrets are masked._',
    '',
    ...heldLine(localNotes),
    '## Conversation',
  ];
  const blank = (): void => {
    if (lines[lines.length - 1] !== '') lines.push('');
  };
  let speaking: 'user' | 'assistant' | undefined;
  // tool steps and cards in a row form one tight list
  let bullets = false;
  const bullet = (line: string): void => {
    if (bullets) lines.pop();
    lines.push(line, '');
    bullets = true;
  };
  for (const it of items) {
    const at = record.timeOf(it.id);
    switch (it.kind) {
      case 'user':
        blank();
        lines.push(`### ${clock(at)} · You · ${MODE_LABEL[it.mode]}`, '', closeFences(it.text.trim()), '');
        if (it.files?.length) lines.push(`_Attached:_ ${attachedTo([it])}`, '');
        speaking = 'user';
        bullets = false;
        break;
      case 'assistant': {
        blank();
        lines.push(assistantHeading(it, at), '');
        const text = visibleText(it.text).text.trim();
        if (text) lines.push(closeFences(text), '');
        if (it.next) lines.push(`_Suggested next step:_ \`${it.next}\``, '');
        if (it.status === 'stopped') lines.push('_Stopped._', '');
        if (it.status === 'error') lines.push(`_The reply failed: ${firstLine(it.error ?? 'unknown error')}_`, '');
        if (it.note) lines.push(`_${it.note}_`, '');
        speaking = 'assistant';
        bullets = false;
        break;
      }
      case 'tool':
        if (speaking !== 'assistant') {
          blank();
          lines.push(`### ${clock(at)} · AutomCode`, '');
          speaking = 'assistant';
          bullets = false;
        }
        bullet(`- ${record.toolLine(it)}`);
        break;
      case 'card':
        bullet(cardLine(it));
        break;
      case 'notice': {
        blank();
        // masked first: the filter at the end would miss a secret with a backslash in it
        lines.push(`> ${plain(maskSecrets(it.text).text)}`);
        for (const group of new Set(it.entries?.map((e) => e.group))) {
          lines.push('>', `> ${group}: ${it.entries?.filter((e) => e.group === group).map((e) => `/${e.name}`).join(', ')}`);
        }
        const details = it.details?.trim().split('\n').filter((l) => !l.endsWith(KEPT)) ?? [];
        if (details.length > 0) lines.push('>', ...details.map((l) => (l ? `> ${l}` : '>')));
        lines.push('');
        bullets = false;
        break;
      }
    }
  }
  blank();
  lines.push('## Decisions', '');
  lines.push(...(record.decisions.length ? record.decisions.map((d) => `- ${clock(d.at)} ${d.text}`) : ['None yet.']));
  lines.push('', '## Changes', '');
  const rows = record.changes(items);
  lines.push(...(rows.length ? changesTable(rows) : ['No files changed yet.']));
  lines.push('', '## Errors', '');
  const errors = record.errors(items);
  lines.push(...(errors.length ? errors.map((e) => `- ${clock(e.at)} ${e.text}`) : ['None.']));
  lines.push('');
  return maskSecrets(lines.join('\n')).text;
}
