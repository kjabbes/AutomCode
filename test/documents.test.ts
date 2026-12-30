import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { kindOf } from '../src/context/kinds';
import { linesOf, type Piece, wholeWords } from '../src/documents/layout';
import { textWays } from '../src/documents/pdf';
import { readDocument } from '../src/documents/read';
import { DocumentReader } from '../src/documents/reader';
import { type DocumentText, partOf, type Reading, Room } from '../src/documents/text';
import { formatOf, shown } from '../src/documents/excel';
import { attr, parseXml } from '../src/documents/xml';
import { Zip } from '../src/documents/zip';
import { closeNetwork } from '../src/net/guard';
import { maskSecretsKeepingLines } from '../src/secrets/filter';
import { box, button, excelOf, field, links, para, pdfOf, type PdfPage, type Placed, powerPointOf, shape, THREAD, wordOf, wordTable, zipOf } from './documents';

// The text of documents. The files are made here: see documents.ts.

/** Reads a document as the chat does: its content says what it is. */
async function read(data: Buffer, room?: Room): Promise<Reading> {
  const kind = kindOf(data, 'file');
  assert.equal(kind.sort, 'document');
  return readDocument(data, (kind as { format: 'pdf' }).format, room);
}

async function textOf(data: Buffer): Promise<DocumentText> {
  const reading = await read(data);
  assert.ok('text' in reading, JSON.stringify(reading));
  return reading;
}

/** The lines of a PDF with one page, without the one that says so. */
async function page(p: PdfPage | readonly Placed[]): Promise<string[]> {
  const { text } = await textOf(pdfOf([p]));
  const [first, ...lines] = text.split('\n');
  assert.equal(first, '[Page 1 of 1]');
  return lines;
}

const at = (text: string, x: number, y: number, size = 10): Placed => ({ text, x, y, size });

// ---------- PDF ----------

test('a label stands next to its value, wherever both are in the file', async () => {
  const lines = await page([
    ...['Rechnungsnr.', 'Kundennr.', 'Datum'].map((t, i) => at(t, 50, 100 + i * 14)),
    ...['30064443', '47774', '7. Mai 2026'].map((t, i) => at(t, 200, 100 + i * 14)),
    at('Rechnung', 50, 60, 18),
  ]);
  assert.deepEqual(lines, ['Rechnung', '', 'Rechnungsnr. | 30064443', 'Kundennr. | 47774', 'Datum | 7. Mai 2026']);
});

test('a table keeps its rows, also when they stand far apart', async () => {
  const row = (y: number, ...cells: string[]): Placed[] => cells.map((c, i) => at(c, [50, 300, 380, 440][i], y));
  const lines = await page([...row(100, 'Beschreibung', 'Menge', 'Preis', 'Total'), ...row(124, 'Server', '2', '3450.00', '6900.00'), ...row(148, 'Kabel', '12', '8.50', '102.00'), at('Danke', 50, 300), at('Bis bald', 50, 312)]);
  assert.deepEqual(lines, ['Beschreibung | Menge | Preis | Total', 'Server | 2 | 3450.00 | 6900.00', 'Kabel | 12 | 8.50 | 102.00', '', 'Danke', 'Bis bald']);
});

/** Text in two columns, with a title above them; the file has the left one first. */
const LEFT = ['The first column begins right here', 'and goes on with a second long line', 'then comes the third line of the text', 'and the last one ends the column.'];
const RIGHT = ['Now the second column has its start', 'which one reads after the first one', 'because each column is a text of', 'its own.'];
const twoColumns: Placed[] = [at('A title over both of the columns, which is quite long', 50, 60, 16), ...LEFT.map((t, i) => at(t, 50, 100 + i * 13)), ...RIGHT.map((t, i) => at(t, 310, 104 + i * 13))];

test('text in columns is read column by column, and what is above and below them line by line', async () => {
  const total: Placed[] = [at('Total', 50, 200), at('Paid', 50, 214), at('8282.00', 450, 200), at('100.00', 450, 214)];
  const lines = await page([...twoColumns, at('This long line crosses the page below both of the columns, so they end above it.', 50, 180), ...total]);
  assert.deepEqual(lines, ['A title over both of the columns, which is quite long', '', ...LEFT, '', ...RIGHT, '', 'This long line crosses the page below both of the columns, so they end above it.', '', 'Total | 8282.00', 'Paid | 100.00']);
});

test('sentences in the cells of a table stay together, cell by cell', async () => {
  const cell = (x: number, y: number, ...lines: string[]): Placed[] => lines.map((t, i) => at(t, x, y + i * 12));
  const lines = await page([
    ...cell(50, 100, 'your relative lived with you more than', 'half of the year'), ...cell(320, 100, 'a person who counts for this rule in', 'any case, also when they moved out'),
    ...cell(50, 140, 'your relative did not live with you for', 'more than half of the year'), ...cell(320, 140, 'nobody who could count for the rule,', 'whatever the reason for that was'),
  ]);
  assert.deepEqual(lines.join('\n').split('\n\n').map((p) => p.replaceAll('\n', ' ')), [
    'your relative lived with you more than half of the year', 'a person who counts for this rule in any case, also when they moved out',
    'your relative did not live with you for more than half of the year', 'nobody who could count for the rule, whatever the reason for that was',
  ]);
});

test('a raised number doesn\'t become part of the number before it', async () => {
  const lines = await page([at('Population', 50, 100), at('8935112', 200, 100), at('3', 238, 96, 6), at('Area in m', 50, 120), at('2', 94, 116, 6), at('3 2026 estimate', 50, 140, 6)]);
  assert.deepEqual(lines, ['Population | 8935112^3', 'Area in m^2', '', '3 2026 estimate']);
});

test('a turned page, and a text at its edge that runs upwards', async () => {
  // the page is shown turned to the right, so its text runs upwards in the file
  const upwards: Placed[] = [{ text: 'First line', x: 100, y: 700, turn: 90 }, { text: 'Second line', x: 114, y: 700, turn: 90 }];
  assert.deepEqual(await page({ rotate: 90, texts: upwards }), ['First line', 'Second line']);
  assert.deepEqual(await page([{ text: 'arXiv:2610.1 [cs.CL]', x: 20, y: 110, turn: 90 }, at('The text of the page itself', 50, 100), at('is longer', 50, 112)]), ['The text of the page itself', 'is longer', '', 'arXiv:2610.1 [cs.CL]']);
  // a table that lies on its side, on a page with a number that doesn't
  assert.deepEqual(await page([at('17', 300, 780), ...upwards]), ['First line', 'Second line', '', '17']);
});

test('the fields of a form stand next to their labels, and comments below the page', async () => {
  const lines = await page({
    texts: [at('Name', 50, 100), at('Remarks', 50, 130), at('Married', 70, 180), at('Single', 170, 180), at('Password', 50, 200), at('Yearly', 70, 212), at('Monthly', 170, 212), at('Country', 50, 224)],
    notes: [
      field('Anna Muster', [120, 100]), field('First line\rSecond line', [120, 136]), box(true, [58, 180]), box(false, [158, 180]), field('secret', [120, 200], '/Ff 8192'), field('nobody sees it', [320, 100], '/F 2'),
      button('Month', 'Year', [58, 212]), button('Month', 'Month', [158, 212]), field('CH', [120, 224]).replace('/Tx', '/Ch /Ff 131072 /Opt [[(DE) (Germany)] [(CH) (Switzerland)]]'),
      '/Subtype /Text /T (Peter) /Contents (Too expensive,\\nplease check.)', '/Subtype /FreeText /Contents (typed onto the page) /DA (/F1 10 Tf) /Rect [50 540 200 556]', '/Subtype /Text /F 2 /Contents (hidden)',
    ],
  });
  assert.deepEqual(lines, [
    'Name | Anna Muster', 'Remarks | First line', 'Second line', '', '[x] Married | [ ] Single', '', 'Password', '[ ] Yearly | [x] Monthly', 'Country | Switzerland', '',
    'typed onto the page', '', '[Comment by Peter: Too expensive, please check.]',
  ]);
});

test('fields in a page with columns stay in the column of their label', async () => {
  const columns = twoColumns.filter((t) => t.size !== 16);
  const lines = await page({ texts: [...columns.slice(0, 4), at('Your name', 50, 152), ...columns.slice(4)], notes: [field('Anna Muster', [110, 152])] });
  assert.deepEqual(lines, [...LEFT, 'Your name | Anna Muster', '', ...RIGHT]);
});

