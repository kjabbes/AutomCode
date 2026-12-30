import { oneLine } from '../shared/text';
import type { OfficeFile } from './office';
import { again, type DocumentText, levelOf, raised, type Room, tableLines, tidy, whole } from './text';
import { attr, child, childrenOf, type El, inside, isEl } from './xml';

// The text of a Word document: its headings, lists with the numbers that Word shows, tables, footnotes and comments.

/** Whether a property such as <w:vanish/> is on. */
const isOn = (el: El | undefined): boolean => el !== undefined && !['0', 'false', 'off'].includes(attr(el, 'val') ?? '');

export function readWord(file: OfficeFile, room: Room): DocumentText {
  const lines = new WordReader(file).all(room);
  return { text: tidy(lines).join('\n'), ...(room.full ? { missing: 'Only its beginning is here: the document is too long.' } : {}) };
}

class WordReader {
  private readonly styles: Styles;
  private readonly numbers: Numbers;
  private readonly notes: Map<string, string>;

  constructor(private readonly file: OfficeFile) {
    this.styles = new Styles(file.part('styles'));
    this.numbers = new Numbers(file.part('numbering'));
    this.notes = new Map();
    for (const [type, name] of [['footnotes', 'footnote'], ['endnotes', 'endnote'], ['comments', 'comment']]) {
      for (const note of childrenOf(file.part(type), name)) {
        const author = name === 'comment' ? attr(note, 'author') : undefined;
        const text = oneLine(this.blocks(note).join(' '));
        if (text) this.notes.set(`${name}${attr(note, 'id')}`, ` [${name === 'comment' ? 'Comment' : 'Footnote'}${author ? ` by ${author}` : ''}: ${text}]`);
      }
    }
  }

  all(room: Room): string[] {
    const lines: string[] = [];
    for (const el of childrenOf(child(this.file.xml(this.file.main), 'body'))) {
      if (room.full) break;
      room.add(lines, ...this.blocks({ name: '', attrs: '', children: [el] }));
    }
    // each kind of page can have its own, mostly with the same text; a line without a letter is only the page number
    const edges = new Set(this.file.links(this.file.main).filter((l) => l.type === 'header' || l.type === 'footer').flatMap((l) => this.blocks(this.file.xml(l.path)).filter((t) => /\p{L}/u.test(t))));
    if (edges.size > 0) room.add(lines, '', '[Header and footer]', ...edges);
    return lines;
  }

  /** The paragraphs and tables in an element, line by line. */
  private blocks(parent: El | undefined): string[] {
    return childrenOf(parent).flatMap((el) => {
      switch (el.name) {
        case 'p':
          return this.paragraph(el);
        case 'tbl':
          return ['', ...this.table(el), ''];
        case 'AlternateContent':
          return this.blocks(child(el, 'Choice') ?? child(el, 'Fallback'));
        case 'del':
        case 'moveFrom':
          return [];
        // a content control, or something else that only holds blocks
        default:
          return this.blocks(el);
      }
    });
  }

  private paragraph(p: El): string[] {
    const boxes: string[] = [];
    const text = this.inline(p, '', boxes).replace(/[ \t]*\t[ \t]*/g, '\t').trim();
    const props = child(p, 'pPr');
    const style = attr(child(props, 'pStyle'), 'val');
    if (!text) return boxes.length > 0 ? boxes : [''];
    const direct = child(props, 'numPr');
    const list = direct ? { id: attr(child(direct, 'numId'), 'val'), level: levelOf(attr(child(direct, 'ilvl'), 'val')) } : this.styles.list(style);
    const label = list?.id ? this.numbers.next(list.id, list.level ?? this.numbers.levelIn(list.id, style)) : undefined;
    const heading = Number(attr(child(props, 'outlineLvl'), 'val') ?? NaN) + 1 || this.styles.heading(style);
    const start = [heading ? '#'.repeat(Math.min(heading, 6)) : '  '.repeat(label ? (list?.level ?? 0) : 0), label].filter(Boolean).join(heading ? ' ' : '');
    const line = `${start}${start && !/^ +$/.test(start) ? ' ' : ''}${text}`;
    return [...(heading ? [''] : []), ...line.split('\n'), ...boxes];
  }

  /** The text in a paragraph after `before`. What stands in a text box goes to `boxes`: it has a place of its own on the page. */
  private inline(parent: El, before: string, boxes: string[]): string {
    let text = '';
    for (const el of parent.children) {
      if (!isEl(el)) {
        if (parent.name === 't') text += el;
        continue;
      }
      text += this.one(el, before + text, boxes);
    }
    return text;
  }

