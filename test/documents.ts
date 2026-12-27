import path from 'node:path';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { print } from '../scripts/lib/dot-print.mjs';

// Documents for the tests, without a file for each of them. They have what the real programs write, and nothing more.

/** The thread that reads documents, as esbuild.mjs builds it for the tests. */
export const THREAD = path.resolve('out/test/documents.js');

// ---------- PDF ----------

/** A text at a place on a page of 600 × 800 points; `y` counts from the top. */
export interface Placed {
  text: string;
  x: number;
  y: number;
  size?: number;
  /** in degrees, to the left */
  turn?: 0 | 90 | 180 | 270;
}

/** A picture in a PDF, in grey with a byte for each dot, unless `dict` says something else. */
export interface PdfPicture {
  width: number;
  height: number;
  data: Uint8Array;
  dict?: string;
  /** how solid each dot is */
  alpha?: Uint8Array;
  /** puts the square from (0, 0) to (1, 1) to its place on the page, where `y` counts from the bottom. Without it, the picture is as large as the page */
  at?: readonly number[];
  /** what comes before it in the content of the page, such as a color */
  before?: string;
  /** `form`: in a group that is moved by (10, 20). `stamp`: in an annotation. `mask`: it only says how solid something else is. `layer`: in one that is switched off */
  in?: 'form' | 'stamp' | 'mask' | 'layer';
}

export interface PdfPage {
  texts?: readonly Placed[];
  /** the page is shown turned to the right by so many degrees */
  rotate?: number;
  pictures?: readonly PdfPicture[];
  /** fields of a form and comments, as the file has them: "/Subtype /Text /Contents (Too expensive)" */
  notes?: readonly string[];
}

/** A scanned page with these lines of text on it. */
export function scanOf(...lines: string[]): PdfPage {
  const { grey, width, height } = print(lines);
  return { pictures: [{ width, height, data: grey }] };
}

const pdfText = (text: string): string => `(${text.replace(/[\\()]/g, '\\$&')})`;

/**
 * A PDF in Helvetica. With `password`, it can't be opened without one. `ownFont`: it brings a font along, as nearly every real
 * one does. That is no real one, but PDF.js has to unpack it first, and goes on in a later turn of the event loop.
 */