test('a PDF says how many pages it has, and which ones have no text', async () => {
  assert.deepEqual(await read(pdfOf([[at('Hello', 50, 100)]])), { text: '[Page 1 of 1]\nHello', size: '1 page' });
  const many = await textOf(pdfOf(Array.from({ length: 24 }, (_, i) => (i % 2 ? {} : [at('Hello', 50, 100)]))));
  assert.deepEqual([many.size, many.missing], ['24 pages', 'Pages 2, 4, 6, 8, 10, 12, 14, 16, 18, 20 and 2 more have no text.']);
  assert.match(many.text, /\n\n\[Page 2 of 24\]\n\(no text on this page\)\n\n/);
});

test('what is damaged in a PDF costs no more than that: a page, its text or its comments', async () => {
  const whole = pdfOf([[at('One', 50, 100)], [at('Two', 50, 100)]]).toString('latin1');
  const [, second] = [...whole.matchAll(/<< \/Type \/Page [^]*?(?=\nendobj)/g)].map((m) => m[0]);
  const end = whole.lastIndexOf('endstream');
  for (const damaged of [whole.replace(second, 'null'.padEnd(second.length)), `${whole.slice(0, end)}         ${whole.slice(end + 9)}`]) {
    const { text, missing } = await textOf(Buffer.from(damaged, 'latin1'));
    assert.equal(text, "[Page 1 of 2]\nOne\n\n[Page 2 of 2]\n(this page can't be read)");
    assert.equal(missing, 'Page 2 has no text.');
  }
  assert.deepEqual(await page({ texts: [at('One', 50, 100)], notes: ['/Subtype /Text /Contents (a comment) /Popup <<'] }), ['One']);
});

test('why a PDF can\'t be read', async () => {
  const two = pdfOf([{}, {}]);
  assert.deepEqual(await read(two), { why: 'No text can be read in it (2 pages).' });
  assert.deepEqual(await read(Buffer.from(two.toString('latin1').replace('/Count 2', '/Count 0'), 'latin1')), { why: 'It is damaged.' });
  assert.deepEqual(await read(pdfOf([[at('Hello', 50, 100)]], { password: true })), { why: 'It has a password.' });
  assert.deepEqual(await read(Buffer.from('%PDF-1.7\nnothing more')), { why: 'It is damaged.' });
});

test('a PDF that is too long is read up to a page, and says so', async () => {
  const pages = Array.from({ length: 9 }, (_, i) => [at(`Page number ${i + 1} has this text`, 50, 100)]);
  const doc = await readDocument(pdfOf(pages), 'pdf', new Room(100));
  assert.ok('text' in doc);
  assert.match(doc.text, /^\[Page 1 of 9\]\nPage number 1 has this text\n\n\[Page 2 of 9\]\nPage number 2 has this text\n\n\[Page 3 of 9\]\nPage number 3 has this text$/);
  assert.equal(doc.missing, 'Only the first 3 of 9 pages are here: the document is too long.');
  // or when it takes too long, and never less than a page
  const slow = await readDocument(pdfOf(pages), 'pdf', new Room(undefined, 0));
  assert.deepEqual(slow, { text: '[Page 1 of 9]\nPage number 1 has this text', size: '9 pages', missing: 'Only the first 1 of 9 pages are here: the document is too long.' });
});

test('Arabic and Hebrew are read from the right, Japanese that stands upright from its first column, and a text without a place all the same', () => {
  /** a text as PDF.js gives it, on a page that is 800 high */
  const item = (str: string, x: number, y: number, dir: string, [width, height] = [str.length * 5, 10]) => ({ str, dir, width, height, transform: [10, 0, 0, 10, x, 800 - y], fontName: '', hasEOL: false });
  const lines = (items: ReturnType<typeof item>[]): string[][] => textWays(items, [1, 0, 0, -1, 0, 800]).filter((w) => w.length > 0).map(linesOf);
  // the label is on the right, its value on the left
  assert.deepEqual(lines([item('4711', 100, 100, 'ltr'), item('מספר', 300, 100, 'rtl'), item('חשבון', 330, 100, 'rtl')]), [['חשבון מספר | 4711']]);
  assert.deepEqual(lines([item('二行目', 280, 100, 'ttb', [10, 30]), item('一行目', 300, 100, 'ttb', [10, 30])]), [['一行目', '二行目']]);
  // a damaged file doesn't say where a text is, or how wide
  assert.deepEqual(lines([{ ...item('nowhere', 0, 0, 'ltr'), transform: [NaN, 0, 0, NaN, 0, 700] }, item('here', 100, 100, 'ltr', [NaN, 10]), item('there', 200, 100, 'ltr')]), [['nowhere | here | there']]);
});

// ---------- layout ----------

/** A text whose letters are half as wide as they are high. */
const piece = (text: string, x: number, y: number, size = 10): Piece => ({ text, x, end: x + (text.length * size) / 2, y, size });
/** Texts one after the other in a line, with these gaps between them. */
function inLine(texts: string[], gaps: number[], y = 100): Piece[] {
  let x = 50;
  return texts.map((t, i) => {
    const p = piece(t, x, y);
    x = p.end + (gaps[i] ?? 0);
    return p;
  });
}

test('what is a space and what a new cell', () => {
  assert.deepEqual(linesOf(inLine(['Wide', 'space'], [9])), ['Wide space']);
  assert.deepEqual(linesOf(inLine(['No', 'space'], [1])), ['Nospace']);
  assert.deepEqual(linesOf(inLine(['Next', 'Cell'], [11])), ['Next | Cell']);
  // numbers stand closer together in a table than words
  assert.deepEqual(linesOf(inLine(['25,200', '25,250', 'to'], [7, 7])), ['25,200 | 25,250 to']);
  // in a narrow column with an even edge, a space can be that wide, too
  assert.deepEqual(linesOf(inLine(['discussed', 'in', 'more', 'detail'], [14, 14, 14])), ['discussed in more detail']);
  assert.deepEqual(linesOf(inLine(['discussed', 'in'], [30])), ['discussed | in']);
  assert.deepEqual(linesOf(inLine(['[ ]', 'Single'], [15])), ['[ ] Single']);
});

test('a table of contents without its dots, and a bold text only once', () => {
  assert.deepEqual(linesOf([piece('Summary . . . . . . . . . . .', 50, 100), piece('12', 300, 100)]), ['Summary … 12']);
  // printed twice, a little to the side. The same text somewhere else is another one
  assert.deepEqual(linesOf([piece('Total', 50, 100), piece('8.50', 200, 100), piece('Total', 50.4, 100), piece('8.50', 200.4, 100), piece('8.50', 300, 100)]), ['Total | 8.50 | 8.50']);
});

/** Lines one below the other, from `y` on. */
const column = (x: number, y: number, ...lines: string[]): Piece[] => lines.map((t, i) => piece(t, x, y + i * 12));
const SENTENCES = ['the first of them begins with this', 'and goes on for some lines until', 'it ends below the middle of the', 'page where nothing else follows it'];
const OTHERS = ['here is what one reads after all', 'that stands in the first column of', 'the page and it has as many lines', 'as the other one has or even more'];

test('what counts as columns: longer texts side by side, with free space between them', () => {
  // the space between two columns can be as narrow as a wide space between two words
  const end = 50 + Math.max(...SENTENCES.map((t) => t.length)) * 5;
  assert.deepEqual(linesOf([...column(50, 100, ...SENTENCES), ...column(end + 14, 100, ...OTHERS)]), [...SENTENCES, '', ...OTHERS]);
  // their lines need not be at the same height
  assert.deepEqual(linesOf([...column(50, 100, ...SENTENCES), ...column(300, 106.5, ...OTHERS)]), [...SENTENCES, '', ...OTHERS]);
  // twice is no column, and neither are the short labels and values of a form
  assert.deepEqual(linesOf([...column(50, 100, ...SENTENCES.slice(0, 2)), ...column(300, 100, ...OTHERS.slice(0, 2))]), [0, 1].map((i) => `${SENTENCES[i]} | ${OTHERS[i]}`));
  const [labels, values] = [['Name of the firm', 'Place of the house', 'Date of the order'], ['Muster und Sohn AG', 'Bern bei der Post', 'Mai oder Juni also']];
  assert.deepEqual(linesOf([...column(50, 100, ...labels), ...column(300, 100, ...values)]), labels.map((l, i) => `${l} | ${values[i]}`));
  // Japanese has no spaces to count words by
  const [left, right] = ['一段目の文章はここから始まってページの下まで続きます。', '二段目の文章は一段目を最後まで読んだあとに読む文章です。'].map((t) => Array.from({ length: 4 }, (_, i) => `${t}${i}`));
  assert.deepEqual(linesOf([...column(50, 100, ...left), ...column(300, 100, ...right)]), [...left, '', ...right]);
});

