/**
 * What a drag-and-drop may add to the focus, and the files that the page hands over. No VS Code dependency, so the
 * tests can drive it.
 *
 * Two ways into the focus, with different trust:
 * - the Focus view gets its data from VS Code itself, like "Add to Chat": any file or folder on this computer
 * - the chat webview posts what it read from the drop; it is checked here again, and only what lies in a
 *   workspace folder is pinned, so a message that doesn't come from a real drop can't widen the focus
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { types } from 'node:util';
import { pictureOf } from '../context/attached';
import { Focus, IS_WINDOWS, pathProblem } from '../context/paths';
import type { Picture } from '../providers/types';
import { type DroppedItems, MAX_DROPPED } from '../shared/dropData';
import { MAX_FILE_BYTES } from '../shared/protocol';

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

const bytesOf = (v: unknown): Buffer | undefined => (types.isUint8Array(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : types.isAnyArrayBuffer(v) ? Buffer.from(v) : undefined);

/** The files of the webview's `attach` message, checked. What is too large comes without its data. */
export function asFiles(files: unknown): { name: string; size: number; data?: Buffer }[] {
  if (!Array.isArray(files)) return [];
  return files.slice(0, MAX_DROPPED).flatMap((f: unknown) => {
    const { name, size, data } = (f ?? {}) as Record<string, unknown>;
    if (typeof name !== 'string') return [];
    const bytes = bytesOf(data);
    return [{ name, size: bytes?.length ?? (typeof size === 'number' ? size : 0), data: bytes && bytes.length <= MAX_FILE_BYTES ? bytes : undefined }];
  });
}

/** The picture in the webview's `converted` message, checked. */
export function asPicture(picture: unknown): Picture | undefined {
  const { mime, data, width, height } = (picture ?? {}) as Record<string, unknown>;
  const bytes = bytesOf(data);
  const isSide = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
  return bytes?.length && (mime === 'image/png' || mime === 'image/jpeg') && isSide(width) && isSide(height) ? pictureOf(mime, bytes, width, height) : undefined;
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
