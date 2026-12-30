import type { OfficeFile } from './office';
import { oneLine, plural } from '../shared/text';
import { again, type DocumentText, levelOf, raised, type Room, tableLines, tidy, Unreadable } from './text';
import { attr, child, childrenOf, type El, inside, isEl } from './xml';

// The text of a PowerPoint presentation, slide by slide, with its tables and the notes for the speaker.

export function readPowerPoint(file: OfficeFile, room: Room): DocumentText {
  const links = file.links(file.main);
  const slides = childrenOf(child(file.xml(file.main), 'sldIdLst'), 'sldId').flatMap((s) => links.find((l) => l.id === attr(s, 'r:id'))?.path ?? []);
  if (slides.length === 0) throw new Unreadable('It has no slides.');
  const lines: string[] = [];
  let read = 0;
  for (const path of slides) {
    if (room.full) break;
    const slide = file.xml(path);
    const hidden = ['0', 'false'].includes(attr(slide, 'show') ?? '');
    const text = tidy(shapes(child(slide, 'cSld', 'spTree'), { file, slide: path }));
    const notes = tidy(childrenOf(child(file.part('notesSlide', path), 'cSld', 'spTree'), 'sp').filter((s) => placeholder(s) === 'body').flatMap((s) => paragraphs(child(s, 'txBody'))));
    room.add(lines, `[Slide ${++read} of ${slides.length}${hidden ? ', hidden' : ''}]`, ...(text.length > 0 ? text : ['(no text on this slide)']), ...(notes.length > 0 ? ['', 'Notes:', ...notes] : []), '');
  }
  return { text: lines.join('\n').trimEnd(), size: plural(slides.length, 'slide'), ...(read < slides.length ? { missing: `Only the first ${read} slides are here: the presentation is too long.` } : {}) };
}

const placeholder = (shape: El): string | undefined => {
  const ph = inside(childrenOf(shape).find((c) => /^nv\w*Pr$/.test(c.name)), 'ph')[0];
  return ph && (attr(ph, 'type') ?? 'content');
};

/** Half an inch: shapes whose tops are closer than that stand side by side. */
const ROW = 457_200;

/** From top to bottom, and in a row from left to right. */
function inOrder<T extends { x: number; y: number }>(shapes: readonly T[]): T[] {
  const rows: T[][] = [];
  for (const s of [...shapes].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    if (row && s.y - row[0].y < ROW) row.push(s);
    else rows.push([s]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x));
}

/** The texts of a slide from top to bottom. The file has the shapes in the order in which they were drawn. */
function shapes(tree: El | undefined, at: { file: OfficeFile; slide: string }): string[] {
  const placed = childrenOf(tree)
    .map((el) => (el.name === 'AlternateContent' ? (childrenOf(child(el, 'Choice') ?? child(el, 'Fallback'))[0] ?? el) : el))
    .map((el) => {
      const off = child(child(el, 'spPr', 'xfrm') ?? child(el, 'grpSpPr', 'xfrm') ?? child(el, 'xfrm'), 'off');
      const title = /^(?:title|ctrTitle)$/.test(placeholder(el) ?? '');
      // without a place of its own, a shape stands where the layout has it: the title on top, the text below it
      return { el, title, x: Number(attr(off, 'x') ?? 0), y: title ? -2 * ROW : off ? Number(attr(off, 'y')) : -ROW };
    });
  return inOrder(placed).flatMap(({ el, title }) => {
    switch (el.name) {
      case 'sp': {
        const kind = placeholder(el);
        if (kind === 'sldNum' || kind === 'dt' || kind === 'ftr') return [];
        const text = paragraphs(child(el, 'txBody'));
        return title && text.length > 0 ? [`# ${text.join(' ')}`] : text.length > 1 ? ['', ...text, ''] : text;
      }
      case 'grpSp':
        return shapes(el, at);
      case 'graphicFrame':
        return ['', ...graphic(el, at), ''];
      case 'pic': {
        const about = oneLine(attr(child(el, 'nvPicPr', 'cNvPr'), 'descr') ?? '');
        return [`[Picture${about ? `: ${about}` : ''}]`];
      }
      default:
        return [];
    }
  });
}

/** A table, a diagram or a chart. */
function graphic(el: El, { file, slide }: { file: OfficeFile; slide: string }): string[] {
  const table = inside(el, 'tbl')[0];
  if (table) {
    const above: string[] = [];
    return tableLines(
      childrenOf(table, 'tr').map((tr) => {
        const cells: string[] = [];
        for (const tc of childrenOf(tr, 'tc')) {
          const [across, down] = [attr(tc, 'hMerge') === '1', attr(tc, 'vMerge') === '1'];
          const text = across ? again(cells.at(-1) ?? '') : down ? again(above[cells.length] ?? '') : paragraphs(child(tc, 'txBody')).join('\n');
          above[cells.length] = text;
          cells.push(text);
        }
        return cells;
      }),
    );
  }
  // the text of a diagram (SmartArt) is in a part of its own
  const id = inside(el, 'relIds').map((r) => attr(r, 'r:dm'))[0];
  const data = id ? file.xml(file.links(slide).find((l) => l.id === id)?.path) : undefined;
  if (data) return inside(data, 'pt').flatMap((pt) => paragraphs(child(pt, 't')));
  return inside(el, 'chart').length > 0 ? ['[Chart]'] : [];
}

/** The paragraphs of a text, moved in by their level. */
function paragraphs(body: El | undefined): string[] {
  return childrenOf(body, 'p').flatMap((p) => {
    let text = '';
    for (const run of p.children) {
      if (!isEl(run)) continue;
      if (run.name === 'br') text += '\n';
      if (run.name !== 'r' && run.name !== 'fld') continue;
      const own = childrenOf(run, 't').flatMap((t) => t.children.filter((c) => !isEl(c))).join('');
      text += Number(attr(child(run, 'rPr'), 'baseline') ?? 0) > 0 ? raised(text, own) : own;
    }
    const level = levelOf(attr(child(p, 'pPr'), 'lvl'));
    return text.trim() ? text.trim().split('\n').map((l) => `${'  '.repeat(level)}${level > 0 ? '- ' : ''}${l.trim()}`) : [];
  });
}