test('where columns begin and end', () => {
  const [a, b] = [column(50, 100, ...SENTENCES), column(300, 100, ...OTHERS)];
  // what stands right below them in the same places is a table of its own
  const total = [...column(50, 150, 'Total', 'Paid'), ...column(300, 150, '8282.00', '100.00')];
  assert.deepEqual(linesOf([...a, ...b, ...total]).slice(-3), ['', 'Total | 8282.00', 'Paid | 100.00']);
  // on a page that is all in columns, each short line belongs to its column
  const long = (lines: string[]): string[] => [...lines, ...lines, ...lines].map((l, i) => `${l} ${i}`);
  assert.deepEqual(linesOf([...column(50, 88, 'Summary', ...long(SENTENCES)), ...column(300, 88, 'Results', ...long(OTHERS))]), ['Summary', ...long(SENTENCES), '', 'Results', ...long(OTHERS)]);
  // a line across the page ends them, wherever the file has it
  const below = [column(50, 180, ...SENTENCES), column(300, 180, ...OTHERS)];
  const across = 'this line goes from the left edge of the page over both columns to the right one';
  assert.deepEqual(linesOf([...a, ...below[0], ...b, ...below[1], piece(across, 50, 160)]), [...SENTENCES, '', ...OTHERS, '', across, '', ...SENTENCES, '', ...OTHERS]);
});

test('the large first letter of a chapter doesn\'t pull its lines together', () => {
  const lines = linesOf([piece('O', 50, 124, 34), piece('nce upon a time', 70, 100), piece('there was a line', 70, 112), piece('and a third one', 70, 124)]);
  assert.deepEqual(lines, ['nce upon a time', 'there was a line', 'O and a third one']);
});

test('a word that is divided at the end of a line is whole again', () => {
  assert.deepEqual(wholeWords(['Die Kündi-', 'gungsfrist beträgt drei Monate.']), ['Die Kündigungsfrist', 'beträgt drei Monate.']);
  assert.deepEqual(wholeWords(['the represen-', 'tation', 'of it']), ['the representation', 'of it']);
  // the hyphen belongs to the word when it stands like that somewhere else
  assert.deepEqual(wholeWords(['a trade-', 'off here, and the trade-off there']), ['a trade-off', 'here, and the trade-off there']);
  // a word that is left out, a name, and the cells of a table stay as they are
  for (const lines of [['Vor-', 'und Nachteile'], ['LLM-', 'Friendly'], ['sepa- | house-', 'rately hold'], ['a list -', 'of things']]) assert.deepEqual(wholeWords(lines), lines);
});

test('a word that is divided in a PDF is found as a whole', async () => {
  assert.deepEqual(await page([at('the represen-', 50, 100), at('tation of it', 50, 112)]), ['the representation', 'of it']);
});

test('the part of a document that a line belongs to: a page, slide or sheet, else the closest heading', () => {
  assert.equal(partOf(['# Price', 'high', '## Date', 'May', 'June'], 4), 2);
  assert.equal(partOf(['[Page 1 of 1]', '# Price', 'high'], 2), 0);
  assert.equal(partOf(['high'], 0), undefined);
});

// ---------- Word ----------

const word = async (body: string, parts?: Record<string, string>): Promise<string[]> => (await textOf(wordOf(body, parts))).text.split('\n');
const style = (id: string): string => `<w:pStyle w:val="${id}"/>`;
const list = (id: number, level = 0): string => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`;

test('a Word document: headings by the English name of their style, whatever its language', async () => {
  const styles =
    '<w:style w:styleId="Titel"><w:name w:val="Title"/></w:style><w:style w:styleId="berschrift2"><w:name w:val="heading 2"/></w:style>' +
    '<w:style w:styleId="Klausel"><w:name w:val="Klausel"/><w:basedOn w:val="berschrift2"/></w:style><w:style w:styleId="Punkt"><w:name w:val="Punkt"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>' +
    '<w:style w:styleId="Text"><w:name w:val="Text"/><w:basedOn w:val="berschrift2"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style>' +
    '<w:style w:styleId="A"><w:name w:val="A"/><w:basedOn w:val="B"/></w:style><w:style w:styleId="B"><w:name w:val="B"/><w:basedOn w:val="A"/></w:style>';
  const lines = await word([para('Vertrag', style('Titel')), para('Umfang', style('berschrift2')), para('Der Text.'), para('Preis', style('Klausel')), para('Rabatt', style('Punkt')), para('Kein Titel', style('Text')), para('Im Kreis', style('A'))].join(''), { styles });
  assert.deepEqual(lines, ['# Vertrag', '', '## Umfang', 'Der Text.', '', '## Preis', '', '### Rabatt', 'Kein Titel', 'Im Kreis']);
});

test('the lists of a Word document have the numbers that Word shows', async () => {
  const level = (n: number, format: string, text: string, more = ''): string => `<w:lvl w:ilvl="${n}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/>${more}</w:lvl>`;
  const numbering =
    `<w:abstractNum w:abstractNumId="1">${level(0, 'decimal', '%1', '<w:pStyle w:val="H1"/>')}${level(1, 'decimal', '%1.%2', '<w:pStyle w:val="H2"/>')}${level(2, 'lowerLetter', '(%3)')}${level(3, 'upperRoman', '%4.')}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="2">${level(0, 'bullet', '\uf0b7')}${level(1, 'decimalZero', '%2.')}</w:abstractNum><w:abstractNum w:abstractNumId="3">${level(0, 'none', '%1')}</w:abstractNum>` +
    '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/></w:lvlOverride></w:num><w:num w:numId="4"><w:abstractNumId w:val="3"/></w:num>';
  const styles = '<w:style w:styleId="H1"><w:name w:val="heading 1"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style><w:style w:styleId="H2"><w:name w:val="heading 2"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>';
  const body = [
    para('Mietobjekt', style('H1')), para('Adresse', style('H2')), para('Keller', style('H2')), para('Mietzins', style('H1')), para('Höhe', style('H2')),
    para('Index', list(1, 2)), para('Frist', list(1, 2)), para('Tag', list(1, 3)), para('Schlüssel', list(2)), para('Haustür', list(2, 1)), para('Keller', list(2, 1)),
    para('Neu gezählt', list(3)), para('Ohne Nummer', `${style('H2')}${list(0)}`), para('Kein Zeichen', list(4)), para('Unbekannte Liste', list(99)),
  ];
  assert.deepEqual((await word(body.join(''), { styles, numbering })).filter(Boolean), [
    '# 1 Mietobjekt', '## 1.1 Adresse', '## 1.2 Keller', '# 2 Mietzins', '## 2.1 Höhe', '    (a) Index', '    (b) Frist', '      I. Tag', '- Schlüssel', '  01. Haustür', '  02. Keller',
    '7 Neu gezählt', '## Ohne Nummer', 'Kein Zeichen', 'Unbekannte Liste',
  ]);
});

test('a list that starts below its first level, or without a number to start with, is numbered as Word does it', async () => {
  const kind = (id: number, start: string): string => `<w:abstractNum w:abstractNumId="${id}">${['%1', '%1.%2', '%1.%2.%3'].map((t, i) => `<w:lvl w:ilvl="${i}">${start}<w:numFmt w:val="decimal"/><w:lvlText w:val="${t}"/></w:lvl>`).join('')}</w:abstractNum><w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`;
  const numbering = `${kind(1, '<w:start w:val="1"/>')}${kind(2, '')}`;
  const numbers = async (id: number, levels: number[]): Promise<string[]> => (await word(levels.map((l) => para('x', list(id, l))).join(''), { numbering })).map((l) => l.trim().replace(' x', ''));
  assert.deepEqual(await numbers(1, [1, 1, 0, 1, 2, 0, 2, 1]), ['1.1', '1.2', '2', '2.1', '2.1.1', '3', '3.1.1', '3.2']);
  assert.deepEqual(await numbers(2, [0, 0, 1, 1]), ['0', '1', '1.0', '1.1']);
});

