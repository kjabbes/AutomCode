import type { ConvMessage } from '../agent/loop';
import { maskSecrets } from '../secrets/filter';
import { plural } from '../shared/text';

/** The summary request. Short and plain, like every prompt for small local models. */
export const SUMMARY_SYSTEM = [
  'You summarise the earlier part of a coding conversation between a user and AutomCode, a coding assistant, so the assistant can carry on without it.',
  'Keep what the user wants and their requirements, decisions and their reasons, files read or changed and how, commands run and their results, problems found, and open questions.',
  "Leave out small talk and anything a later message replaced. Don't invent anything.",
  'Write short bullet points, at most 300 words. Reply with the summary only.',
].join('\n');

/** The first line of the message that replaces the summarised turns. */
export const SUMMARY_MARK = '[Earlier conversation, summarised by AutomCode to save space]';

/** How many of the latest requests stay as they are. */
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

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)} […]` : s);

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
      return `User: ${clip(content, 6000)}${files}`;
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
  let total = parts.reduce((n, p) => n + p.length + 2, 0);
  let dropped = 0;
  // the marker counts too, so the earlier summary at the start is never cut
  while (total + (dropped ? marker(dropped).length + 2 : 0) > maxChars && parts.length > keepFirst + 1) {
    total -= parts[keepFirst].length + 2;
    parts.splice(keepFirst, 1);
    dropped++;
  }
  if (dropped) parts.splice(keepFirst, 0, marker(dropped));
  // still too long means one long message is left: its start goes, never the earlier summary
  const head = keepFirst ? parts[0] : '';
  const rest = parts.slice(keepFirst).join('\n\n');
  const room = Math.max(0, maxChars - (head ? head.length + 2 : 0));
  return [head, rest.length > room ? rest.slice(rest.length - room) : rest].filter(Boolean).join('\n\n');
}

/** The message that takes the place of the summarised turns, with the pins named again. */
export function summaryMessage(summary: string, pins: readonly string[]): ConvMessage {
  const pinned = pins.length ? `\n\n[Still pinned: ${pins.join(', ')}]` : '';
  return { role: 'user', content: `${SUMMARY_MARK}\n${summary.trim()}${pinned}`, compacted: true };
}
