// Small things that the extension, the thread that reads documents and the chat page all do with text.

/** "1 file", "3 files" */
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** For a regular expression that looks for the text as it is. */
export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