test('numbers in a Word document that make no sense cost nothing but the number', async () => {
  const levels = [['-30', 'lowerLetter'], ['x', 'upperRoman'], ['99999999999999', 'upperRoman'], ['99999999999999', 'lowerLetter']];
  const numbering = `<w:abstractNum w:abstractNumId="1">${levels.map(([start, format], i) => `<w:lvl w:ilvl="${i}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/><w:lvlText w:val="%${i + 1})"/></w:lvl>`).join('')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>`;
  const body = [para('One', list(1, -1)), para('Two', list(1, 1)), para('Three', list(1, 1)), para('Four', list(1, 99999999999))];
  assert.deepEqual(await word(body.join(''), { numbering }), [') One', '  ) Two', '  I) Three', `${'  '.repeat(8)}- Four`]);
  const large = await word([2, 3].map((l) => para('Large', list(1, l))).join(''), { numbering });
  assert.deepEqual(large.map((l) => l.length < 2000), [true, true]);
  assert.equal((await word(wordTable([[`<w:tc><w:tcPr><w:gridSpan w:val="999999999"/></w:tcPr>${para('wide')}</w:tc>`, 'next']])))[0].split(' | ').length, 64);
  const { text } = await textOf(powerPointOf([{ shapes: shape('One').replace('lvl="0"', 'lvl="-1"') + shape('Two').replace('lvl="0"', 'lvl="99999999999"') }]));
  assert.deepEqual(text.split('\n').slice(1), ['One', `${'  '.repeat(8)}- Two`]);
});

test('tables in a Word document: merged cells, several lines in a cell, and a table that only holds the page together', async () => {
  const cell = (text: string, props: string): string => `<w:tc><w:tcPr>${props}</w:tcPr>${para(text)}</w:tc>`;
  const across = '<w:gridSpan w:val="2"/>';
  const lines = await word(
    [
      para('Vorher'),
      wordTable([
        [cell('Kosten', '<w:gridSpan w:val="4"/>')],
        ['', '', '', ''],
        [cell('Position', '<w:vMerge w:val="restart"/>'), cell('2026', across), 'Bemerkung'],
        [cell('', '<w:vMerge/>'), 'Q1', 'Q2', ''],
        ['Support', '300', '310', `${para('nach Aufwand')}${para('höchstens 10 Stunden')}`],
        ['Total', '1500', '', ''],
      ]),
      para('Nachher'),
      wordTable([[`${para('Ein Rahmen um')}${para('zwei Absätze')}`]]),
      wordTable([[wordTable([['innen a', 'innen b']]), 'aussen']]),
    ].join(''),
  );
  assert.deepEqual(lines, [
    'Vorher', '', 'Kosten', 'Position | 2026 | 2026 | Bemerkung', 'Position | Q1 | Q2', 'Support | 300 | 310 | nach Aufwand / höchstens 10 Stunden', 'Total | 1500', '',
    'Nachher', '', 'Ein Rahmen um', 'zwei Absätze', '', 'innen a | innen b | aussen',
  ]);
  // a deleted row, and rows and cells in a content control, as Word writes the ones that a form repeats
  const control = (inner: string): string => `<w:sdt><w:sdtPr/><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
  const tc = (text: string): string => `<w:tc>${para(text)}</w:tc>`;
  assert.deepEqual(await word(`<w:tbl><w:tr>${tc('a')}${tc('b')}</w:tr><w:tr><w:trPr><w:del w:id="1"/></w:trPr>${tc('weg')}</w:tr>${control(`<w:tr>${tc('c')}${control(tc('d'))}</w:tr>`)}</w:tbl>`), ['a | b', 'c | d']);
  // a long text that belongs to several rows stands there once
  const long = 'A text of more than forty characters, which would only be in the way';
  assert.deepEqual(await word(wordTable([[cell(long, '<w:vMerge w:val="restart"/>'), 'one'], [cell('', '<w:vMerge/>'), 'two']])), [`${long} | one`, ' | two']);
  // a table that holds the page together has long texts, or tables: these keep their lines
  const page = Array.from({ length: 5 }, (_, i) => `${long} ${i}`);
  assert.deepEqual(await word(wordTable([['left', page.map((line) => para(line)).join('')], ['a', 'b']])), [`left | ${page[0]}`, ...page.slice(1), '', 'a | b']);
  assert.deepEqual(await word(wordTable([['left', wordTable([['a', 'b'], ['c', 'd']])]])), ['left | a | b', 'c | d']);
});

test('in a Word document, notes and comments stand where they belong, and what was deleted or hidden is left out', async () => {
  const run = (text: string, props = ''): string => `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const body = [
    `<w:p>${run('Der Gerichtsstand ist ')}<w:del><w:r><w:delText>Bern</w:delText><w:drawing/></w:r></w:del><w:ins>${run('Zürich')}</w:ins><w:r><w:footnoteReference w:id="2"/></w:r>${run('.')}<w:r><w:commentReference w:id="5"/></w:r></w:p>`,
    `<w:p><w:moveFrom>${run('Hier stand es.')}</w:moveFrom><w:moveTo>${run('Hier steht es.')}</w:moveTo></w:p><w:moveFrom>${para('Und dieser Absatz.')}</w:moveFrom><w:ins>${para('Ein neuer Absatz')}</w:ins>`,
    `<w:p>${run('Sichtbar')}${run(' geheim', '<w:vanish/>')}${run(' und offen', '<w:vanish w:val="0"/>')}</w:p>`,
    `<w:p>${run('10')}${run('5', '<w:vertAlign w:val="superscript"/>')}${run(' H')}${run('2', '<w:vertAlign w:val="subscript"/>')}${run('O')}</w:p><w:p>${run('1', '<w:vertAlign w:val="superscript"/>')}${run(' von Hand')}</w:p>`,
    `<w:p>${run('Ende')}<w:r><w:br w:type="page"/></w:r>${run('Anfang')}</w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p>`,
    '<w:p><w:r><w:t>Name:</w:t></w:r><w:r><w:tab/></w:r><w:r><w:tab/><w:t>Anna</w:t><w:br/><w:t>Zeile 2</w:t><w:noBreakHyphen/><w:t>b</w:t></w:r></w:p>',
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:t>Seite 3</w:t></w:r></w:p>',
    '<w:p><w:r><w:sym w:font="Wingdings" w:char="F0FE"/></w:r><w:r><w:t xml:space="preserve"> ja </w:t></w:r><w:r><w:sym w:font="Wingdings" w:char="F0A8"/><w:t xml:space="preserve"> nein</w:t></w:r></w:p>',
    `<w:sdt><w:sdtPr><w:alias w:val="x"/></w:sdtPr><w:sdtContent>${para('Im Steuerelement')}</w:sdtContent></w:sdt>`,
    '<w:p><m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup><m:sSub><m:e><m:r><m:t>y</m:t></m:r></m:e><m:sub><m:r><m:t>1</m:t></m:r></m:sub></m:sSub></m:oMath></w:p>',
  ].join('');
  const lines = await word(body, {
    footnotes: `<w:footnote w:id="-1" w:type="separator"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:id="2">${para('Nach Art. 9.')}</w:footnote>`,
    comments: `<w:comment w:id="5" w:author="Peter">${para('Bitte')}${para('klären.')}</w:comment>`,
    header1: para('Muster AG'), header2: para('Muster AG'), footer1: `${para('Vertrag 17')}${para('4')}`,
  });
  assert.deepEqual(lines, [
    'Der Gerichtsstand ist Zürich [Footnote: Nach Art. 9.]. [Comment by Peter: Bitte klären.]', 'Hier steht es.', 'Ein neuer Absatz', 'Sichtbar und offen', '10^5 H2O', '1 von Hand', 'Ende', 'Anfang', '',
    'Name:\tAnna', 'Zeile 2-b', 'Seite 3', '☒ ja ☐ nein', 'Im Steuerelement', '(a)/(b)x^(2)y_(1)', '', '[Header and footer]', 'Muster AG', 'Vertrag 17',
  ]);
});

