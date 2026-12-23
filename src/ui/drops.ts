/**
 * What a drag-and-drop may add to the focus. No VS Code dependency, so the tests can drive it.
 *
 * Two ways in, with different trust:
 * - the Focus view gets its data from VS Code itself, like "Add to Chat": any file or folder on this computer
 * - the chat webview posts what it read from the drop; it is checked here again, and only what lies in a
 *   workspace folder is pinned, so a message that doesn't come from a real drop can't widen the focus
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Focus, IS_WINDOWS, pathProblem } from '../context/paths';
import { type DroppedItems, MAX_DROPPED } from '../shared/dropData';

export interface LocalPaths {
  /** absolute paths of files and folders on this computer, without duplicates */
  paths: string[];
  /** entries that aren't local files: other URI schemes, network or device paths */
  refused: number;
}

/** The local paths in a drop. `windows` is for the tests; it defaults to this computer's rules. */
export function localPaths(items: DroppedItems, opts: { windows?: boolean } = {}): LocalPaths {
  const windows = opts.windows ?? IS_WINDOWS;
  const p = windows ? path.win32 : path.posix;
  const key = (s: string): string => (windows ? s.toLowerCase() : s);
  const toPath = (raw: string, isUri: boolean): string | undefined => {
    try {
      // fileURLToPath throws for other schemes (untitled:, git:, vscode-remote:) and broken URIs
      const local = isUri ? fileURLToPath(new URL(raw), { windows }) : raw;
      if (!p.isAbsolute(local) || pathProblem(local, { windows })) return undefined;
      return p.normalize(local);
    } catch {
      return undefined;
    }
  };

  const seen = new Set<string>();
  const paths: string[] = [];
  let refused = 0;
  const entries = [...items.uris.map((raw) => ({ raw, isUri: true })), ...items.paths.map((raw) => ({ raw, isUri: false }))];
  for (const { raw, isUri } of entries.slice(0, MAX_DROPPED)) {
    const local = typeof raw === 'string' ? toPath(raw, isUri) : undefined;
    if (!local) refused++;
    else if (!seen.has(key(local))) {
      seen.add(key(local));
      paths.push(local);
    }
  }
  return { paths, refused };
}

/** Splits paths into those inside a workspace folder (junctions and links resolved) and the rest. */
export async function byWorkspace(paths: readonly string[], roots: readonly string[]): Promise<{ inside: string[]; outside: string[] }> {
  const focus = await Focus.create(roots);
  const inside: string[] = [];
  const outside: string[] = [];
  for (const p of paths) ((await focus.contains(p)) ? inside : outside).push(p);
  return { inside, outside };
}

/** The webview's `drop` message, checked: arrays of strings, at most MAX_DROPPED entries in all. */
export function asDroppedItems(uris: unknown, paths: unknown): DroppedItems | undefined {
  const strings = (v: unknown): string[] | undefined => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : undefined);
  const u = strings(uris);
  const p = strings(paths ?? []);
  if (!u || !p) return undefined;
  const firstUris = u.slice(0, MAX_DROPPED);
  return { uris: firstUris, paths: p.slice(0, MAX_DROPPED - firstUris.length) };
}
