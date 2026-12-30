import path from 'node:path';
import type { DocumentFormat } from '../documents/text';
import { directoryOf } from '../documents/zip';
import { isBinaryBuffer } from './tree';

// What a file holds. Its content says it, because a name can be wrong, or say nothing (ARCHITECTURE.md, section 14.4).

/** `label`: "PNG picture", "PDF document", "Word document", "text file", "MP4 file" */
export type Kind =
  | { sort: 'text'; label: string; text: string }
  | { sort: 'document'; label: string; format: DocumentFormat }
  | { sort: 'picture' | 'other'; label: string };

const at = (buf: Buffer, offset: number, text: string): boolean => buf.toString('latin1', offset, offset + text.length) === text;

/** Pictures, by their first bytes. An SVG is text. */
const PICTURES: [string, (b: Buffer) => boolean][] = [
  ['PNG', (b) => at(b, 0, '\x89PNG\r\n\x1a\n')],
  ['JPEG', (b) => at(b, 0, '\xff\xd8\xff')],
  ['GIF', (b) => at(b, 0, 'GIF87a') || at(b, 0, 'GIF89a')],
  ['WebP', (b) => at(b, 0, 'RIFF') && at(b, 8, 'WEBP')],
  // the four empty bytes keep out a text that starts with BM
  ['BMP', (b) => at(b, 0, 'BM') && at(b, 6, '\0\0\0\0')],
  ['ICO', (b) => at(b, 0, '\0\0\x01\0') && b[4] > 0],
  ['TIFF', (b) => at(b, 0, 'II*\0') || at(b, 0, 'MM\0*')],
  ['AVIF', (b) => at(b, 4, 'ftypavif') || at(b, 4, 'ftypavis')],
  ['HEIC', (b) => ['ftyphei', 'ftyphev', 'ftypmif1', 'ftypmsf1'].some((t) => at(b, 4, t))],
];

/** Pictures that the chat page can't open either, so no model gets to see them. */
const NOT_OPENED = new Set(['TIFF', 'HEIC']);

/** What is in a ZIP, by the name of one of its parts, and how AutomCode reads it, if it does. */
const ZIP_PARTS: [string, string, DocumentFormat?][] = [
  ['word/document', 'Word document', 'word'],
  ['xl/workbook.bin', 'Excel workbook in the binary format'],
  ['xl/workbook', 'Excel workbook', 'excel'],
  ['ppt/presentation', 'PowerPoint presentation', 'powerpoint'],
  ['opendocument.text', 'OpenDocument text'],
  ['opendocument.spreadsheet', 'OpenDocument spreadsheet'],
  ['opendocument.presentation', 'OpenDocument presentation'],
];

/** The same for the file format of older Office versions, whose names are in UTF-16. New documents with a password have it too. */
const OLE_PARTS: [string, string][] = [
  ['EncryptedPackage', 'Office document with a password'],
  ['WordDocument', 'Word document in the old format'],
  ['Workbook', 'Excel workbook in the old format'],
  ['PowerPoint Document', 'PowerPoint presentation in the old format'],
];

/**
 * Where a ZIP names its parts: in the directory at its end. A part can be a ZIP of its own, with other names in it: the
 * workbook behind a chart, or the documents in an archive. An OpenDocument file says at its start what it is.
 */
function zipNames(buf: Buffer): Buffer {
  return at(buf, 30, 'mimetype') ? buf.subarray(30, 100) : buf.subarray(directoryOf(buf) ?? 0);
}

/** `name` is only asked when the content says nothing. */
export function kindOf(buf: Buffer, name: string): Kind {
  const picture = PICTURES.find(([, is]) => is(buf))?.[0];
  if (picture) return { sort: NOT_OPENED.has(picture) ? 'other' : 'picture', label: `${picture} picture` };
  if (/^(?:\xef\xbb\xbf)?\s*%PDF-/.test(buf.toString('latin1', 0, 64))) return { sort: 'document', label: 'PDF document', format: 'pdf' };
  if (at(buf, 0, 'PK\x03\x04')) {
    const names = zipNames(buf);
    const [, label, format] = ZIP_PARTS.find(([part]) => names.includes(part)) ?? ['', 'ZIP archive'];
    return format ? { sort: 'document', label, format } : { sort: 'other', label };
  }
  if (at(buf, 0, '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1')) return { sort: 'other', label: OLE_PARTS.find(([part]) => buf.includes(part, 0, 'utf16le'))?.[1] ?? 'Office document in the old format' };
  const text = textOf(buf);
  if (text !== undefined) return { sort: 'text', label: 'text file', text };
  const ext = path.extname(name).slice(1).toUpperCase();
  return { sort: 'other', label: ext ? `${ext} file` : 'binary file' };
}

/** 0x80 to 0x9F in Windows-1252. The rest is as in Latin-1. */
const WINDOWS_1252 = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ';

/** Nearly no control characters, apart from those that a terminal prints, and no halves of characters. */
function looksLikeText(text: string): boolean {
  const start = text.slice(0, 8192);
  return (start.match(/[\0-\x06\x0e-\x1a\x1c-\x1f\x7f\p{Cs}]/gu)?.length ?? 0) <= start.length / 100;
}

/**
 * The text of a file for reading, or undefined when it holds none: UTF-8, UTF-16 when it says so at its start, else
 * Windows-1252, as older programs in Western Europe write it. What is changed is read by decodeText() in edits/text.ts,
 * which takes only UTF-8.
 */
export function textOf(buf: Buffer): string | undefined {
  const utf16 = at(buf, 0, '\xff\xfe') ? buf.subarray(2) : at(buf, 0, '\xfe\xff') ? Buffer.from(buf.subarray(2, buf.length - (buf.length % 2))).swap16() : undefined;
  if (utf16) {
    const text = utf16.toString('utf16le');
    return looksLikeText(text) ? text : undefined;
  }
  if (isBinaryBuffer(buf)) return undefined;
  const text = buf.toString('utf8').replace(/^\uFEFF/, '');
  const broken = text.match(/\uFFFD/g)?.length ?? 0;
  if (broken === 0) return text;
  // a UTF-8 file with a few broken places keeps its other letters; in one from an old program, each umlaut is broken
  const whole = text.match(/[^\0-\x7f\uFFFD]/g)?.length ?? 0;
  const read = whole > broken ? text : buf.toString('latin1').replace(/[\x80-\x9f]/g, (c) => WINDOWS_1252[c.charCodeAt(0) - 0x80]);
  return looksLikeText(read) ? read : undefined;
}

/** Width and height of a PNG or a JPEG, as it says at its start. */
export function pictureSize(buf: Buffer): { width: number; height: number } | undefined {
  if (at(buf, 0, '\x89PNG') && buf.length >= 24) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (!at(buf, 0, '\xff\xd8')) return undefined;
  for (let i = 2; i + 9 <= buf.length; ) {
    if (buf[i] !== 0xff) return undefined;
    const marker = buf[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    // the frame header: SOF0 to SOF15, without the three markers in between that mean something else
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return undefined;
}