test('a Word document that is too long is read up to a paragraph, and says so', async () => {
  const doc = await readDocument(wordOf(Array.from({ length: 50 }, (_, i) => para(`Paragraph ${i + 1}`)).join('')), 'word', new Room(30));
  assert.deepEqual(doc, { text: 'Paragraph 1\nParagraph 2\nParagraph 3', missing: 'Only its beginning is here: the document is too long.' });
});

test('pictures and text boxes in a Word document', async () => {
  const drawing = (inner: string, about = ''): string => `<w:r><w:drawing><wp:inline><wp:docPr id="1" name="Bild 1"${about && ` descr="${about}"`}/>${inner}</wp:inline></w:drawing></w:r>`;
  const textBox = `<wps:txbx><w:txbxContent>${para('Im Textfeld')}</w:txbxContent></wps:txbx>`;
  const lines = await word(
    `<w:p><w:r><w:t xml:space="preserve">Siehe </w:t></w:r>${drawing('<pic:pic/>', 'Lageplan')}</w:p><w:p>${drawing('<pic:pic/>')}</w:p>` +
      `<w:p><w:r><mc:AlternateContent><mc:Choice><w:drawing>${textBox}</w:drawing></mc:Choice><mc:Fallback><w:pict>${textBox}</w:pict></mc:Fallback></mc:AlternateContent></w:r><w:r><w:t>Daneben</w:t></w:r></w:p>`,
  );
  assert.deepEqual(lines, ['Siehe [Picture: Lageplan]', '[Picture]', 'Daneben', 'Im Textfeld']);
  assert.deepEqual(await word(`<mc:AlternateContent><mc:Choice>${para('Neu')}</mc:Choice><mc:Fallback>${para('Alt')}</mc:Fallback></mc:AlternateContent>`), ['Neu']);
});

// ---------- Excel ----------

test('the cells of an Excel workbook, with the letters of the columns and the numbers of the rows', async () => {
  const cell = (r: string, v: string | number, more = ''): string => `<c r="${r}" ${more}><v>${v}</v></c>`;
  const book = excelOf({
    strings: ['Position', 'Betrag', '<r><t>Miete </t></r><r><t>Lager</t></r><rPh><t>nicht das</t></rPh>', 'zwei\nZeilen', 'weit weg'],
    formats: ['#,##0.00 [$CHF-807]', 'dd.mm.yyyy', '0.0%', 9, 14],
    states: { Geheim: 'hidden' },
    sheets: {
      'Kosten 2026': [
        `<row r="1">${cell('A1', 0, 't="s"')}${cell('B1', 1, 't="s"')}</row>`,
        `<row r="3">${cell('A3', 2, 't="s"')}${cell('B3', 1200.5, 's="1"')}${cell('C3', 46419, 's="2"')}</row>`,
        `<row r="4">${cell('A4', 3, 't="s"')}<c r="B4"><f>SUM(B1:B3)</f></c>${cell('C4', 0.125, 's="3"')}${cell('AB4', 4, 't="s"')}</row>`,
        `<row r="5"><c r="A5" s="1"/>${cell('B5', 1, 't="b"')}${cell('C5', '#DIV/0!', 't="e"')}<c r="D5" t="inlineStr"><is><t>007</t><rPh><t>nicht das</t></rPh></is></c></row>`,
        `<row><c><v>6</v></c><c t="str"><f>"0"&amp;"1"</f><v>01</v></c><c t="d"><v>2026-02-01T00:00:00</v></c>${cell('D6', 0.5, 's="4"')}${cell('AB6', 46419, 's="5"')}</row>`,
      ].join(''),
      Geheim: `<row r="1">${cell('A1', 0.1 + 0.2)}</row>`,
      Leer: '',
      Diagramm: 'chart',
    },
  });
  const doc = await textOf(book);
  assert.deepEqual(doc.text.split('\n'), [
    '[Sheet "Kosten 2026"]', ' | A | B | C | D | AB', '1 | Position | Betrag', '3 | Miete Lager | 1200.50 CHF | 2027-02-01', '4 | zwei / Zeilen | =SUM(B1:B3) | 12.5% |  | weit weg', '5 |  | TRUE | #DIV/0! | 007', '6 | 6 | 01 | 2026-02-01 | 50% | 2027-02-01',
    '', '[Sheet "Geheim", hidden]', ' | A', '1 | 0.3', '', '[Sheet "Leer", empty]', '', '[Sheet "Diagramm", only a chart]',
  ]);
  assert.equal(doc.size, '4 sheets');
  assert.equal(doc.missing, undefined);
  // some workbooks, mostly from old Macs, count from 1904
  assert.equal((await textOf(excelOf({ sheets: { S: `<row r="1">${cell('A1', 44957, 's="1"')}</row>` }, formats: [14], from1904: true }))).text, '[Sheet "S"]\n | A\n1 | 2027-02-01');
});

test('rows, columns and sheets that the user does not see are marked as hidden', async () => {
  const row = (r: number, more = ''): string => `<row r="${r}" ${more}>${['A', 'B', 'C', 'E'].map((c) => `<c r="${c}${r}"><v>${r}</v></c>`).join('')}</row>`;
  const rows = [row(1), row(2, 'hidden="1"'), row(3, 'hidden="true" outlineLevel="1"'), row(4, 'hidden="false"'), row(5, 'hidden="0"'), '<row r="6" hidden="1"/>'].join('');
  const cols = '<cols><col min="1" max="1" width="9" hidden="false"/><col min="2" max="3" width="0" hidden="1" customWidth="1"/><col min="4" max="4" hidden="true"/><col min="6" max="16384" hidden="1"/></cols>';
  const sheets = { Kosten: `${cols}<sheetData>${rows}</sheetData>`, Offen: row(1), Zu: row(1), 'Ganz zu': row(1) };
  const { text } = await textOf(excelOf({ sheets, states: { Offen: 'visible', Zu: 'hidden', 'Ganz zu': 'veryHidden' } }));
  assert.deepEqual(text.split('\n'), [
    '[Sheet "Kosten"]', ' | A | B (hidden) | C (hidden) | E', '1 | 1 | 1 | 1 | 1', '2 (hidden) | 2 | 2 | 2 | 2', '3 (hidden) | 3 | 3 | 3 | 3', '4 | 4 | 4 | 4 | 4', '5 | 5 | 5 | 5 | 5',
    ...['Offen"', 'Zu", hidden', 'Ganz zu", hidden'].flatMap((name) => ['', `[Sheet "${name}]`, ' | A | B | C | E', '1 | 1 | 1 | 1 | 1']),
  ]);
});

test('a heading over several columns stands above each of them, a title over the whole sheet once', async () => {
  const row = (r: number, cells: Record<string, string>): string => `<row r="${r}">${Object.entries(cells).map(([c, v]) => `<c r="${c}${r}" t="str"><v>${v}</v></c>`).join('')}</row>`;
  const rows = [row(1, { A: 'Budget' }), row(2, { B: 'Halbjahr 1', D: 'Halbjahr 2' }), row(3, { A: 'Position', B: 'Q1', C: 'Q2', D: 'Q3', E: 'Q4' }), row(4, { A: 'Miete', B: '1', C: '2', D: '3', E: '4' }), row(5, { B: '5' })];
  const { text } = await textOf(excelOf({ sheets: { S: `<sheetData>${rows.join('')}</sheetData><mergeCells><mergeCell ref="A1:E1"/><mergeCell ref="B2:C2"/><mergeCell ref="D2:E2"/><mergeCell ref="A4:A5"/><mergeCell ref="C5"/></mergeCells>` } }));
  assert.deepEqual(text.split('\n').slice(2), ['1 | Budget', '2 |  | Halbjahr 1 | Halbjahr 1 | Halbjahr 2 | Halbjahr 2', '3 | Position | Q1 | Q2 | Q3 | Q4', '4 | Miete | 1 | 2 | 3 | 4', '5 | Miete | 5']);
});