export function pdfOf(pages: readonly (PdfPage | readonly Placed[])[], { password = false, ownFont = false } = {}): Buffer {
  const objects: string[] = [];
  const add = (body: string): number => objects.push(body);
  const stream = (dict: string, body: string): number => add(`<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream`);
  const tree = add('');
  const inside = ownFont ? stream('/Filter /FlateDecode', deflateSync(Buffer.from(Array.from({ length: 2000 }, (_, i) => crc32(String(i)) & 255))).toString('latin1')) : 0;
  const font = add(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding ${inside ? `/FontDescriptor << /Type /FontDescriptor /FontName /Helvetica /Flags 32 /FontFile ${inside} 0 R >>` : ''} >>`);
  const sheets = pages.map((p): PdfPage => ('length' in p ? { texts: p } : p));
  const off = sheets.some((p) => p.pictures?.some((i) => i.in === 'layer')) ? add('<< /Type /OCG /Name (Off) >>') : 0;
  const image = ({ width, height, data, alpha, dict = '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode' }: PdfPicture): number => {
    const mask = alpha ? `/SMask ${image({ width, height, data: alpha })} 0 R` : '';
    return stream(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} ${mask} ${dict}`, (dict.includes('/FlateDecode') ? deflateSync(data) : Buffer.from(data)).toString('latin1'));
  };
  const ids = sheets.map((page) => {
    const shown = (page.texts ?? []).map(({ text, x, y, size = 10, turn = 0 }) => {
      const [cos, sin] = [[1, 0], [0, 1], [-1, 0], [0, -1]][turn / 90];
      return `BT /F1 ${size} Tf ${cos} ${sin} ${-sin} ${cos} ${x} ${800 - y} Tm ${pdfText(text)} Tj ET`;
    });
    const stamps: string[] = [];
    const painted = (page.pictures ?? []).map((p, i) => {
      const id = image(p);
      const paint = `q ${p.before ?? ''} ${(p.at ?? [600, 0, 0, 800, 0, 0]).join(' ')} cm /I${i} Do Q`;
      const form = (more = ''): number => stream(`/Type /XObject /Subtype /Form /BBox [0 0 600 800] /Resources << /XObject << /I${i} ${id} 0 R >> >> ${more}`, paint);
      if (p.in === 'form') return { does: `/I${i} Do`, id: form('/Matrix [1 0 0 1 10 20]') };
      if (p.in === 'stamp') stamps.push(`/Subtype /Stamp /Rect [0 0 600 800] /AP << /N ${form()} 0 R >>`);
      if (p.in === 'mask') return { does: `q /M${i} gs 0 0 600 800 re f Q`, id, mask: `/M${i} << /Type /ExtGState /SMask << /Type /Mask /S /Luminosity /G ${form('/Group << /S /Transparency /CS /DeviceGray >>')} 0 R >> >>` };
      return { does: p.in === 'stamp' ? '' : p.in === 'layer' ? `/OC /Off BDC ${paint} EMC` : paint, id };
    });
    const content = stream('', [...shown, ...painted.map((p) => p.does)].join('\n'));
    const notes = [...(page.notes ?? []), ...stamps].map((n) => add(`<< /Type /Annot ${n.includes('/F ') ? '' : '/F 4'} ${n.includes('/Rect') ? '' : '/Rect [0 0 9 9]'} ${n} >>`));
    return add(
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 600 800] /Rotate ${page.rotate ?? 0} /Contents ${content} 0 R /Annots [${notes.map((n) => `${n} 0 R`).join(' ')}] ` +
        `/Resources << /Font << /F1 ${font} 0 R >> /XObject << ${painted.map((p, i) => `/I${i} ${p.id} 0 R`).join(' ')} >> /ExtGState << ${painted.map((p) => p.mask ?? '').join(' ')} >> ${off ? `/Properties << /Off ${off} 0 R >>` : ''} >> >>`,
    );
  });
  objects[tree - 1] = `<< /Type /Pages /Count ${ids.length} /Kids [${ids.map((i) => `${i} 0 R`).join(' ')}] >>`;
  const fields = objects.flatMap((o, i) => (o.includes('/Subtype /Widget') ? [`${i + 1} 0 R`] : []));
  const layers = off ? `/OCProperties << /OCGs [${off} 0 R] /D << /OFF [${off} 0 R] >> >>` : '';
  const root = add(`<< /Type /Catalog /Pages ${tree} 0 R /AcroForm << /Fields [${fields.join(' ')}] /DR << /Font << /F1 ${font} 0 R >> >> >> ${layers} >>`);
  const lock = password ? `/Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${'5a'.repeat(32)}> /U <${'a5'.repeat(32)}> >> /ID [<00> <00>]` : '';

  let file = '%PDF-1.7\n';
  const at = objects.map((body, i) => {
    const start = file.length;
    file += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return start;
  });
  const xref = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root ${root} 0 R ${lock} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(file, 'latin1');
}

/** The value in a field of a form. */
export const field = (value: string, [x, y]: [number, number], more = ''): string =>
  `/Subtype /Widget /FT /Tx /T (f${x}-${y}) /V ${pdfText(value)} /DA (/F1 10 Tf 0 g) /Rect [${x} ${800 - y - 4} ${x + 200} ${800 - y + 12}] ${more}`;

/** A box to tick. */
export const box = (ticked: boolean, [x, y]: [number, number]): string =>
  `/Subtype /Widget /FT /Btn /T (b${x}-${y}) /V /${ticked ? 'Yes' : 'Off'} /AS /${ticked ? 'Yes' : 'Off'} /AP << /N << /Yes null /Off null >> >> /Rect [${x} ${800 - y - 1} ${x + 9} ${800 - y + 8}]`;

/** One of several round buttons, which stands for `own`. All of them know which one is chosen. */
export const button = (chosen: string, own: string, [x, y]: [number, number]): string =>
  `/Subtype /Widget /FT /Btn /Ff 32768 /Parent << /V /${chosen} >> /AP << /N << /${own} null /Off null >> >> /Rect [${x} ${800 - y - 1} ${x + 9} ${800 - y + 8}]`;

// ---------- Office ----------

/** A ZIP with these parts. `long`: with numbers of eight bytes (ZIP64), as some programs write also a small one. */
export function zipOf(parts: Record<string, string | Buffer>, { packed = true, flags = 0, long = false } = {}): Buffer {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let at = 0;
  for (const [name, content] of Object.entries(parts)) {
    const data = Buffer.from(content);
    const body = packed ? deflateRawSync(data) : data;
    const head = Buffer.alloc(26);
    [20, flags, packed ? 8 : 0, 0, 0].forEach((n, i) => head.writeUInt16LE(n, i * 2));
    head.writeUInt32LE(crc32(data), 10);
    head.writeUInt32LE(body.length, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt16LE(Buffer.byteLength(name), 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    files.push(Buffer.from('PK\x03\x04'), head, Buffer.from(name), body);
    const entry = Buffer.from(head);
    // another extra field first, then the long numbers: the size, the packed size and the place
    const extra = Buffer.alloc(long ? 8 + 4 + 24 : 0);
    if (long) {
      extra.writeUInt32LE(0x00045455);
      extra.writeUInt32LE(0x00180001, 8);
      [data.length, body.length, at].forEach((n, i) => extra.writeBigUInt64LE(BigInt(n), 12 + i * 8));
      entry.fill(0xff, 14, 22);
      entry.writeUInt16LE(extra.length, 24);
      place.fill(0xff, 10);
    }
    directory.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\0'), entry, place, Buffer.from(name), extra]));
    at += 30 + Buffer.byteLength(name) + body.length;
  }
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(directory.length, 8);
  end.writeUInt16LE(directory.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...files, ...directory, end]);
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const TYPES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** The parts that a part points to: { rId1: 'styles styles.xml' }. */
export const links = (to: Record<string, string>): string =>
  `${XML}<Relationships>${Object.entries(to).map(([id, link]) => `<Relationship Id="${id}" Type="${TYPES}/${link.split(' ')[0]}" Target="${link.split(' ')[1]}"/>`).join('')}</Relationships>`;

/** A Word document. `parts`: styles, numbering, footnotes, comments, header1 and so on, each the inside of its root element. */
export function wordOf(body: string, parts: Record<string, string> = {}): Buffer {
  const names = Object.keys(parts);
  return zipOf({
    '_rels/.rels': links({ rId1: 'officeDocument word/document.xml' }),
    'word/document.xml': `${XML}<w:document><w:body>${body}<w:sectPr/></w:body></w:document>`,
    'word/_rels/document.xml.rels': links(Object.fromEntries(names.map((n, i) => [`rId${i + 1}`, `${n.replace(/\d+$/, '')} ${n}.xml`]))),
    ...Object.fromEntries(names.map((n) => [`word/${n}.xml`, `${XML}<w:${n}>${parts[n]}</w:${n}>`])),
  });
}

/** A paragraph of a Word document. `props`: what is in its <w:pPr>. */
export const para = (text: string, props = ''): string => `<w:p><w:pPr>${props}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** The rows of a table in a Word document. A cell can bring its own <w:tc>. */
export const wordTable = (rows: readonly (readonly string[])[]): string =>
  `<w:tbl><w:tblPr/>${rows.map((r) => `<w:tr>${r.map((c) => (c.startsWith('<w:tc>') ? c : `<w:tc><w:tcPr/>${c.startsWith('<') ? c : para(c)}</w:tc>`)).join('')}</w:tr>`).join('')}</w:tbl>`;

interface Workbook {
  /** the inside of <sheetData> by the name of the sheet, or the whole inside of the sheet when it starts with <sheetData>; "chart" for a sheet with only a chart */
  sheets: Record<string, string>;
  strings?: readonly string[];
  /** the cell formats, by their code or by the number of one that every Excel has: a cell with s="1" has the first one */
  formats?: readonly (string | number)[];
  /** by the name of a sheet: hidden, veryHidden or visible. Excel itself says nothing about a visible one, but a file can */
  states?: Readonly<Record<string, string>>;
  from1904?: boolean;
}

export function excelOf({ sheets, strings = [], formats = [], states = {}, from1904 = false }: Workbook): Buffer {
  const names = Object.keys(sheets);
  return zipOf({
    '_rels/.rels': links({ rId1: 'officeDocument xl/workbook.xml' }),
    'xl/workbook.xml': `${XML}<workbook><workbookPr${from1904 ? ' date1904="1"' : ''}/><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 7}"${states[n] ? ` state="${states[n]}"` : ''} r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': links({ ...Object.fromEntries(names.map((n, i) => [`rId${i + 1}`, `${sheets[n] === 'chart' ? 'chartsheet' : 'worksheet'} worksheets/sheet${i + 1}.xml`])), s: 'styles styles.xml', t: 'sharedStrings sharedStrings.xml' }),
    'xl/styles.xml': `${XML}<styleSheet><numFmts>${formats.map((f, i) => (typeof f === 'string' ? `<numFmt numFmtId="${164 + i}" formatCode="${f.replaceAll('"', '&quot;')}"/>` : '')).join('')}</numFmts><cellXfs><xf numFmtId="0"/>${formats.map((f, i) => `<xf numFmtId="${typeof f === 'string' ? 164 + i : f}"/>`).join('')}</cellXfs></styleSheet>`,
    'xl/sharedStrings.xml': `${XML}<sst>${strings.map((s) => `<si>${s.startsWith('<') ? s : `<t>${s}</t>`}</si>`).join('')}</sst>`,
    ...Object.fromEntries(names.map((n, i) => [`xl/worksheets/sheet${i + 1}.xml`, `${XML}<worksheet>${/^<(?:cols|sheetData)>/.test(sheets[n]) ? sheets[n] : `<sheetData>${sheets[n]}</sheetData>`}</worksheet>`])),
  });
}

export interface TestSlide {
  /** the inside of <p:spTree> */
  shapes: string;
  notes?: string;
  hidden?: boolean;
  /** more parts it points to: { rId9: 'diagramData ../diagrams/data1.xml' }, and what is in them */
  links?: Record<string, string>;
}

export function powerPointOf(slides: readonly TestSlide[], parts: Record<string, string> = {}): Buffer {
  const files: Record<string, string> = { ...parts };
  slides.forEach((s, i) => {
    // the number in the name says nothing about the order
    const n = slides.length - i;
    files[`ppt/slides/slide${n}.xml`] = `${XML}<p:sld${s.hidden ? ' show="0"' : ''}><p:cSld><p:spTree>${s.shapes}</p:spTree></p:cSld></p:sld>`;
    files[`ppt/slides/_rels/slide${n}.xml.rels`] = links({ ...s.links, ...(s.notes ? { rId8: `notesSlide ../notesSlides/notesSlide${n}.xml` } : {}) });
    if (s.notes) files[`ppt/notesSlides/notesSlide${n}.xml`] = `${XML}<p:notes><p:cSld><p:spTree>${shape(s.notes, { type: 'body' })}${shape(String(i + 1), { type: 'sldNum' })}</p:spTree></p:cSld></p:notes>`;
  });
  return zipOf({
    '_rels/.rels': links({ rId1: 'officeDocument ppt/presentation.xml' }),
    'ppt/presentation.xml': `${XML}<p:presentation><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join('')}</p:sldIdLst></p:presentation>`,
    // and neither does the order in which they are listed here
    'ppt/_rels/presentation.xml.rels': links(Object.fromEntries(slides.map((_, i) => [`rId${i + 1}`, `slide slides/slide${slides.length - i}.xml`]).reverse())),
    ...files,
  });
}

/** A shape with a text on a slide: a line for each paragraph. `type`: what it is in the layout, such as title. */
export function shape(text: string, { type, x, y }: { type?: string; x?: number; y?: number } = {}): string {
  const place = x === undefined ? '' : `<a:xfrm><a:off x="${x}" y="${y}"/></a:xfrm>`;
  const paragraphs = text.split('\n').map((l) => `<a:p><a:pPr lvl="${/^ */.exec(l)?.[0].length}"/><a:r><a:t>${l.trim()}</a:t></a:r></a:p>`);
  return `<p:sp><p:nvSpPr><p:nvPr>${type ? `<p:ph type="${type}"/>` : ''}</p:nvPr></p:nvSpPr><p:spPr>${place}</p:spPr><p:txBody>${paragraphs.join('')}</p:txBody></p:sp>`;
}
