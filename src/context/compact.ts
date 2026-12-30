import type { ConvMessage } from '../agent/loop';
import { maskSecrets } from '../secrets/filter';
import { plural } from '../shared/text';
import { charsThatFit, weight } from './tokens';

/** The summary request. Short and plain, like every prompt for small local models. */
export const SUMMARY_SYSTEM = [
  'You summarise the earlier part of a coding conversation between a user and AutomCode, a coding assistant, so the assistant can carry on without it.',
  'Keep what the user wants and their requirements, decisions and their reasons, files read or changed and how, commands run and their results, problems found, and open questions.',
  "Leave out small talk and anything a later message replaced. Don't invent anything.",
  'Write short bullet points, at most 300 words. Reply with the summary only.',
].join('\n');

/** The end of the request. A message that got no answer can stand right before it, and without this line a model answers that instead. */
export const SUMMARY_END = "The conversation ends here. Summarise all of it now. Don't answer the questions in it: list an open one as open.";

/** The first line of the message that replaces the summarised turns. */
export const SUMMARY_MARK = '[Earlier conversation, summarised by AutomCode to save space]';

/** How many of the latest requests stay as they are, if they fit in together. */
export const KEEP_TURNS = 2;

/**
 * Where the latest `keep` requests start: everything before can be summarised. 0 when there is
 * nothing to summarise, also when the older part is only the summary of an earlier compaction.
 */
export function compactionCut(conv: readonly ConvMessage[], keep = KEEP_TURNS): number {
  let requests = 0;
  for (let i = conv.length - 1; i >= 0; i--) {
    if (conv[i].role === 'user' && conv[i].request && ++requests === keep) {
      return conv.slice(0, i).some((m) => !m.compacted) ? i : 0;
    }
  }
  return 0;
}

/** The start of a text, with as much room as `max` characters of prose. */
const clip = (s: string, max: number): string => {
  const n = charsThatFit(s, max);
  return n < s.length ? `${s.slice(0, n)} […]` : s;
};
/** The same for a message of the user, who can ask at the start of a long text or at its end. */
const bothEnds = (s: string, max: number): string => {
  if (charsThatFit(s, max) === s.length) return s;
  return `${s.slice(0, charsThatFit(s, max / 2))}\n[…]\n${s.slice(s.length - charsThatFit(s, max / 2, true))}`;
};

/**
 * The older turns as the summary model reads them: requests and replies, and tool results cut
 * short. Too long, it keeps an earlier summary (at most half) and the most recent part. Masked like everything
 * else, before any cut, so a cut can't leave part of a secret that no rule recognises any more.
 */
export function summaryInput(older: readonly ConvMessage[], maxChars: number): string {
  const parts = older.map((m) => {
    const content = maskSecrets(m.content).text;
    if (m.role === 'user') {
      if (m.compacted) return `Summary of the conversation before this:\n${content.replace(SUMMARY_MARK, '').trim()}`;
      const files = m.files?.length ? `\n(with ${m.files.map((f) => `${f.name}, ${f.what}`).join('; ')})` : '';
      return `User: ${bothEnds(content, 6000)}${files}`;
    }
    if (m.role === 'assistant') {
      const calls = m.toolCalls?.length ? `\n(called ${m.toolCalls.map((c) => c.name).join(', ')})` : '';
      return `AutomCode: ${clip(content, 4000)}${calls}`;
    }
    return `Result of ${m.summary ?? m.name}:\n${clip(content, 1500)}`;
  });
  const keepFirst = older[0]?.compacted ? 1 : 0;
  // a long earlier summary gets half the room at most, so the newer turns always have some
  if (keepFirst) parts[0] = clip(parts[0], Math.floor(maxChars / 2));
  const marker = (n: number): string => `[${plural(n, 'older message')} left out]`;
  let total = parts.reduce((n, p) => n + weight(p) + 2, 0);
  let dropped = 0;
  // the marker counts too, so the earlier summary at the start is never cut
  while (total + (dropped ? weight(marker(dropped)) + 2 : 0) > maxChars && parts.length > keepFirst + 1) {
    total -= weight(parts[keepFirst]) + 2;
    parts.splice(keepFirst, 1);
    dropped++;
  }
  if (dropped) parts.splice(keepFirst, 0, marker(dropped));
  // still too long means one long message is left: its start goes, never the earlier summary
  const head = keepFirst ? parts[0] : '';
  const rest = parts.slice(keepFirst).join('\n\n');
  const room = Math.max(0, maxChars - (head ? weight(head) + 2 : 0));
  return [head, rest.slice(rest.length - charsThatFit(rest, room, true))].filter(Boolean).join('\n\n');
}