test('numbers, dates and times as a sheet shows them', () => {
  const cases: [string, number, string][] = [
    ['', 0.1 + 0.2, '0.3'], ['', 7612345678901, '7612345678901'], ['', 1234.5678, '1234.5678'], ['0', 0.5, '1'], ['#,##0.00', 1.005, '1.01'], ['0.00', -0.001, '0.00'], ['0.00', -1234.567, '-1234.57'],
    ['0%', 0.15, '15%'], ['0.00%', 0.12345, '12.35%'], ['#,##0.00\\ "€"', 12.5, '12.50 €'], ['_-* #,##0.00\\ [$CHF-807]_-;-* #,##0.00\\ [$CHF-807]_-', 3, '3.00 CHF'], ['$#,##0', 1999.6, '2000 $'], ['0.0" kg"', 12.5, '12.5 kg'], ['0.0\\k\\g', 12.5, '12.5 kg'],
    ['# ?/?', 0.5, '0.5'], ['0.00E+00', 12345.678, '12345.678'], ['[Red]0.0;[Blue]0', 2, '2.0'], ['"Tag "0', 5, '5 Tag'],
    ['dd.mm.yyyy', 46419, '2027-02-01'], ['m/d/yy', 60.4, '1900-02-29'.replace('02-29', '02-28')], ['yyyy', 1, '1900-01-01'], ['[$-807]dddd, d. mmmm yyyy', 46501, '2027-04-24'], ['mmm yy', 46419, '2027-02-01'], ['mmmm', 46419, '2027-02-01'], ['dd.mm.yyyy hh:mm', 46054.604166667, '2026-02-01 14:30'],
    ['hh:mm', 0.375, '09:00'], ['[Red]hh:mm', 0.375, '09:00'], ['h:mm:ss AM/PM', 0.75, '18:00:00'], ['mm:ss.0', 0.001, '00:01:26'], ['[h]:mm', 1.2395833333, '29:45'], ['[h]:mm:ss', 0.5, '12:00:00'], ['[mm]:ss', -0.001, '-0:01:26'], ['yyyy', -5, '-5'], ['yyyy', 9e6, '9000000'],
  ];
  for (const [code, n, expected] of cases) assert.equal(shown(n, formatOf(code)), expected, `${n} as ${code}`);
});

test('amounts in thousands, numbers with leading zeros, and formats for some numbers only: the digits are the ones that Excel shows', async () => {
  // what the real Excel shows for these, without its separators, with a unit behind an amount and a minus in place of brackets
  const cases: [string, number, string][] = [
    ['#,##0,', 1234567, '1235'], ['#,##0," TCHF"', 1234567, '1235 TCHF'], ['0.0,,"M"', 12345678, '12.3 M'], ['0,.0', 12345, '12.3'], ['0,,.00', 1234567, '1.23'], ['#,##0.00,\\ "€"', 1234567, '1234.57 €'], ['0.0,%', 5, '0.5%'], ['0,000', 1234567, '1234567'],
    ['#,##0\\,', 5, '5'], ['0%,', 5, '500%'], ['#,##0,', 5, '0'], ['#,##0,', -5, '0'], ['0.0,,', 0.5, '0.0'], ['#,##0.00', 2.8e-14, '0.00'], ['000.0', 1e-7, '000.0'],
    ['00000', 123, '00123'], ['000\\ 000\\ 00\\ 00', 441234567, '044 123 45 67'], ['"+"00" "00" "000" "00" "00', 41441234567, '+41 44 123 45 67'], ['000-00-0000', 1234567, '001-23-4567'], ['"CH-"0000', 5, 'CH-0005'], ['"CH-"0000', 1234567, 'CH-1234567'],
    ['(000) 000-0000', 441234567, '(044) 123-4567'], ['0000"."00', 12345, '0123.45'], ['00.00%', 0.0525, '05.25%'], ['"("000.00") Stk"', 7.5, '(007.50) Stk'], ['00000', -5, '-00005'], ['0000,', 44123, '0044'], ['00,000', 5, '00005'], ['0"h "00"min"', 123, '1h 23min'], ['0##', 5, '05'], ['0_ 000', 5, '0 005'], ['## ## ## ##', 12345678, '12 34 56 78'], ['###\\.###\\.###\\.###', 203000113010, '203.000.113.010'],
    // a separator for thousands that is a text in the format, because it isn't the one of that PC
    ['# ##0', 44123, '44123'], ['# ##0', 5, '5'], ['#\\,##0.00', 1234567.891, '1234567.89'], ['#\\ ###\\ ##0.00\\ "€"', -1234567.891, '-1234567.89 €'], ['"CHF "#"\'"##0', 1234567, '1234567 CHF'], ['#\\.##0,', 1234567, '1235'],
    ...[[5, '5'], [5000, '5.0 K'], [2_500_000, '2.5 M'], [-5000, '-5000']].map(([n, text]) => ['[>=1000000]0.0,,"M";[>=1000]0.0,"K";0', n, text] as [string, number, string]),
    ...[[5, '5'], [5000, '5.0 K'], [2_500_000, '2.5 M']].map(([n, text]) => ['[<1000]0;[<1000000]0.0,"K";0.0,,"M"', n, text] as [string, number, string]),
    ...[[123, '123.0'], [5, '5'], [-5, '-5.00']].map(([n, text]) => ['[>100]0.0;0.00;0', n, text] as [string, number, string]),
    ...[[5, '5.0'], [5.5, '6']].map(([n, text]) => ['[=5]0.0;[<>5]0', n, text] as [string, number, string]),
    ['[>=1000]0.0,"K"', 0.1234, '0.1234'], ['[<=9999999]###-####;(###) ###-####', 5551234567, '(555) 123-4567'], ['"Soll "0;"Haben "0', -5, '-5 Haben'], ['0.0%;▼0.0%', -0.05, '-5.0% ▼'], ['0;@', -5, '-5'], ['0.0;;', -5, '-5.0'], ['[h]:mm;@', -0.5, '-12:00'],
  ];
  for (const [code, n, expected] of cases) assert.equal(shown(n, formatOf(code)), expected, `${n} as ${code}`);
  const { text } = await textOf(excelOf({ sheets: { S: '<row r="1"><c r="A1" s="1"><v>1234567</v></c><c r="B1" s="2"><v>123</v></c></row>' }, formats: ['#,##0," TCHF"', '00000'] }));
  assert.equal(text, '[Sheet "S"]\n | A | B\n1 | 1235 TCHF | 00123');
});

