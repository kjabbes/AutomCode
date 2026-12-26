import { readExcel } from './excel';
import { OfficeFile } from './office';
import { readPdf } from './pdf';
import { readPowerPoint } from './powerpoint';
import { type DocumentFormat, type Reading, Room, Unreadable } from './text';
import { readWord } from './word';

/** The text of a document, or why there is none. It never fails, whatever is in the file. */
export async function readDocument(data: Buffer, format: DocumentFormat, room = new Room()): Promise<Reading> {
  try {
    if (format === 'pdf') return await readPdf(data, room);
    const read = { word: readWord, excel: readExcel, powerpoint: readPowerPoint }[format](new OfficeFile(data), room);
    return /[\p{L}\p{N}]/u.test(read.text) ? read : { why: 'It has no text.' };
  } catch (e) {
    if (e instanceof Unreadable) return { why: e.message };
    // a place outside the file, in a damaged ZIP
    if (e instanceof RangeError && (e as NodeJS.ErrnoException).code === 'ERR_OUT_OF_RANGE') return { why: 'It is damaged.' };
    return { why: "AutomCode can't read it.", bug: (e as Error).stack ?? String(e) };
  }
}
