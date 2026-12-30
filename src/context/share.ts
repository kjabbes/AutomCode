import { stat } from 'node:fs/promises';
import path from 'node:path';

// Folders that can be on a network share (ARCHITECTURE.md, section 14.3): VS Code blocks their server until the user
// allows it (ui/share.ts), and the server can be slow or out of reach.

/** The server of a network path: "nas" in \\nas\notes. */
export const serverOf = (p: string): string | undefined => /^[\\/]{2}(?:[?.][\\/]UNC[\\/])?([^\\/?.][^\\/]*)/i.exec(p)?.[1];

/** The Node.js in VS Code throws this for every file on a server that isn't allowed, without asking the server anything. */
export const isBlocked = (e: unknown): boolean => (e as NodeJS.ErrnoException | undefined)?.code === 'ERR_UNC_HOST_NOT_ALLOWED';

interface Read<T> {
  result: Promise<T>;
  since: number;
}

/** The reads that are still running. */
const running = new Map<string, Read<unknown>>();

/**
 * Starts a read, or joins the one with the same key that is still running. Each read holds one of the four threads that
 * Node.js has for files. With all four on a network share that couldn't be reached, no other file could be read for 31 s.
 */
export function readOnce<T>(key: string, read: () => Promise<T>): Read<T> {
  const before = running.get(key) as Read<T> | undefined;
  if (before) return before;
  const started = { result: read().finally(() => running.delete(key)), since: Date.now() };
  running.set(key, started);
  return started;
}

/** What a read brings, or `late` once it has taken `ms`. The read itself goes on. */
export async function within<T>({ result, since }: Read<T>, ms: number, late: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(late), Math.max(0, since + ms - Date.now()));
  });
  return Promise.race([result, limit]).finally(() => clearTimeout(timer));
}

/** The servers and drives that didn't answer the last time. */
const lost = new Set<string>();

/**
 * Why nothing can be read in a folder at the moment. Undefined when its server answers, also when the folder isn't
 * there. The first time, a server has three seconds to answer, because the connection has to be made. While it stays
 * out of reach, that is one second.
 */
export const outOfReach = (dir: string): Promise<State> => look(standsFor(dir, path.dirname(dir)), dir); // brains often lie next to each other

type State = 'blocked' | 'away' | undefined;

/** What answers for a place: its server or its drive. On macOS and Linux a share is a folder like any other, so there it is `folder`. */
function standsFor(place: string, folder: string): string {
  const { root } = path.parse(place);
  const server = serverOf(place) ?? (root === '/' ? undefined : root);
  return server?.toLowerCase() ?? folder;
}

async function look(server: string, dir: string): Promise<State> {
  const answer = readOnce(`look ${server}`, () =>
    stat(dir).then(
      () => undefined,
      (e: NodeJS.ErrnoException) => (isBlocked(e) ? 'blocked' : ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'EACCES'].includes(e.code ?? '') ? undefined : 'away'),
    ),
  );
  const state = await within(answer, lost.has(server) ? 1000 : 3000, 'away');
  if (state === 'away') lost.add(server);
  else lost.delete(server);
  return state;
}

/**
 * Those of these places that are out of reach. The checks of a command look at each place at once, and there that would stop
 * all extensions for half a minute. Two of them are asked at a time. After two that don't answer, the others count as out of
 * reach too: the command needs an OK by then, and each look holds a thread.
 */
export async function placesAway(places: readonly string[]): Promise<Set<string>> {
  const servers = [...Map.groupBy(places, (p) => standsFor(p, p))];
  const away = new Set<string>();
  let silent = 0;
  for (let i = 0; i < servers.length; i += 2) {
    const two = servers.slice(i, i + 2);
    const states = await Promise.all(two.map(([server, [dir]]) => (silent < 2 ? look(server, dir) : 'away')));
    for (const [j, [, there]] of two.entries()) {
      if (states[j] !== 'away') continue;
      silent++;
      for (const p of there) away.add(p);
    }
  }
  return away;
}
