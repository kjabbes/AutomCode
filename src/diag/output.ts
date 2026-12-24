/** Gaps between columns shrink to this many spaces. */
const GAP = 2;
/** Behind this column nothing is squeezed: no table is wider. */
const MAX_WIDTH = 1000;
/** PowerShell's own window. A wider table comes from the 400 columns that `readable` gives it (exec/run.ts). */
const WINDOW = 120;
/** The line under a table's headings: two groups of dashes or more. */
const UNDERLINE = /^ *-+(?: +-+)+ *$/m;

function squeezeBlock(block: string): string {
  const lines = block.split('\n');
  const width = Math.min(MAX_WIDTH, Math.max(...lines.map((l) => l.length)));
  const drop = new Set<number>();
  let started = false;
  let blanks = 0;
  for (let i = 0; i < width; i++) {
    if (lines.every((l) => (l[i] ?? ' ') === ' ')) blanks++;
    else [started, blanks] = [true, 0];
    if (started && blanks > GAP) drop.add(i);
  }
  return drop.size === 0 ? block : lines.map((l) => l.split('').filter((_, i) => !drop.has(i)).join('')).join('\n');
}

const trimLines = (text: string): string => text.replace(/[ \t]+$/gm, '');

/** Changes the blocks of text between empty lines. */
const eachBlock = (text: string, change: (block: string) => string): string =>
  text
    .split(/(\n{2,})/)
    .map((part) => (part.trim() ? change(part) : part))
    .join('');

/**
 * Takes the padding out of printed tables, which would use up the model's context: columns of spaces
 * that go through a whole block of lines shrink to two, and no line ends in spaces. The columns stay
 * lined up, so an empty cell is still seen as one. The indentation of a block stays as it is.
 */
export function squeeze(text: string): string {
  return eachBlock(trimLines(text), squeezeBlock);
}

/**
 * The same, but only for tables wider than PowerShell's own window. A command also prints files and
 * diffs, where every space counts, so all other text stays as it is.
 */
export function squeezeWideTables(text: string): string {
  return eachBlock(text, (block) =>
    UNDERLINE.test(block) && block.split('\n').some((l) => l.length > WINDOW) ? squeezeBlock(trimLines(block)) : block,
  );
}
