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
  const width = Math.min(MAX_WIDTH, lines.reduce((n, l) => Math.max(n, l.length), 0));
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

/** Without the spaces at the end of each line. It begins only at the first of a row, or a long one would take minutes. */
const trimLines = (text: string): string => text.replace(/(?<![ \t])[ \t]+$/gm, '');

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

/**
 * An object that PowerShell printed in place of its values, such as MSFT_DNSClientServerAddress (Name = "1", …)
 * or System.String[]. Models fill such a gap with values they make up, so a result points it out.
 */
export function unshown(text: string): string | undefined {
  return /\b(?:(?:CIM|MSFT|Win32)_\w+(?=(?:: [^\n(]{1,80})? \(\w+ = )|System\.(?:\w+\.)*\w+\[\]|System\.Collections\.(?:Hashtable|DictionaryEntry)|Microsoft\.Management\.Infrastructure\.CimInstance)/.exec(text)?.[0];
}

/**
 * What PowerShell adds to an error: the place in the script, the code there, and two lines of categories. In every language.
 * PowerShell 7 writes these two without an indent, and no empty line behind the error.
 */
const PLACE = String.raw`\n([^\n]*):(\d+) [^\s:]+:\d+(?:\n\+ [^\n]*){1,2}\n {0,4}\+ CategoryInfo +: `;
const REST = String.raw`[^\n]*\n {0,4}\+ FullyQualifiedErrorId : [^\n]*`;
const ERROR = new RegExp(PLACE + REST, 'g');
const NO_SUCH_THING = new RegExp(String.raw`(?<![^\n])[^\n]*${PLACE}ObjectNotFound: (?![^\n]*CommandNotFoundException)${REST}`, 'g');

/** An error takes PowerShell six lines, and only the first says what is wrong: of the others, "(line 3)" stays. */
export const shortErrors = (text: string): string =>
  text.replace(ERROR, (_, file: string, line: string) => (file.endsWith('.ps1') ? ` (line ${line})` : ''));

/** True when a script printed nothing, or only errors which say that something doesn't exist, such as an event. */
export const foundNothing = (output: string): boolean => !output.replace(NO_SUCH_THING, '').trim();
