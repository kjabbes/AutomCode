import { MASK, maskSecretsKeepingLines } from '../secrets/filter';
import { toLf } from './text';

export interface EditBlock {
  search: string;
  replace: string;
}

export type ApplyResult = { ok: true; text: string } | { ok: false; index: number; error: string };

type OneResult = { ok: true; text: string } | { ok: false; error: string };

const norm = (line: string): string => line.trim().replace(/\s+/g, ' ');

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

/**
 * Shows the region of the file most like the search text, so the model can retry. The file is
 * masked first, as everywhere the model reads it (a private key's body too, whose BEGIN line may
 * lie above the region), and the lines carry no numbers, which small models copy into the search.
 */
function closest(text: string, search: string[]): string {
  const wanted = search.map(norm);
  if (wanted.every((l) => l === '')) return '';
  const fileLines = maskSecretsKeepingLines(text).split('\n');
  const have = fileLines.map(norm); // once: the loops come back to each line for every search line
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
  const masked = region.includes(MASK) ? `\n${MASK} hides a secret value: leave its line out of the search text.` : '';
  return `\nThe closest match is at lines ${best + 1}-${Math.min(fileLines.length, best + search.length)}. Lines ${from + 1}-${to} as they are in the file:\n${region}${masked}`;
}

function applyOne(text: string, block: EditBlock, showClosest: boolean): OneResult {
  const search = toLf(block.search);
  const replace = toLf(block.replace);
  if (search.trim() === '') {
    return { ok: false, error: 'The search text is empty. Use write_file to create a file or to replace all of it.' };
  }

  // 1. exact match
  const hits = indexesOf(text, search);
  if (hits.length === 1) return { ok: true, text: text.slice(0, hits[0]) + replace + text.slice(hits[0] + search.length) };
  if (hits.length > 1) {
    const lines = hits.slice(0, 8).map((h) => lineAt(text, h));
    return { ok: false, error: `The search text appears ${hits.length} times (lines ${lines.join(', ')}). Include more surrounding lines so it matches once.` };
  }

  // 2. line by line, ignoring indentation and spacing
  const fileLines = text.split('\n');
  const searchLines = trimBlankEdges(search.split('\n'));
  const have = fileLines.map(norm);
  const wanted = searchLines.map(norm);
  const matches: number[] = [];
  for (let i = 0; i + wanted.length <= have.length; i++) {
    let all = true;
    for (let j = 0; j < wanted.length; j++) {
      if (have[i + j] !== wanted[j]) {
        all = false;
        break;
      }
    }
    if (all) matches.push(i);
  }
  if (matches.length === 1) {
    const start = matches[0];
    const found = fileLines.slice(start, start + searchLines.length);
    const replaceLines = reindent(trimBlankEdges(replace.split('\n')), searchLines, found);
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
