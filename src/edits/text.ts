import { MASK } from '../secrets/filter';

/** A text file split into what the model sees (LF text) and what must survive a write (EOL, BOM). */
export interface TextFile {
  /** content with \n line endings and without a BOM */
  text: string;
  eol: '\n' | '\r\n';
  bom: boolean;
}

export type DecodeResult = ({ ok: true } & TextFile) | { ok: false; reason: string };

/** Decodes UTF-8 (with or without BOM). Other encodings are refused, so a write can't corrupt them. */
export function decodeText(buf: Buffer): DecodeResult {
  if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) {
    return { ok: false, reason: 'The file is UTF-16 encoded; AutomCode only edits UTF-8 files.' };
  }
  let s = buf.toString('utf8');
  if (s.includes('\uFFFD') && !buf.includes(Buffer.from([0xef, 0xbf, 0xbd]))) {
    return { ok: false, reason: "The file isn't valid UTF-8; AutomCode only edits UTF-8 files." };
  }
  const bom = s.charCodeAt(0) === 0xfeff;
  if (bom) s = s.slice(1);
  const crlf = s.match(/\r\n/g)?.length ?? 0;
  const lf = (s.match(/\n/g)?.length ?? 0) - crlf;
  return { ok: true, text: s.replace(/\r\n/g, '\n'), eol: crlf > lf ? '\r\n' : '\n', bom };
}

/** Writes LF text back with the file's own line endings and BOM. */
export function encodeText(text: string, format: { eol: '\n' | '\r\n'; bom: boolean }): Buffer {
  let s = text.replace(/\r\n/g, '\n');
  if (format.eol === '\r\n') s = s.replace(/\n/g, '\r\n');
  return Buffer.from((format.bom ? '\uFEFF' : '') + s, 'utf8');
}

export function toLf(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export function countLines(text: string): number {
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/**
 * Lines that stand for code the model left out ("// ... rest of the file unchanged").
 * Writing them would delete that code, so such writes are refused.
 */
const PLACEHOLDERS = [
  /^\s*(?:\/\/|#|\/\*+|\*|<!--|--|;|')\s*(?:\.\.\.|…)\s*(?:the\s+)?(?:rest|remaining|existing|unchanged|other|previous|same|more|omitted|original)\b/i,
  /^\s*(?:\/\/|#|\/\*+|\*|<!--|--|;|')\s*(?:\.\.\.|…)\s*(?:\*\/|-->)?\s*$/,
  /^\s*(?:\/\/|#|\/\*+|<!--|--|;|')\s*(?:rest of (?:the )?(?:file|code|class|function|method|component)|remaining (?:code|methods|functions)|existing code|(?:code|everything else) (?:unchanged|stays the same|remains the same))\b/i,
  /\(\s*unchanged\s*\)/i,
  /(?:\.\.\.|…)\s*existing code\s*(?:\.\.\.|…)/i,
];

/** The lines of `next` that weren't in `previous` already, trimmed. */
function newLines(next: string, previous: string): string[] {
  const before = new Set(previous.split('\n').map((l) => l.trim()));
  return next
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => !before.has(l));
}

/** Placeholder lines in `next` that weren't in `previous` already. */
export function findPlaceholders(next: string, previous: string): string[] {
  return newLines(next, previous).filter((l) => PLACEHOLDERS.some((p) => p.test(l)));
}

/**
 * Lines in `next` with the mask of a secret value that weren't in `previous` already. The model
 * sees «masked» in place of each secret, so writing such a line would replace the real value.
 */
export function findMaskedLines(next: string, previous: string): string[] {
  return newLines(next, previous).filter((l) => l.includes(MASK));
}
