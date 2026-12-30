import { isUtf8 } from 'node:buffer';
import { MASK } from '../secrets/filter';
import { diffLines } from './diff';

/** What must survive a write. */
export interface TextFormat {
  /** the line ending of most lines */
  eol: '\n' | '\r\n';
  bom: boolean;
  /** set when the file has both kinds of line ending: its lines, and which of them end in CRLF */
  mixed?: { lines: string[]; crlf: boolean[] };
}

/** A text file split into what the model sees and its format. */
export interface TextFile extends TextFormat {
  /** content with \n line endings and without a BOM */
  text: string;
}

export type DecodeResult = ({ ok: true } & TextFile) | { ok: false; reason: string };

/** Decodes UTF-8 (with or without BOM). Other encodings are refused, so a write can't corrupt them. */
export function decodeText(buf: Buffer): DecodeResult {
  if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) {
    return { ok: false, reason: 'The file is UTF-16 encoded; AutomCode only edits UTF-8 files.' };
  }
  if (!isUtf8(buf)) return { ok: false, reason: "The file isn't valid UTF-8; AutomCode only edits UTF-8 files." };
  let s = buf.toString('utf8');
  const bom = s.charCodeAt(0) === 0xfeff;
  if (bom) s = s.slice(1);
  const crlf = s.match(/\r\n/g)?.length ?? 0;
  const lf = (s.match(/\n/g)?.length ?? 0) - crlf;
  const text = s.replace(/\r\n/g, '\n');
  const mixed = crlf > 0 && lf > 0 ? { lines: text.split('\n'), crlf: s.split('\n').map((l) => l.endsWith('\r')) } : undefined;
  return { ok: true, text, eol: crlf > lf ? '\r\n' : '\n', bom, mixed };
}

/** Writes LF text back with the file's own line endings and BOM. */
export function encodeText(text: string, format: TextFormat): Buffer {
  let s = text.replace(/\r\n/g, '\n');
  if (format.mixed) s = keepLineEndings(s, format.eol, format.mixed);
  else if (format.eol === '\r\n') s = s.replace(/\n/g, '\r\n');
  return Buffer.from((format.bom ? '\uFEFF' : '') + s, 'utf8');
}

/** Each line that was in the file keeps its own ending; a new line gets the usual one. */
function keepLineEndings(text: string, eol: string, before: { lines: string[]; crlf: boolean[] }): string {
  let at = 0;
  let out = '';
  for (const op of diffLines(before.lines, text.split('\n'))) {
    if (op.kind === 'add') out += op.line + eol;
    else if (op.kind === 'eq') out += op.line + (before.crlf[at] ? '\r\n' : at < before.crlf.length - 1 ? '\n' : eol);
    if (op.kind !== 'add') at++;
  }
  // the last line has no ending
  return out.slice(0, out.endsWith('\r\n') ? -2 : -1);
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
  /^\s*(?:\/\/|#|\/\*+|\*|<!--|--|;|')\s*(?:\.\.\.|…)\s*(?:(?:\*\/|-->)\s*)?$/,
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