  private one(el: El, before: string, boxes: string[]): string {
    switch (el.name) {
      case 'r': {
        const props = child(el, 'rPr');
        if (isOn(child(props, 'vanish'))) return '';
        const text = this.inline(el, before, boxes);
        return attr(child(props, 'vertAlign'), 'val') === 'superscript' ? raised(before, text) : text;
      }
      case 'tab':
        return '\t';
      case 'br':
      case 'cr':
        return '\n';
      case 'noBreakHyphen':
        return '-';
      case 'sym':
        return SYMBOLS[(attr(el, 'char') ?? '').toUpperCase().replace(/^F0/, '')] ?? '';
      case 'footnoteReference':
      case 'endnoteReference':
      case 'commentReference':
        return this.notes.get(`${el.name.replace('Reference', '')}${attr(el, 'id')}`) ?? '';
      case 'txbxContent':
        boxes.push(...this.blocks(el));
        return '';
      case 'drawing':
      case 'pict':
      case 'object': {
        const found = boxes.length;
        const text = this.inline(el, before, boxes);
        const about = inside(el, 'docPr').map((d) => attr(d, 'descr') || attr(d, 'title')).find(Boolean);
        return text || boxes.length > found ? text : `[Picture${about ? `: ${about.replace(/\s+/g, ' ')}` : ''}]`;
      }
      case 'AlternateContent':
        return this.inline(child(el, 'Choice') ?? child(el, 'Fallback') ?? el, before, boxes);
      // formulas: a fraction, and what is raised or lowered
      case 'f':
        return `(${this.inline(child(el, 'num') ?? el, '', boxes)})/(${this.inline(child(el, 'den') ?? el, '', boxes)})`;
      case 'sup':
        return `^(${this.inline(el, '', boxes)})`;
      case 'sub':
        return `_(${this.inline(el, '', boxes)})`;
      // properties, and what was deleted
      case 'pPr':
      case 'rPr':
      case 'sdtPr':
      case 'del':
      case 'moveFrom':
        return '';
      default:
        return this.inline(el, before, boxes);
    }
  }

  private table(table: El): string[] {
    /** what the row above has in each column, for the cells that go on over several rows */
    const above: string[] = [];
    const rows = inside(table, 'tr').filter((tr) => !child(tr, 'trPr', 'del')).map((tr) => {
      const all = inside(tr, 'tc');
      const cells: string[] = [];
      for (const tc of all) {
        const props = child(tc, 'tcPr');
        const merge = child(props, 'vMerge');
        const goesOn = merge !== undefined && attr(merge, 'val') !== 'restart';
        const text = goesOn ? again(above[cells.length] ?? '') : tidy(this.blocks(tc)).join('\n');
        const columns = whole(attr(child(props, 'gridSpan'), 'val'), 63) || 1;
        for (let i = 0; i < columns; i++) {
          above[cells.length] = text;
          cells.push(i === 0 ? text : again(text));
        }
      }
      // a title over the whole table stands there once
      return all.length === 1 ? cells.slice(0, 1) : cells;
    });
    return tableLines(rows);
  }
}

/** Signs of the font Wingdings that forms use, by their number in it. */
const SYMBOLS: Record<string, string> = { FE: '☒', FD: '☒', '78': '☒', FC: '✓', A8: '☐', '6F': '☐', '71': '☐', A7: '▪', E0: '→', D8: '►', '4A': '☺' };

// ---------- styles ----------

interface Style {
  /** in English, whatever language Word speaks */
  name: string;
  basedOn?: string;
  outline?: number;
  list?: string;
  level?: number;
}

class Styles {
  private readonly all = new Map<string, Style>();

  constructor(styles: El | undefined) {
    for (const s of childrenOf(styles, 'style')) {
      const props = child(s, 'pPr');
      const level = attr(child(props, 'numPr', 'ilvl'), 'val');
      const outline = attr(child(props, 'outlineLvl'), 'val');
      this.all.set(attr(s, 'styleId') ?? '', {
        name: attr(child(s, 'name'), 'val') ?? '',
        basedOn: attr(child(s, 'basedOn'), 'val'),
        outline: outline === undefined ? undefined : Number(outline),
        list: attr(child(props, 'numPr', 'numId'), 'val'),
        level: level === undefined ? undefined : levelOf(level),
      });
    }
  }

  /** The first thing that `look` finds in a style, or in one that it is based on. */
  private from<T>(id: string | undefined, look: (s: Style) => T | undefined): T | undefined {
    let style = id === undefined ? undefined : this.all.get(id);
    for (let n = 0; style && n < 20; n++) {
      const found = look(style);
      if (found !== undefined) return found;
      style = style.basedOn === undefined ? undefined : this.all.get(style.basedOn);
    }
    return undefined;
  }

