import { countMasked, MASK, maskSecrets, maskSecretsKeepingLines, secretsIn } from '../secrets/filter';
import { oneLine } from '../shared/text';
import { toLf } from './text';

export interface EditBlock {
  search: string;
  replace: string;
}

export type ApplyResult = { ok: true; text: string } | { ok: false; index: number; error: string };

type OneResult = { ok: true; text: string } | { ok: false; error: string };

function indexesOf(text: string, needle: string): number[] {
  const out: number[] = [];
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) out.push(i);
  return out;
}

const lineAt = (text: string, offset: number): number => text.slice(0, offset).split('\n').length;

function trimBlankEdges(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === '') start++;
  while (end > start && lines[end - 1].trim() === '') end--;
  return lines.slice(start, end);
}

const lead = (line: string): string => /^\s*/.exec(line)?.[0] ?? '';

/**
 * Moves the replacement to the indentation the matched lines actually have. Each indent of the
 * search text maps to the file's indent on the same line; indents only the replacement uses
 * follow the same offset (search unindented by 4) or ratio (2-space search, 4-space file).
 */
function reindent(replace: string[], search: string[], found: string[]): string[] {
  const map = new Map<string, string>();
  search.forEach((s, i) => {
    if (s.trim() !== '' && found[i] !== undefined && !map.has(lead(s))) map.set(lead(s), lead(found[i]));
  });
  const pairs = [...map];
  if (pairs.every(([a, b]) => a === b)) return replace;
  const unit = found.some((l) => lead(l).includes('\t')) ? '\t' : ' ';
  const offsets = new Set(pairs.map(([a, b]) => b.length - a.length));
  const scaled = pairs.filter(([a]) => a.length > 0);
  const ratio = scaled.length > 0 ? scaled[0][1].length / scaled[0][0].length : undefined;
  const sameRatio = ratio !== undefined && scaled.every(([a, b]) => b.length === a.length * ratio) && pairs.every(([a, b]) => a.length > 0 || b.length === 0);
  return replace.map((l) => {
    if (l.trim() === '') return l;
    const indent = lead(l);
    const mapped = map.get(indent);
    if (mapped !== undefined) return mapped + l.slice(indent.length);
    let width: number | undefined;
    if (offsets.size === 1) width = indent.length + [...offsets][0];
    else if (sameRatio) width = Math.round(indent.length * (ratio as number));
    return width === undefined ? l : unit.repeat(Math.max(0, width)) + l.slice(indent.length);
  });
}

/** The lines at which these lines stand in the file, whatever their indentation and spacing. */
function placesOf(search: string[], file: string[]): number[] {
  const wanted = search.map(oneLine);
  const have = file.map(oneLine);
  return have.flatMap((_, i) => (i + wanted.length <= have.length && wanted.every((l, j) => have[i + j] === l) ? [i] : []));
}

/**
 * The lines of a file as the model saw them, with «masked» for each secret, and what each of them stands for in the file: a
 * private key is one line for all of its rows.
 */
function asSeen(text: string): { seen: string[]; own: string[] } {
  const rows = text.split('\n');
  const seen = maskSecrets(text).text.split('\n');
  let next = 0;
  const own = seen.map((line) => {
    const from = next++;
    if (line.includes(`${MASK}-----END `)) while (next < rows.length && !rows[next - 1].includes('-----END ')) next++;
    return rows.slice(from, next).join('\n');
  });
  return next === rows.length ? { seen, own } : { seen: [], own: [] };
}

/**
 * The new text with the file's own line for each line that the model copied, so a line with «masked» in it keeps its value.
 * One that the new text leaves out goes out of the file. One that it changes can't be written, because the model doesn't know
 * the value: then the answer is what to do instead.
 */
function withValues(replace: string[], search: string[], found: string[]): string[] | string {
  const own = new Map<string, string>();
  for (const [i, line] of search.entries()) {
    if (line.includes(MASK) && own.has(line.trim())) return `The search text has the line "${line.trim()}" twice, and their secret values can't be told apart. Make an edit for each of them.`;
    own.set(line.trim(), found[i]);
  }
  const lines = replace.map((l) => {
    const line = own.get(l.trim());
    if (l.includes(MASK)) own.delete(l.trim()); // a second copy is a new line and keeps the mark: applyChange refuses it
    // the rows of a private key move together
    return line === undefined ? l : `\n${line}`.replaceAll(`\n${lead(line)}`, `\n${lead(l)}`).slice(1);
  });
  const changed = [...own.keys()].find((l) => l.includes(MASK));
  if (changed === undefined || !lines.some((l) => l.includes(MASK))) return lines;
  return `The new text has the line "${changed}" in another way, but you don't know its secret value. Copy the line as it is, or leave it out and it goes out of the file. To change another part of it, search only for that part.`;
}

/**
 * What a change does to the secret values of a file. `gone`: how many are no longer there. `shown`: the model could read one now,
 * or a part of it, because its edits took away what the value was masked for, such as its name. What it wrote itself isn't news
 * to it, so new text for the whole file, which has no edits, shows nothing.
 */
