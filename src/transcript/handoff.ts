import { heldLine } from '../brains/gate';
import { maskedLine, maskSecrets } from '../secrets/filter';
import type { AssistantItem, CardItem, ThreadItem, ToolItem } from '../shared/protocol';
import { MODE_LABEL } from '../shared/protocol';
import { visibleText } from '../shared/think';
import { attachedTo, changesTable, closeFences, fileOf, SessionRecord } from './record';
import { clock, day } from './slug';

/** The one LLM call of a handoff: a short paragraph, from the conversation only. */
export const HANDOFF_SYSTEM = [
  'You write one section of a handoff document for a software project: "Architecture and approach".',
  'From the conversation below, describe in 3 to 6 sentences how the code is organised where the work happened, and which approach was taken, so another developer or model can carry on.',
  "Use only facts from the conversation. Don't invent file names, and don't list the changes one by one: the document already has a table of them.",
  'Reply with the paragraph only: no heading, no list, no code block.',
].join('\n');

export interface HandoffInput {
  record: SessionRecord;
  items: readonly ThreadItem[];
  /** the paragraph from the model, or why there is none */
  approach: { text: string } | { missing: string };
  written: Date;
  /** "src/auth/ (pinned), package.json (pinned)" or "the whole workspace" */
  focus: string;
  /** a link to the transcript, relative to the handoff document */
  transcriptLink?: string;
  /** the notes in the chat that stay in the user's network */
  localNotes?: Iterable<string>;
}

/** The plan an approved or open plan card belongs to: the reply right before it. */
function planBefore(items: readonly ThreadItem[], card: CardItem): string | undefined {
  const i = items.indexOf(card);
  for (let j = i - 1; j >= 0; j--) {
    const it = items[j];
    if (it.kind === 'assistant') return visibleText(it.text).text.trim() || undefined;
    if (it.kind === 'user') return undefined;
  }
  return undefined;
}

function planSteps(plan: string): string[] {
  return plan
    .split('\n')
    .map((l) => /^\s*\d+[.)]\s+(.+)$/.exec(l)?.[1]?.trim())
    .filter((s): s is string => Boolean(s));
}

/** The last plan, and whether it was built: a plan counts as open until a later card builds it. */
function lastPlan(items: readonly ThreadItem[]): { text: string; built: boolean } | undefined {
  const cards = items.filter((i): i is CardItem => i.kind === 'card' && i.card === 'plan');
  const last = cards[cards.length - 1];
  if (!last) return undefined;
  const text = planBefore(items, last);
  return text ? { text, built: last.choice === 'build' } : undefined;
}

/** The request that didn't get a complete answer, if the chat ended that way. */
function unfinished(items: readonly ThreadItem[]): string | undefined {
  const lastUser = [...items].reverse().find((i) => i.kind === 'user');
  const last = [...items].reverse().find((i) => i.kind === 'assistant' || i.kind === 'user');
  if (!lastUser || lastUser.kind !== 'user' || !last) return undefined;
  if (last.kind === 'user' || (last as AssistantItem).status === 'error' || (last as AssistantItem).status === 'stopped') return lastUser.text.trim();
  return undefined;
}

/** What was said, masked by itself: behind "> " or a name, the filter wouldn't find a line such as "password: …". */
const masked = (text: string): string => maskSecrets(text.trim()).text;

const quote = (text: string): string[] => masked(text).split('\n').map((l) => (l ? `> ${l}` : '>'));

/**
 * The handoff document (ARCHITECTURE.md, section 16). Everything but the "Architecture and
 * approach" paragraph is built here from the session, so it is right even when no model answers.
 */