test('a sheet that is too long is read up to a row, and says so', async () => {
  const million = await textOf(excelOf({ sheets: { Big: `<row>${'<c t="str"><v>x</v></c>'.repeat(20)}</row>`.repeat(50_001) } }));
  assert.deepEqual([million.text.match(/x/g)?.length, million.missing], [1_000_000, 'Not all rows are here, because there are too many: Big.']);
  const rows = Array.from({ length: 50 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`).join('');
  const doc = await readDocument(excelOf({ sheets: { Lang: rows, Danach: rows } }), 'excel', new Room(100));
  assert.ok('text' in doc);
  assert.match(doc.text, /^\[Sheet "Lang"\]\n \| A\n1 \| 0\n2 \| 1\n(?:\d+ \| \d+\n)+\n\[Sheet "Danach", not read\]$/);
  assert.equal(doc.missing, 'Not all rows are here, because there are too many: Lang, Danach.');
});

// ---------- PowerPoint ----------

test('a PowerPoint presentation, slide by slide in the order of the show', async () => {
  const table = '<p:graphicFrame><p:xfrm><a:off x="0" y="3000000"/></p:xfrm><a:graphic><a:graphicData><a:tbl><a:tr><a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>Kosten</a:t></a:r></a:p></a:txBody></a:tc><a:tc hMerge="1"/></a:tr><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Miete</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>10</a:t></a:r><a:r><a:rPr baseline="30000"/><a:t>3</a:t></a:r></a:p></a:txBody></a:tc></a:tr><a:tr><a:tc vMerge="1"/><a:tc><a:txBody><a:p><a:r><a:t>ab </a:t></a:r><a:fld type="datetime1"><a:t>1. Mai</a:t></a:fld></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>';
  const diagram = '<p:graphicFrame><a:graphic><a:graphicData><dgm:relIds r:dm="rId9" r:lo="rId7"/></a:graphicData></a:graphic></p:graphicFrame>';
  const chart = '<p:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rId4"/></a:graphicData></a:graphic></p:graphicFrame>';
  const doc = await textOf(
    powerPointOf(
      [
        { shapes: `${shape('rechts', { x: 5_000_000, y: 2_000_000 })}${shape('links', { x: 100_000, y: 2_100_000 })}${table}${shape('Phase 1\n Netzwerk\n  Kabel', { type: 'body' })}${shape('Zeitplan', { type: 'title' })}${shape('4', { type: 'sldNum' })}<mc:AlternateContent><mc:Choice>${shape('ganz unten', { x: 0, y: 6_000_000 }).replace('</a:t>', '</a:t></a:r><a:br/><a:r><a:t>zweite Zeile</a:t>')}</mc:Choice><mc:Fallback>${shape('alt')}</mc:Fallback></mc:AlternateContent>`, notes: 'Hier auf die Kosten eingehen.' },
        { shapes: `<p:grpSp><p:grpSpPr/>${shape('In der Gruppe')}</p:grpSp><p:pic><p:nvPicPr><p:cNvPr id="4" name="Bild" descr="Der neue\nRaum"/></p:nvPicPr></p:pic>${diagram}${chart}`, hidden: true, links: { rId9: 'diagramData /ppt/diagrams/data1.xml' } },
        { shapes: '' },
      ],
      { 'ppt/diagrams/data1.xml': '<dgm:dataModel><dgm:ptLst><dgm:pt><dgm:t><a:p><a:r><a:t>Schritt 1</a:t></a:r></a:p></dgm:t></dgm:pt><dgm:pt type="parTrans"/><dgm:pt><dgm:t><a:p><a:r><a:t>Schritt 2</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>' },
    ),
  );
  assert.deepEqual(doc.text.split('\n'), [
    '[Slide 1 of 3]', '# Zeitplan', '', 'Phase 1', '  - Netzwerk', '    - Kabel', '', 'links', 'rechts', '', 'Kosten | Kosten', 'Miete | 10^3', 'Miete | ab 1. Mai', '', 'ganz unten', 'zweite Zeile', '', 'Notes:', 'Hier auf die Kosten eingehen.', '',
    '[Slide 2 of 3, hidden]', 'In der Gruppe', '[Picture: Der neue Raum]', '', 'Schritt 1', 'Schritt 2', '', '[Chart]', '', '[Slide 3 of 3]', '(no text on this slide)',
  ]);
  assert.equal(doc.size, '3 slides');
  const long = await readDocument(powerPointOf(Array.from({ length: 9 }, () => ({ shapes: shape('A slide') }))), 'powerpoint', new Room(50));
  assert.deepEqual(long, { text: '[Slide 1 of 9]\nA slide\n\n[Slide 2 of 9]\nA slide\n\n[Slide 3 of 9]\nA slide', size: '9 slides', missing: 'Only the first 3 slides are here: the presentation is too long.' });
});

// ---------- files that aren't in order ----------

test('a list of logins stays masked on the next page and slide, and below a long row', async () => {
  const first = [['System', 'User', 'Password'], ['SAP', 'anna', 'Winter2026!']];
  const next = [['VPN', 'bob', 'Summer2027!']];
  const page = (rows: string[][]): Placed[] => rows.flatMap((row, y) => row.map((text, x) => at(text, 50 + x * 130, 100 + y * 16)));
  const cell = (text: string): string => `<a:tc><a:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></a:txBody></a:tc>`;
  const slide = (rows: string[][]): { shapes: string } => ({ shapes: `${shape('Logins')}<p:graphicFrame><p:xfrm><a:off x="0" y="3000000"/></p:xfrm><a:graphic><a:graphicData><a:tbl>${rows.map((row) => `<a:tr>${row.map(cell).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>` });
  // too long for one line, so each line of its first cell stands on its own
  const long = ['ERP\nBern', 'eve', 'Autumn2028!', 'A remark on this login. '.repeat(14)];
  const word = wordTable([...first, long, ...next].map((row) => row.map((text) => text.split('\n').map((line) => para(line)).join(''))));
  for (const file of [pdfOf([page(first), [at('Logins', 50, 40), ...page(next)]]), powerPointOf([slide(first), slide(next)]), wordOf(word)]) {
    const { text } = await textOf(file);
    assert.match(text, /VPN \| bob \| Summer2027!/);
    assert.doesNotMatch(maskSecretsKeepingLines(text), /20\d\d!/);
  }
});

test('why an Office document can\'t be read', async () => {
  const word = wordOf(para('Hello'));
  // the end is missing, where the parts are listed, or it leads to a place outside of the file
  for (const n of [30, 5]) assert.deepEqual(await read(word.subarray(0, word.length - n)), { why: 'It is damaged.' });
  const astray = Buffer.from(word);
  astray.writeUInt32LE(0x7fffffff, astray.length - 6);
  assert.deepEqual(await readDocument(astray, 'word'), { why: 'It is damaged.' });
  assert.deepEqual(await read(wordOf('')), { why: 'It has no text.' });
  assert.deepEqual(await read(zipOf({ 'word/document.xml': '<w:document/>' })), { why: 'It is damaged.' });
  assert.deepEqual(await read(zipOf({ '_rels/.rels': links({ rId1: 'officeDocument word/document.xml' }), 'word/document.xml': '<w:document><w:body>' })), { why: 'It is damaged.' });
  assert.deepEqual(await read(zipOf({ 'word/document.xml': 'x' }, { flags: 1 })), { why: 'It has a password.' });
  // what AutomCode itself does wrong has a name for the log
  const wrong = { add: () => undefined, get full(): boolean { throw new TypeError('oops'); } } as unknown as Room;
  const { why, bug } = (await readDocument(word, 'word', wrong)) as { why: string; bug: string };
  assert.deepEqual([why, bug.split('\n')[0]], ["AutomCode can't read it.", 'TypeError: oops']);
});

test('a document can\'t fill the memory with little', async () => {
  // a text that names itself again and again, which has no place in an Office document
  const doctype = '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]>';
  assert.deepEqual(await read(zipOf({ '_rels/.rels': links({ rId1: 'officeDocument word/document.xml' }), 'word/document.xml': `${doctype}<w:document><w:body>${para('&b;')}</w:body></w:document>` })), { why: 'It is damaged.' });
  // a few bytes that unpack to a lot of nothing: the parts share the room for all of them
  const zip = new Zip(zipOf({ a: ' '.repeat(600), b: ' '.repeat(600), c: 'x' }), 1000);
  assert.equal(zip.read('a')?.length, 600);
  assert.throws(() => zip.read('b'), /too large/);
  assert.equal(zip.read('c'), 'x');
});

test('parts of a ZIP: stored or packed, with short or long numbers, in UTF-16, with a backslash, and one that isn\'t there', () => {
  for (const packed of [false, true]) {
    for (const long of [false, true]) {
      const zip = new Zip(zipOf({ 'Xl\\Workbook.xml': 'the first', 'u.xml': Buffer.from('\uFEFFgrün', 'utf16le') }, { packed, long }));
      assert.deepEqual([zip.read('xl/workbook.xml'), zip.read('/u.xml'), zip.read('other')], ['the first', '\uFEFFgrün', undefined]);
    }
  }
});

// ---------- the thread ----------

const temps: string[] = [];
after(() => Promise.all(temps.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 }))));

/** A script in place of the one that reads documents. It has `post`, the document in `data`, and what to do with it in `task`. */
async function thread(script: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-thread-'));
  temps.push(dir);
  const file = path.join(dir, 'thread.js');
  await writeFile(file, `const { parentPort, workerData: { data, task } } = require('node:worker_threads');\nconst post = (r) => parentPort.postMessage(r);\n${script}\n`);
  return file;
}

const bytes = (text: string): Buffer => Buffer.from(text);

test('the thread reads every format as it is read without it', async () => {
  const reader = new DocumentReader(THREAD, assert.fail);
  const files = [pdfOf([[at('A page', 50, 100)]]), wordOf(para('A letter')), excelOf({ sheets: { Costs: '<row r="1"><c r="A1"><v>5</v></c></row>' } }), powerPointOf([{ shapes: shape('A slide') }]), pdfOf([[]], { password: true })];
  for (const data of files) assert.deepEqual(await reader.read(data, (kindOf(data, '') as { format: 'pdf' }).format), await read(data));
});

test('a PDF that gives the places of its pages wrongly is read all the same', async () => {
  const pdf = pdfOf(['One', 'Two', 'Three'].map((t) => [at(t, 50, 100)]), { ownFont: true }).toString('latin1');
  const pages = [...pdf.matchAll(/(\d+) 0 obj\n<< \/Type \/Page /g)].map((m) => Number(m[1]));
  let n = 0;
  const wrong = pdf.replace(/^\d{10}(?= 00000 n )/gm, (place) => (pages.slice(1).includes(++n) ? String(Number(place) + 1).padStart(10, '0') : place));
  assert.notEqual(wrong, pdf);
  // PDF.js looks for them, and leaves a promise behind that failed
  const { text } = (await new DocumentReader(THREAD, assert.fail).read(Buffer.from(wrong, 'latin1'), 'pdf')) as DocumentText;
  assert.deepEqual(text.split('\n').filter((l) => /^\w/.test(l)), ['One', 'Two', 'Three']);
});