export function secretsAfter(before: string, after: string, edits: EditBlock[] = []): { shown: boolean; gone: number } {
  const seen = maskSecretsKeepingLines(before);
  if (seen === before) return { shown: false, gone: 0 };
  const now = maskSecretsKeepingLines(after);
  const known = new Set(seen.split('\n'));
  const lines = after.split('\n');
  const changed = now.split('\n').flatMap((line, n) => (known.has(line) ? [] : [{ line, own: lines[n] }]));
  /** the lines that the change wrote, as the model would see them and as they are */
  const [fresh, own] = [changed.map((l) => l.line).join('\n'), changed.map((l) => l.own).join('\n')];
  const hidden = secretsIn(own, fresh);
  const times = (text: string, value: string): number => text.split(value).length - 1;
  const shown = edits.length > 0 && secretsIn(before, seen).some((value) => {
    if (value.trim().length <= 3 || edits.some((e) => toLf(e.replace).includes(value))) return false;
    if (fresh.includes(value) && !seen.includes(value)) return true;
    // it stands somewhere where neither all of it can be read nor all of it is masked: so a part shows
    return times(own, value) > times(fresh, value) + hidden.reduce((n, h) => n + times(h, value), 0);
  });
  return { shown, gone: countMasked(seen) - countMasked(now) };
}

/**
 * Shows the region of the file most like the search text, so the model can retry. The file is
 * masked first, as everywhere the model reads it (a private key's body too, whose BEGIN line may
 * lie above the region), and the lines carry no numbers, which small models copy into the search.
 */
function closest(text: string, search: string[]): string {
  const wanted = search.map(oneLine);
  if (wanted.every((l) => l === '')) return '';
  const fileLines = maskSecretsKeepingLines(text).split('\n');
  const have = fileLines.map(oneLine); // once: the loops come back to each line for every search line
  let best = -1;
  let bestScore = 0;
  for (let i = 0; i < have.length; i++) {
    let score = 0;
    for (let j = 0; j < wanted.length && i + j < have.length; j++) {
      if (have[i + j] !== '' && have[i + j] === wanted[j]) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  if (best < 0) return '';
  const from = Math.max(0, best - 2);
  const to = Math.min(fileLines.length, best + search.length + 2);
  const region = fileLines.slice(from, to).join('\n');
  const masked = region.split('\n').some((l) => l.trim() === MASK)
    ? `\nThe lines that are only ${MASK} are a private key. Take it into the search text in one line, as read_file shows it, or leave it out.`
    : region.includes(MASK)
      ? `\n${MASK} hides a secret value: take its line whole into the search text, or leave it out.`
      : '';
  return `\nThe closest match is at lines ${best + 1}-${Math.min(fileLines.length, best + search.length)}. Lines ${from + 1}-${to} as they are in the file:\n${region}${masked}`;
}

function applyOne(text: string, block: EditBlock, showClosest: boolean): OneResult {
  const search = toLf(block.search);
  const replace = toLf(block.replace);
  if (search.trim() === '') {
    return { ok: false, error: 'The search text is empty. Use write_file to create a file or to replace all of it.' };
  }
  // whether the text is there doesn't matter then, and the answer would tell whether a guess at a masked value is right
  if (search === replace) return { ok: true, text };

  // 1. exact match
  const hits = indexesOf(text, search);
  if (hits.length === 1) return { ok: true, text: text.slice(0, hits[0]) + replace + text.slice(hits[0] + search.length) };
  if (hits.length > 1) {
    const lines = hits.slice(0, 8).map((h) => lineAt(text, h));
    return { ok: false, error: `The search text appears ${hits.length} times (lines ${lines.join(', ')}). Include more surrounding lines so it matches once.` };
  }

  // 2. line by line, ignoring indentation and spacing, also in the file as the model saw it: with «masked» for each secret
  let fileLines = text.split('\n');
  const searchLines = trimBlankEdges(search.split('\n'));
  let matches = placesOf(searchLines, fileLines);
  const masked = matches.length === 0 && search.includes(MASK);
  if (masked) {
    const { seen, own } = asSeen(text);
    fileLines = own;
    matches = placesOf(searchLines, seen);
  }
  if (matches.length === 1) {
    const start = matches[0];
    const found = fileLines.slice(start, start + searchLines.length);
    const moved = reindent(trimBlankEdges(replace.split('\n')), searchLines, found);
    const replaceLines = masked ? withValues(moved, searchLines, found) : moved;
    if (typeof replaceLines === 'string') return { ok: false, error: replaceLines };
    const out = [...fileLines.slice(0, start), ...replaceLines, ...fileLines.slice(start + searchLines.length)];
    return { ok: true, text: out.join('\n') };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      error: `The search text appears ${matches.length} times (lines ${matches.slice(0, 8).map((m) => m + 1).join(', ')}). Include more surrounding lines so it matches once.`,
    };
  }
  return { ok: false, error: `The search text wasn't found.${showClosest ? closest(text, searchLines) : ''}` };
}

/**
 * Applies all blocks in order, or none: the first failure returns the error and the text is unchanged.
 * showClosest false leaves the closest region out of a miss: for a file that may hold secrets.
 */
export function applyEdits(text: string, edits: EditBlock[], showClosest = true): ApplyResult {
  let current = text;
  for (let i = 0; i < edits.length; i++) {
    const r = applyOne(current, edits[i], showClosest);
    if (!r.ok) return { ok: false, index: i, error: r.error };
    current = r.text;
  }
  return { ok: true, text: current };
}
