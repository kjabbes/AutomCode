import { registerImageDecoders } from 'unpdf';
import { OPS } from 'unpdf/pdfjs';
import type { Page, Pdf } from './pdf';

// The pictures on a page of a PDF: where each of them is, and how much of the page they take together.

/** [a b c d e f] of a PDF: what is at (x, y) goes to (ax + cy + e, bx + dy + f). */
export type Matrix = readonly number[];

/** A picture on the page. `at` puts the square from (0, 0) to (1, 1), with its top at 1, to its place there. */
export interface Placed {
  data: Uint8Array;
  width: number;
  height: number;
  /** a bit, three bytes or four bytes for each pixel, as PDF.js counts them */
  kind: number;
  /** of a mask, which says where its colour goes */
  ink?: number;
  at: Matrix;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Pictures that cover less of a page are a logo or a signature. */
const MIN_COVER = 0.1;

export interface Pictures {
  /** in the order they are painted in */
  found: Placed[];
  /** one can't be opened */
  lost: boolean;
  /** the part of the page they are on, if they cover enough of it */
  around?: Box;
}

/** What a reader sees of pictures on a page. Undefined when the page is damaged. */
export async function picturesOf(doc: Pdf, page: Page): Promise<Pictures | undefined> {
  registerImageDecoders(); // for fax, JBIG2 and JPEG 2000
  const list = await page.getOperatorList().catch(() => undefined);
  if (!list) return undefined;
  const { width, height, transform } = page.getViewport({ scale: 1 });
  const layers = await doc.getOptionalContentConfig();
  const { found, lost } = await placedOn(page, list, transform as Matrix, (group) => Boolean(layers.isVisible(group)));
  const boxes = found.map((p) => within(boxOf(p.at), width, height));
  const cover = boxes.reduce((n, b) => n + b.w * b.h, 0) / (width * height);
  return { found, lost, around: cover < MIN_COVER ? undefined : boxes.reduce(joined) };
}

// ---------- places ----------

/** First `n`, then `m`. */
export const after = (m: Matrix, n: Matrix): Matrix => {
  const [a, b, c, d, e, f] = m;
  return [a * n[0] + c * n[1], b * n[0] + d * n[1], a * n[2] + c * n[3], b * n[2] + d * n[3], a * n[4] + c * n[5] + e, b * n[4] + d * n[5] + f];
};

const areaOf = ([a, b, c, d]: Matrix): number => a * d - b * c;

export const inverse = (m: Matrix): Matrix => {
  const [a, b, c, d, e, f] = m;
  const k = areaOf(m);
  return [d / k, -b / k, -c / k, a / k, (c * f - d * e) / k, (b * e - a * f) / k];
};

/** Around the square from (0, 0) to (1, 1), wherever it goes. */
export function boxOf([a, b, c, d, e, f]: Matrix): Box {
  const x = e + Math.min(a, 0) + Math.min(c, 0);
  const y = f + Math.min(b, 0) + Math.min(d, 0);
  return { x, y, w: Math.abs(a) + Math.abs(c), h: Math.abs(b) + Math.abs(d) };
}

export function within({ x, y, w, h }: Box, width: number, height: number): Box {
  const [left, top] = [Math.max(x, 0), Math.max(y, 0)];
  return { x: left, y: top, w: Math.max(0, Math.min(x + w, width) - left), h: Math.max(0, Math.min(y + h, height) - top) };
}

function joined(a: Box, b: Box): Box {
  if (b.w * b.h === 0) return a;
  if (a.w * a.h === 0) return b;
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

// ---------- going through a page ----------

type Operators = Awaited<ReturnType<Page['getOperatorList']>>;

/** The pictures of a page, without what a reader doesn't see. */
async function placedOn(page: Page, { fnArray, argsArray }: Operators, view: Matrix, isVisible: (group: unknown) => boolean): Promise<{ found: Placed[]; lost: boolean }> {
  const found: Placed[] = [];
  let lost = false;
  let state = { at: view, ink: 0 };
  const before: (typeof state)[] = [];
  /** groups that only say how transparent others are, and layers that are switched off */
  const unseen: Record<'groups' | 'layers', boolean[]> = { groups: [], layers: [] };
  const load = (id: string): Promise<Placed | undefined> => new Promise((resolve) => (id.startsWith('g_') ? page.commonObjs : page.objs).get(id, resolve, () => resolve(undefined)));
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i] ?? []; // what is in there depends on the operator
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin || fn === OPS.beginAnnotation) before.push(state);
    if (fn === OPS.transform) state = { ...state, at: after(state.at, args) };
    else if (fn === OPS.paintFormXObjectBegin && args[0]) state = { ...state, at: after(state.at, args[0]) };
    else if (fn === OPS.beginAnnotation) state = { ink: 0, at: after(view, after(args[2], args[3])) };
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd || fn === OPS.endAnnotation) state = before.pop() ?? state;
    else if (fn === OPS.setFillRGBColor) state = { ...state, ink: greyOf(String(args[0])) };
    else if (fn === OPS.beginGroup) unseen.groups.push(Boolean(args[0]?.smask));
    else if (fn === OPS.endGroup) unseen.groups.pop();
    else if (fn === OPS.beginMarkedContent) unseen.layers.push(false);
    else if (fn === OPS.beginMarkedContentProps) unseen.layers.push(args[0] === 'OC' && !isVisible(args[1]));
    else if (fn === OPS.endMarkedContent) unseen.layers.pop();

    const isMask = fn === OPS.paintImageMaskXObject;
    if (!isMask && fn !== OPS.paintImageXObject && fn !== OPS.paintInlineImageXObject) continue;
    if (unseen.groups.includes(true) || unseen.layers.includes(true)) continue;
    const id: unknown = isMask ? args[0]?.data : args[0];
    const image = typeof id === 'string' ? await load(id) : (args[0] as Placed | undefined);
    if (!image?.data || !(image.width > 0 && image.height > 0)) lost = true;
    else if (Number.isFinite(1 / areaOf(state.at))) found.push({ data: image.data, width: image.width, height: image.height, kind: image.kind, ink: isMask ? state.ink : undefined, at: state.at });
  }
  return { found, lost };
}

/** Of a colour such as #1f2937. */
const greyOf = (colour: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16) || 0);
  return (r * 77 + g * 151 + b * 28) >> 8;
};
