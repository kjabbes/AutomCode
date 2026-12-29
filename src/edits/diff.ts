import type { DiffLine } from '../shared/protocol';

export type DiffOp = { kind: 'eq' | 'add' | 'del'; line: string };

/** Beyond this many differences the middle is shown as all removed, then all added. */
const MAX_D = 2000;

/** Myers' O((N+M)·D) line diff on the part between the common prefix and suffix. */
export function diffLines(a: string[], b: string[]): DiffOp[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head: DiffOp[] = a.slice(0, start).map((line) => ({ kind: 'eq', line }));
  const tail: DiffOp[] = a.slice(endA).map((line) => ({ kind: 'eq', line }));
  return [...head, ...myers(a.slice(start, endA), b.slice(start, endB)), ...tail];
}

function myers(a: string[], b: string[]): DiffOp[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((line) => ({ kind: 'add', line }));
  if (m === 0) return a.map((line) => ({ kind: 'del', line }));
  const max = Math.min(n + m, MAX_D);
  const offset = n + m + 1;
  const v = new Int32Array(2 * offset + 1);
  // trace[d] holds v for the diagonals -d-1..d+1 as they were before round d
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) return backtrack(trace, a, b);
    }
  }
  // too many differences: show the whole middle as replaced
  return [...a.map((line): DiffOp => ({ kind: 'del', line })), ...b.map((line): DiffOp => ({ kind: 'add', line }))];
}

function backtrack(trace: Int32Array[], a: string[], b: string[]): DiffOp[] {
  const ops: DiffOp[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d];
    const at = (k: number): number => v[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : at(prevK);
    const prevY = d === 0 ? 0 : prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ kind: 'eq', line: a[x - 1] });
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) ops.push({ kind: 'add', line: b[y - 1] });
      else ops.push({ kind: 'del', line: a[x - 1] });
    }
    x = prevX;
    y = prevY;
  }
  return ops.reverse();
}

export interface DiffSummary {
  added: number;
  removed: number;
  /** changed lines with a little context, for the card in the chat */
  preview: DiffLine[];
}

/** Counts and a compact preview: changes with `context` lines around them, at most `limit` lines. */
export function summarizeDiff(before: string, after: string, context = 2, limit = 80): DiffSummary {
  const split = (t: string): string[] => (t === '' ? [] : t.replace(/\n$/, '').split('\n'));
  const ops = diffLines(split(before), split(after));
  let added = 0;
  let removed = 0;
  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((op, i) => {
    if (op.kind === 'eq') return;
    if (op.kind === 'add') added++;
    else removed++;
    for (let j = Math.max(0, i - context); j <= Math.min(ops.length - 1, i + context); j++) keep[j] = true;
  });
  const preview: DiffLine[] = [];
  let skipped = false;
  for (let i = 0; i < ops.length; i++) {
    if (!keep[i]) {
      skipped = true;
      continue;
    }
    if (skipped && preview.length > 0) preview.push({ kind: 'gap', text: '' });
    skipped = false;
    const op = ops[i];
    preview.push({ kind: op.kind === 'eq' ? 'ctx' : op.kind, text: op.line });
    if (preview.length >= limit) {
      preview.push({ kind: 'gap', text: 'more changes in the diff view' });
      break;
    }
  }
  return { added, removed, preview };
}
