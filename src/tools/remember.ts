import { FlaggedNote, Note, notesIn, sameNote, wholeNote, withNote } from '../context/notes';
import { readIfExists } from '../edits/checkpoints';
import { decodeText } from '../edits/text';
import { maskSecretsKeepingLines } from '../secrets/filter';
import { FLAG_LABEL, ticked } from '../shared/protocol';
import { plural } from '../shared/text';
import { alwaysAsks, fail, stopped, ToolEnv, ToolOutcome } from './env';
import { Change, proposeChange, settleUnsaved, writeChange } from './change';

/** In Auto, one older note is replaced without a card. Several at once can be a mistake of the model. */
const MAX_IN_AUTO = 1;

/**
 * /remember: adds a note to the project notes, and replaces the older ones that it corrects. `compare` says which
 * ones those are; it is only asked when there are any. The user typed the command, so adding needs no card,
 * but replacing something does, as every change: in Auto only when it is outside the focus or several.
 */
export async function rememberNote(note: string, file: string, env: ToolEnv, compare: (old: Note[]) => Promise<{ flagged: FlaggedNote[]; problem?: string }>): Promise<ToolOutcome> {
  const label = env.place.label(file);
  // first, so the note is compared with what stands in the editor
  const unsaved = await settleUnsaved({ abs: file, rel: label, label }, env);
  if (unsaved) return unsaved;
  const before = await readIfExists(file);
  const format = before ? decodeText(before) : ({ ok: true, text: '', eol: env.newFileEol, bom: false } as const);
  if (!format.ok) return fail(format.reason);
  // masked, for the model and the chat; the lines stay the same, and only their numbers go into the change
  const old = notesIn(maskSecretsKeepingLines(format.text));
  const twin = old.find((n) => sameNote(n.text, note));
  if (twin) return { content: '', state: 'done', meta: 'already there', details: `${label} says already:\n- ${wholeNote(twin)}` };

  let flagged: FlaggedNote[] = [];
  let problem: string | undefined;
  if (old.length > 0) {
    env.update({ meta: `comparing with ${plural(old.length, 'older note')}…` });
    ({ flagged, problem } = await compare(old));
    if (env.signal.aborted) return stopped();
  }
  const changeWith = (replaced: readonly FlaggedNote[]): Change => ({ abs: file, rel: label, label, before, beforeText: format.text, afterText: withNote(format.text, note, replaced), format });
  let change = changeWith(flagged);
  let { meta } = proposeChange(change, env);

  const mayInAuto = flagged.length <= MAX_IN_AUTO && (await env.focus.contains(file)) && !(await alwaysAsks(file, env));
  let byItself = env.auto && mayInAuto;
  if (flagged.length > 0 && !byItself) {
    const d = await env.ask({ type: 'notes', path: label, note, old: flagged.map((f) => ({ text: wholeNote(f.note), why: f.why })) }, () => (mayInAuto ? 'apply' : undefined));
    if (d.choice === 'stop') return stopped();
    byItself = d.auto === true;
    if (d.choice !== 'apply' && d.choice !== 'both') return { content: '', state: 'rejected', meta: 'not saved' };
    const replaced = d.choice === 'apply' ? ticked(flagged, d.text) : [];
    if (replaced.length < flagged.length) {
      flagged = replaced;
      change = changeWith(flagged);
      ({ meta } = proposeChange(change, env));
    }
  }
  const written = await writeChange(change, 'Send the note again.', env);
  if ('state' in written) return written;
  const done: ToolOutcome = { content: '', state: 'done', meta, notice: problem, checkpoint: written.checkpoint };
  if (flagged.length === 0) return done;
  const replaced = flagged.map((f) => `${wholeNote(f.note)} (${FLAG_LABEL[f.why].toLowerCase()})`);
  // without a card, the user hasn't seen the older note
  const said = byItself ? `Replaced in ${label}: ${replaced.join(', ')}.` : undefined;
  return {
    ...done,
    meta: `${meta} · replaced ${plural(flagged.length, 'older note')}`,
    details: `Replaced in ${label}:\n${replaced.map((r) => `- ${r}`).join('\n')}`,
    notice: [said, problem].filter(Boolean).join(' ') || undefined,
  };
}
