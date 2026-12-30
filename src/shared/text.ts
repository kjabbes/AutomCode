// Small things that the extension, the thread that reads documents and the chat page all do with text.

/** "1 file", "3 files" */
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "a, b, c and 4 more" */
export const few = (names: readonly string[], most: number): string => names.slice(0, most).join(', ') + (names.length > most ? ` and ${names.length - most} more` : '');

/** The same words on one line. */
export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The first characters of a name. An emoji counts as one, so none is cut in half. */
export const firstOf = (text: string, count: number): string => [...text].slice(0, count).join('');

/** A text that is too long ends in "…", and not in half an emoji. */
export const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '').trimEnd()}…` : text);

/** For a regular expression that looks for the text as it is. */
export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Where a text begins to go round in a circle, as small models do at times: it ends in the same part to the letter, three
 * times or more and over `chars` characters in all. Returns the end of the first round, since what follows says nothing new.
 */
export function loopIn(text: string, chars: number): number | undefined {
  // long enough for a line that a round has twice
  const end = text.slice(-250);
  const before = text.lastIndexOf(end, text.length - end.length - 1);
  if (before < 0) return undefined;
  const round = text.length - end.length - before;
  let start = text.length - Math.max(chars, round * 3);
  if (start < 0 || text.slice(start + round) !== text.slice(start, -round)) return undefined;
  while (start > 0 && text[start - 1] === text[start - 1 + round]) start--;
  const first = start + round;
  // what stands before it can end like a round does, so the first round goes on to the end of its line, or else of its sentence or word
  for (const end of [/\n/g, /(?<=[.!?])\s|(?<=[。！？])/g, /\s/g]) {
    end.lastIndex = first - 1;
    const at = end.exec(text)?.index;
    if (at !== undefined) return Math.max(first, at);
  }
  return first;
}

/** What an error says. */
export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
