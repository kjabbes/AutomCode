/** Gaps between columns shrink to this many spaces. */
const GAP = 2;
/** Behind this column nothing is squeezed: no table is wider. */
const MAX_WIDTH = 1000;

/**
 * Takes the padding out of printed tables, which would use up the model's context: columns of spaces
 * that go through a whole block of lines shrink to two, and no line ends in spaces. The columns stay
 * lined up, so an empty cell is still seen as one. The indentation of a block stays as it is.
 */
export function squeeze(text: string): string {
  const squeezeBlock = (block: string): string => {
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
  };
  return text
    .replace(/[ \t]+$/gm, '')
    .split(/(\n{2,})/)
    .map((part) => (part.trim() ? squeezeBlock(part) : part))
    .join('');
}
