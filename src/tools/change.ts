import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ToolArgs } from '../agent/validate';
import { samePath } from '../context/paths';
import { kindOf } from '../context/kinds';
import { isBinaryBuffer } from '../context/tree';
import { type Added, readIfExists } from '../edits/checkpoints';
import { DiffSummary, summarizeDiff } from '../edits/diff';
import { applyEdits, type EditBlock, secretsAfter } from '../edits/matcher';
import { countLines, decodeText, encodeText, findMaskedLines, findPlaceholders, TextFormat, toLf } from '../edits/text';
import { MASK, maskSecrets } from '../secrets/filter';
import { MAX_FILE_BYTES } from '../shared/protocol';
import { plural } from '../shared/text';
import { alwaysAsks, fail, isOutcome, mayHoldSecrets, missing, type Resolved, resolvePath, seenOf, statOrUndefined, stopped, type ToolEnv, type ToolOutcome } from './env';

/** The tools that change a file: the checks before a change, its card, and Undo (ARCHITECTURE.md, section 13). */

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

export async function replaceInFileTool(args: ToolArgs['replace_in_file'], env: ToolEnv): Promise<ToolOutcome> {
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

export async function writeFileTool(args: ToolArgs['write_file'], env: ToolEnv): Promise<ToolOutcome> {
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

export async function deleteFileTool(args: ToolArgs['delete_file'], env: ToolEnv): Promise<ToolOutcome> {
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