export function renderHandoff(h: HandoffInput): string {
  const { record, items } = h;
  const m = record.meta;
  const goal = items.find((i) => i.kind === 'user');
  const plan = lastPlan(items);
  const rows = record.changes(items);
  const applied = rows.filter((r) => r.status === 'Applied' || r.status === 'Applied in Auto');
  const tools = items.filter((i): i is ToolItem => i.kind === 'tool');
  const read = [...new Set(tools.filter((t) => t.tool === 'read_file' && t.state === 'done').map(fileOf))].filter((f) => !applied.some((r) => r.file === f));
  const commands = tools.filter((t) => (t.tool === 'run_command' || t.tool === 'run_diag_script') && (t.state === 'done' || t.state === 'error'));
  const errors = record.errors(items);
  const rejected = rows.filter((r) => r.status === 'Rejected' || r.status === 'Kept');
  const undone = rows.filter((r) => r.status === 'Undone');
  const open = unfinished(items);
  const attached = attachedTo(items);

  const lines: string[] = [
    `# Handoff · ${m.slug}`,
    `From the AutomCode session of ${day(m.started)} ${clock(m.started)}, written ${day(h.written)} ${clock(h.written)}.`,
    '',
    `Model: ${m.model} · Endpoint: ${m.endpoint}${h.transcriptLink ? ` · Transcript: [${h.transcriptLink.split('/').pop()}](${h.transcriptLink})` : ''}`,
    '',
    ...heldLine(h.localNotes ?? []),
    '## Goal',
    '',
    ...(goal?.kind === 'user' ? quote(goal.text) : ['Not stated.']),
  ];
  if (plan?.built) lines.push('', '### Approved plan', '', closeFences(plan.text));

  lines.push('', '## Architecture and approach', '');
  if ('text' in h.approach) lines.push(closeFences(h.approach.text.trim()));
  else lines.push(`_Not written: ${h.approach.missing} Write it yourself, or create the handoff again once the model answers._`);

  lines.push('', '## Focus and key files', '', `- Focus: ${h.focus}`);
  if (applied.length) lines.push(`- Changed: ${applied.map((r) => `${r.file} (${r.change})`).join(', ')}`);
  if (read.length) lines.push(`- Read: ${read.slice(0, 12).join(', ')}${read.length > 12 ? `, and ${read.length - 12} more` : ''}`);
  if (attached) lines.push(`- Attached: ${attached}`);

  lines.push('', '## Done', '');
  if (applied.length) lines.push(...changesTable(applied));
  else lines.push('No files were changed.');
  if (commands.length) {
    lines.push('', 'Commands run:');
    for (const c of commands) lines.push(`- ${record.toolLine(c)}`);
  }

  lines.push('', '## Decisions', '');
  lines.push(...(record.decisions.length ? record.decisions.map((d) => `- ${clock(d.at)} ${d.text}`) : ['None.']));

  lines.push('', '## Open points', '');
  const points: string[] = [];
  if (plan && !plan.built) {
    const steps = planSteps(plan.text);
    points.push(steps.length ? `The last plan wasn't built yet. Its steps:\n${steps.map((s, i) => `   ${i + 1}. ${s}`).join('\n')}` : "The last plan wasn't built yet.");
  }
  if (open) points.push(`The last request didn't get a complete answer: "${maskedLine(open, 200)}"`);
  for (const r of rejected) points.push(`${r.status === 'Kept' ? 'Not deleted' : 'Rejected'}: ${r.file} (${r.change})`);
  for (const r of undone) points.push(`Undone: ${r.file} (${r.change}), checkpoint ${r.checkpoint}`);
  for (const e of errors) points.push(`Error at ${clock(e.at)}: ${e.text}`);
  lines.push(...(points.length ? points.map((p) => `- ${p}`) : ['None that AutomCode noticed.']));

  lines.push('', '## Suggested next steps', '');
  const next: string[] = [];
  if (plan && !plan.built) next.push('Build the plan: switch to Build and ask AutomCode to carry it out.');
  if (open) next.push('Send the last request again.');
  if (rejected.length) next.push('Decide what to do about the changes that were turned down.');
  if (errors.length) next.push('Look into the errors under Open points.');
  if (applied.length) next.push('Review the changes, for example with git diff, and run the tests.');
  next.push('To carry on in a new chat, open this file and run "AutomCode: Use as Context".');
  lines.push(...next.map((s, i) => `${i + 1}. ${s}`), '');
  return maskSecrets(lines.join('\n')).text;
}

/**
 * The conversation as the handoff paragraph's model reads it: requests, replies and one line per
 * tool step, masked. Too long, it keeps the start (the goal) and the most recent part.
 */
export function conversationText(record: SessionRecord, items: readonly ThreadItem[], maxChars: number): string {
  const parts: string[] = [];
  for (const it of items) {
    if (it.kind === 'user') parts.push(`User (${MODE_LABEL[it.mode]}): ${masked(it.text)}${it.files?.length ? `\n(attached: ${attachedTo([it])})` : ''}`);
    else if (it.kind === 'assistant') {
      const text = masked(visibleText(it.text).text);
      if (text) parts.push(`AutomCode: ${text}`);
    } else if (it.kind === 'tool') parts.push(`- ${record.toolLine(it)}`);
  }
  const all = maskSecrets(parts.join('\n\n')).text;
  if (all.length <= maxChars) return all;
  const head = Math.floor(maxChars * 0.2);
  const tail = maxChars - head;
  return `${all.slice(0, head)}\n\n[… ${all.length - maxChars} characters left out …]\n\n${all.slice(all.length - tail)}`;
}
