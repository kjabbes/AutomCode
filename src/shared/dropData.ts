/**
 * Reading files and folders out of a drag-and-drop, for the webview and the Focus view. No DOM and
 * no VS Code dependency, so both sides and the tests can use it.
 *
 * A drag from VS Code's Explorer or an editor tab carries (VS Code 1.151):
 * - `application/vnd.code.uri-list`: every dragged file and folder, one URI per line
 * - `text/uri-list`: only the first of them
 * - `resourceurls`: a JSON array of URIs, files only
 * - `codefiles`: a JSON array of file system paths (set by the Explorer and by tree views)
 * - `text/plain`: the paths as text, which is also what a text drag carries, so it is never used
 */

/** The data types that mark a drag of files or folders from inside VS Code. */
export const RESOURCE_TYPES = ['application/vnd.code.uri-list', 'text/uri-list', 'resourceurls', 'codefiles'] as const;

/** More than anyone drags on purpose; the rest is ignored. */
export const MAX_DROPPED = 200;

/** True when a drag holds files or folders from VS Code, as opposed to text or files from the operating system. */
export function isResourceDrag(types: Iterable<string>): boolean {
  const have = new Set(Array.from(types, (t) => t.toLowerCase()));
  return RESOURCE_TYPES.some((t) => have.has(t));
}

/** The URIs in a `text/uri-list` value: one per line, `#` lines are comments. */
export function parseUriList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

function jsonStrings(text: string): string[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '') : [];
  } catch {
    return [];
  }
}

export interface DroppedItems {
  /** URIs such as file:///c%3A/work/src */
  uris: string[];
  /** absolute paths, where the drag carried paths instead of URIs */
  paths: string[];
}

/**
 * The dragged files and folders. `get` must read the drop's data synchronously: a browser lets a
 * drop event's data be read only while the event is being handled.
 */
export function readDrop(types: Iterable<string>, get: (type: string) => string): DroppedItems {
  const have = new Set(Array.from(types, (t) => t.toLowerCase()));
  const read = (type: string): string => (have.has(type) ? get(type) || '' : '');
  // the most complete source first: VS Code's own list has folders too
  let uris = parseUriList(read('application/vnd.code.uri-list'));
  if (uris.length === 0) uris = jsonStrings(read('resourceurls'));
  if (uris.length === 0) uris = parseUriList(read('text/uri-list'));
  const paths = uris.length === 0 ? jsonStrings(read('codefiles')) : [];
  return { uris: [...new Set(uris)].slice(0, MAX_DROPPED), paths: [...new Set(paths)].slice(0, MAX_DROPPED) };
}