  /** 1 for a heading of the first level or the title, 0 for other text. */
  heading(id: string | undefined): number {
    return this.from(id, ({ name, outline }) => (/^title$/i.test(name) ? 1 : outline !== undefined ? (outline < 9 ? outline + 1 : 0) : Number(/^heading (\d)$/i.exec(name)?.[1] ?? 0) || undefined)) ?? 0;
  }

  list(id: string | undefined): { id: string; level?: number } | undefined {
    return this.from(id, ({ list, level }) => (list ? { id: list, level } : undefined));
  }
}

// ---------- the numbers of lists ----------

interface Level {
  start: number;
  format: string;
  /** "%1.%2" */
  text: string;
  style?: string;
}

/** Counts the lists and headings as Word does: the numbers are not in the text of the document. */
class Numbers {
  private readonly kinds = new Map<string, Level[]>();
  private readonly lists = new Map<string, { kind: string; restart: Map<number, number> }>();
  private readonly counters = new Map<string, number[]>();
  private readonly begun = new Set<string>();

  constructor(numbering: El | undefined) {
    for (const kind of childrenOf(numbering, 'abstractNum')) {
      const levels: Level[] = [];
      for (const l of childrenOf(kind, 'lvl')) {
        const val = (name: string): string | undefined => attr(child(l, name), 'val');
        levels[levelOf(attr(l, 'ilvl'))] = { start: startOf(val('start')), format: val('numFmt') ?? 'decimal', text: val('lvlText') ?? '', style: val('pStyle') };
      }
      this.kinds.set(attr(kind, 'abstractNumId') ?? '', levels);
    }
    for (const list of childrenOf(numbering, 'num')) {
      const restart = new Map<number, number>();
      for (const o of childrenOf(list, 'lvlOverride')) {
        const start = attr(child(o, 'startOverride'), 'val');
        if (start !== undefined) restart.set(levelOf(attr(o, 'ilvl')), startOf(start));
      }
      this.lists.set(attr(list, 'numId') ?? '', { kind: attr(child(list, 'abstractNumId'), 'val') ?? '', restart });
    }
  }

  /** The level of a list that belongs to a style, as the numbered headings have it. */
  levelIn(id: string, style: string | undefined): number {
    const levels = this.kinds.get(this.lists.get(id)?.kind ?? '');
    return Math.max(0, levels?.findIndex((l) => l?.style !== undefined && l.style === style) ?? 0);
  }

  /** What stands in front of the next paragraph of a list: "4.2", "b)", or "-" for a bullet. */
  next(id: string, level: number): string | undefined {
    const list = this.lists.get(id);
    const levels = this.kinds.get(list?.kind ?? '');
    const own = levels?.[level];
    if (!list || !levels || !own) return id === '0' || !list ? undefined : '-';
    const counters = this.counters.get(list.kind) ?? [];
    this.counters.set(list.kind, counters);
    if (!this.begun.has(id)) {
      this.begun.add(id);
      for (const [l, start] of list.restart) counters[l] = start - 1;
    }
    counters[level] = (counters[level] ?? own.start - 1) + 1;
    counters.length = level + 1;
    if (own.format === 'bullet') return '-';
    return own.text.replace(/%(\d)/g, (_, d: string) => {
      const at = Number(d) - 1;
      // a level that has no number yet counts as begun
      return numeral((counters[at] ??= levels[at]?.start ?? 1), levels[at]?.format ?? 'decimal');
    });
  }
}

/** The first number of a list. It is 0 when the file has none, and Word takes no larger one. */
const startOf = (value: string | undefined): number => whole(value, 32_767);

const ROMAN: [string, number][] = [['M', 1000], ['CM', 900], ['D', 500], ['CD', 400], ['C', 100], ['XC', 90], ['L', 50], ['XL', 40], ['X', 10], ['IX', 9], ['V', 5], ['IV', 4], ['I', 1]];

function numeral(n: number, format: string): string {
  if (format === 'none') return '';
  // after z come aa, bb and so on
  if (/letter$/i.test(format)) return cased(String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.ceil(n / 26)), format);
  if (/roman$/i.test(format)) {
    let rest = n;
    return cased(ROMAN.map(([sign, value]) => { const times = Math.floor(rest / value); rest %= value; return sign.repeat(times); }).join(''), format);
  }
  return format === 'decimalZero' ? String(n).padStart(2, '0') : String(n);
}

const cased = (text: string, format: string): string => (format.startsWith('upper') ? text.toUpperCase() : text.toLowerCase());
