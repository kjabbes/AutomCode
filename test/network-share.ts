import sync, { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { serverOf } from '../src/context/share';

// Network shares for the tests: a real one on this PC, and the block that only the Node.js in VS Code has.

/** A folder of this PC as a network path. Windows shares each drive with its administrators. */
export const asShare = (dir: string): string => dir.replace(/^([A-Za-z]):/, '\\\\localhost\\$1$$');

/** Why the tests with such a path are skipped, or false. */
export const NO_SHARE = process.platform === 'win32' && existsSync(asShare(tmpdir())) ? false : 'needs Windows and an administrator';

/** An error as Node.js has it for a file. */
export const failure = (code: string, message = code): Error => Object.assign(new Error(message), { code });

type Call = (path: unknown, ...rest: unknown[]) => Promise<unknown>;

/**
 * Puts something in front of all calls that read or write files, for this test: `check` gets the path, and what it
 * throws or waits for counts for the call.
 */
export function beforeFiles(t: TestContext, check: (path: string) => unknown): void {
  const mocks = (['stat', 'lstat', 'readFile', 'readdir', 'mkdir', 'writeFile'] as const).map((name) => {
    const real = fs[name] as Call;
    return t.mock.method(fs as unknown as Record<string, Call>, name, async (path: unknown, ...rest: unknown[]) => {
      await check(String(path));
      return real(path, ...rest);
    });
  });
  syncBuiltinESMExports();
  t.after(() => {
    for (const m of mocks) m.mock.restore();
    syncBuiltinESMExports();
  });
}

/** The paths that are looked at in this test while everything else has to wait. */
export function looksAtOnce(t: TestContext): string[] {
  const looks: string[] = [];
  const note = (on: object, name: string): void => {
    const real = (on as Record<string, (path: unknown, ...rest: unknown[]) => unknown>)[name];
    t.mock.method(on as Record<string, typeof real>, name, (path: unknown, ...rest: unknown[]) => (looks.push(String(path)), real(path, ...rest)));
  };
  for (const name of ['existsSync', 'lstatSync', 'statSync']) note(sync, name);
  note(sync.realpathSync, 'native');
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return looks;
}

/** The names of all files with this name, in small or capital letters, that are asked for in this test: on Linux, Index.md and index.md are two. */
export function spellings(t: TestContext, file: string): Set<string> {
  const names = new Set<string>();
  beforeFiles(t, (p) => {
    const name = path.basename(p);
    if (name.toLowerCase() === file) names.add(name);
  });
  return names;
}

/** Blocks network servers as VS Code does: every call with a path there fails until the server is in process.uncHostAllowlist. Returns that list. */
export function blockServers(t: TestContext): Set<string> {
  const allowed = new Set<string>();
  Object.defineProperty(process, 'uncHostAllowlist', { value: allowed, configurable: true });
  t.after(() => Reflect.deleteProperty(process, 'uncHostAllowlist'));
  beforeFiles(t, (path) => {
    const server = serverOf(path);
    if (server && !allowed.has(server.toLowerCase())) throw failure('ERR_UNC_HOST_NOT_ALLOWED', `UNC host '${server}' access is not allowed`);
  });
  return allowed;
}