test('a document is read once, and two of them one after the other, as are the pictures of a page', async () => {
  const reader = new DocumentReader(await thread("const from = Date.now(); setTimeout(() => post({ text: JSON.stringify({ from, to: Date.now(), was: Buffer.from(data).toString(), task, env: process.env }) }), 60);"));
  const page = { page: 3, halves: true, limits: { maxSide: 1, maxPixels: 2, maxBytes: 3 } };
  const all = await Promise.all([...['one', 'two', 'one'].map((t) => reader.read(bytes(t), 'word')), reader.picture(bytes('two'), page), reader.picture(bytes('two'), page)]);
  const [a, b, again, c, d] = all.map((r) => JSON.parse((r as unknown as DocumentText).text));
  assert.deepEqual([a.was, a.task, b.was], ['one', { format: 'word' }, 'two']);
  assert.deepEqual(a.env, {}, 'what is in the variables of the system is none of its business');
  assert.deepEqual(again, a);
  assert.deepEqual([c.was, c.task], ['two', page]);
  // no two threads at the same time, and a picture is made each time: nobody asks for it twice
  for (const [first, second] of [[a, b], [b, c], [c, d]]) assert.ok(second.from >= first.to, `${second.from} ${first.to}`);
  assert.deepEqual(JSON.parse((await reader.read(bytes('one'), 'word') as DocumentText).text), a);
});

test('Stop ends the wait for a document, and its text is there the next time', { timeout: 60_000 }, async () => {
  // it reads until the file "enough" is there, so what waits for it never ends
  const file = await thread("const t = setInterval(() => { if (!require('node:fs').existsSync(__dirname + '/enough')) return; clearInterval(t); post({ text: 'read' }); }, 10);");
  const reader = new DocumentReader(file);
  const stop = new AbortController();
  const waiting = reader.read(bytes('a'), 'pdf', stop.signal);
  stop.abort();
  assert.deepEqual(await waiting, { why: 'Stopped.' });
  assert.deepEqual(await reader.read(bytes('a'), 'pdf', stop.signal), { why: 'Stopped.' });
  await writeFile(path.join(path.dirname(file), 'enough'), '');
  assert.deepEqual(await reader.read(bytes('a'), 'pdf', new AbortController().signal), { text: 'read' });
  const page = { page: 1, halves: false, limits: { maxSide: 1, maxPixels: 2, maxBytes: 3 } };
  assert.deepEqual(await reader.picture(bytes('a'), page, stop.signal), { why: 'Stopped.' });
});

test('a document that hangs or crashes the thread holds up nothing, and what is AutomCode\'s own fault is noted', async () => {
  const problems: string[] = [];
  const script = await thread(`
    const what = Buffer.from(data).toString();
    if (what === 'hang') for (;;);
    if (what === 'crash') throw new Error('it broke');
    if (what === 'exit') process.exit(1);
    if (what === 'memory') { const all = []; for (;;) all.push(new Array(1e6).fill(all.length + 0.5)); }
    if (what === 'bug') post({ why: "AutomCode can't read it.", bug: 'TypeError: x is not a function\\n    at read' });
    post({ text: what });`);
  const reader = new DocumentReader(script, (e) => problems.push(e.stack?.split('\n')[0] ?? ''), 4000);
  const read = (what: string): Promise<Reading> => reader.read(bytes(what), 'pdf');
  assert.deepEqual(await read('memory'), { why: 'It is too large.' });
  const quick = new DocumentReader(script, () => assert.fail(), 300);
  assert.deepEqual(await quick.read(bytes('hang'), 'pdf'), { why: 'Reading it takes too long.' });
  assert.deepEqual(problems.splice(0), []);
  assert.deepEqual(await read('crash'), { why: "AutomCode can't read it." });
  assert.deepEqual(await read('exit'), { why: "AutomCode can't read it." });
  assert.equal(((await read('bug')) as { why: string }).why, "AutomCode can't read it.");
  assert.deepEqual(problems, ['Error: it broke', 'TypeError: x is not a function']);
  // the same for the pictures of a page
  const page = { page: 1, halves: false, limits: { maxSide: 1, maxPixels: 2, maxBytes: 3 } };
  assert.equal(((await reader.picture(bytes('bug'), page)) as { why: string }).why, "AutomCode can't read it.");
  assert.deepEqual([await reader.picture(bytes('crash'), page), problems.splice(2)], [{ why: "AutomCode can't read it." }, ['TypeError: x is not a function', 'Error: it broke']]);
  assert.deepEqual(await read('fine'), { text: 'fine' });
  const missing = new DocumentReader(path.join(path.dirname(script), 'gone.js'), (e) => problems.push(e.message));
  assert.deepEqual(await missing.read(bytes('a'), 'pdf'), { why: "AutomCode can't read it." });
  assert.match(problems.at(-1) ?? '', /Cannot find module/);
});

test('what went wrong once may work the next time; the texts of old documents make way for new ones', async () => {
  const flaky = path.join(path.dirname(await thread('')), 'later.js');
  const problems: string[] = [];
  const reader = new DocumentReader(flaky, (e) => problems.push(e.message));
  assert.ok('why' in (await reader.read(bytes('a'), 'pdf')));
  await writeFile(flaky, "const { parentPort, workerData } = require('node:worker_threads');\nparentPort.postMessage({ text: Math.random() + 'x'.repeat(Number(Buffer.from(workerData.data).toString().slice(1))) });\n");
  assert.ok('text' in (await reader.read(bytes('a'), 'pdf')));
  const start = async (what: string): Promise<string> => ((await reader.read(bytes(what), 'pdf')) as DocumentText).text.slice(0, 10);
  const [a, b] = [await start('a8000000'), await start('b8000000')];
  assert.equal(await start('a8000000'), a);
  await start('c8000000'); // now b is the one that nobody asked for lately
  assert.deepEqual([(await start('a8000000')) === a, (await start('b8000000')) === b], [true, false]);
  assert.equal(problems.length, 1);
});

test('a document is read without a way into a network', async () => {
  // the thread takes them away before it touches the document
  assert.match(await readFile('src/documents/worker.ts', 'utf8'), /\ncloseNetwork\(\);\n[^]*workerData as/);
  const ways = ['fetch', 'Request', 'WebSocket', 'EventSource', 'XMLHttpRequest'];
  const kept = ways.map((w) => [w, Object.getOwnPropertyDescriptor(globalThis, w)] as const);
  assert.ok('fetch' in globalThis);
  try {
    closeNetwork();
    assert.deepEqual(ways.filter((w) => w in globalThis), []);
    assert.deepEqual(await read(pdfOf([[at('A page', 50, 100)]])), { text: '[Page 1 of 1]\nA page', size: '1 page' });
  } finally {
    for (const [w, was] of kept) if (was) Object.defineProperty(globalThis, w, was);
  }
  // an update of the library for PDFs could bring another one along
  assert.deepEqual((await readFile(THREAD, 'utf8')).match(/\((["'`])(?:node:)?(?:https?|http2|net|tls|dns|dgram|undici|inspector|child_process)(?:\/\w+)?\1\)/g), null);
});

test('XML as Office writes it', () => {
  const root = parseXml('\uFEFF<?xml version="1.0"?>\n<!-- a <b> --><w:a x:Id = "1 &gt; 0" name=\'"q"\' t="a > b"><b/>1 &lt; 2 &#252;&#xFC; &other; <![CDATA[<raw>]]></w:a>');
  assert.equal(root.name, 'a');
  assert.deepEqual([attr(root, 'Id'), attr(root, 'x:Id'), attr(root, 'name'), attr(root, 't'), attr(root, 'none')], ['1 > 0', '1 > 0', '"q"', 'a > b', undefined]);
  assert.deepEqual(root.children.map((c) => (typeof c === 'string' ? c : c.name)), ['b', '1 < 2 üü &other; ', '<raw>']);
  for (const broken of ['<a><b></a></b>', '<a>', 'no tags', '<a', '<a b="c>', '<!-- ']) assert.throws(() => parseXml(broken), /damaged/);
});