/** The message that takes the place of the summarised turns, with the pins named again. */
export function summaryMessage(summary: string, pins: readonly string[]): ConvMessage {
  const pinned = pins.length ? `\n\n[Still pinned: ${pins.join(', ')}]` : '';
  return { role: 'user', content: `${SUMMARY_MARK}\n${summary.trim()}${pinned}`, compacted: true };
}

// ---------- what gives way in the turns that stay ----------

/** The result of a tool, or the text of an attached file or of an index. */
interface Part {
  /** where its message is in the conversation */
  at: number;
  file: boolean;
  text: string;
  /** without a text, one line stays that says what it was */
  save(text: string | undefined): void;
}

function partsOf(m: ConvMessage, at: number): Part[] {
  if (m.role !== 'tool') return [...(m.files ?? []), ...(m.indexes ?? [])].flatMap((f) => (f.text && f.text.length >= 1000 ? [{ at, file: true, text: f.text, save: (text) => (f.text = text) }] : []));
  const { summary, content } = m;
  if (!summary || content === shortResult(summary)) return [];
  return [{ at, file: false, text: content, save: (text) => (m.content = text ?? shortResult(summary)) }];
}

/** Of an index that several messages have, only the latest copy stays. */
export function dropOlderIndexes(conv: readonly ConvMessage[]): void {
  const later = new Set<string>();
  for (const index of conv.flatMap((m) => m.indexes ?? []).reverse()) {
    if (later.has(index.path)) index.text = undefined;
    later.add(index.path);
  }
}

/** What the model sees of a tool result that had to give way. */
export const shortResult = (summary: string): string => `[${summary} · output removed to save space]`;

/** Where the user's last 3 requests begin. Of a tool result from before that, the model gets one line. */
export const wholeFrom = (conv: readonly ConvMessage[]): number => conv.flatMap((m, i) => (m.request ? [i] : [])).at(-3) ?? 0;

/**
 * The files whose text the model has in front of it, so it can write them anew. What comes behind its last reply doesn't
 * count, because it wrote the reply without that.
 */
export function inSight(conv: readonly ConvMessage[]): string[] {
  const reply = conv.findLastIndex((m) => m.role === 'assistant');
  const from = wholeFrom(conv);
  return conv.flatMap((m, i) => {
    if (m.role !== 'tool') return (m.files ?? []).flatMap((f) => (f.text ? [f.path] : []));
    return m.path && i >= from && i < reply && m.content !== shortResult(m.summary ?? '') ? [m.path] : [];
  });
}
const END_REMOVED = '\n[The rest of this output was removed to leave room for the answer.]';
/** The first four fifths of a tool result. */
const withoutItsEnd = (content: string): string => {
  const text = content.replace(END_REMOVED, '');
  return text.slice(0, Math.floor(text.length * 0.8)) + END_REMOVED;
};

/**
 * One long turn can't be summarised. So when the context is too full, its older tool results shrink to their one line, oldest
 * first, and the latest two only as far as the answer needs room. In Diag every output of the turn may hold the answer, so
 * there the longest gives way first. The text of an attached file gives way like a result, and in the latest message like one
 * of the latest two. `full` says after each step whether that is enough. Returns how many gave way.
 */
export function giveWay(conv: ConvMessage[], diag: boolean, full: () => boolean): number {
  const parts = conv.flatMap(partsOf);
  const results = parts.filter((p) => !p.file);
  const shrunk = new Set<Part>();
  let over = true;
  const change = (p: Part, text?: string): void => {
    p.text = text ?? '';
    p.save(text);
    shrunk.add(p);
    over = full();
  };
  const toOneLine = (list: Part[]): void => {
    for (const p of list) if (over) change(p);
  };
  const bitByBit = (list: Part[]): void => {
    while (over) {
      const [longest] = [...list].sort((a, b) => weight(b.text) - weight(a.text));
      if (!longest || longest.text.length < 1000) return;
      change(longest, withoutItsEnd(longest.text));
    }
  };
  const start = conv.map((m) => Boolean(m.request)).lastIndexOf(true);
  if (diag) {
    const here = parts.filter((p) => p.at >= start);
    toOneLine(parts.filter((p) => p.at < start));
    bitByBit(here);
    toOneLine(here.filter((p) => !p.file).slice(0, -2));
  } else {
    const latest = parts.filter((p) => (p.file ? p.at === start : results.indexOf(p) >= results.length - 2));
    toOneLine(parts.filter((p) => !latest.includes(p)));
    bitByBit(latest);
  }
  return shrunk.size;
}
