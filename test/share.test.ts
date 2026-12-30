import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outOfReach, placesAway, readOnce, serverOf, within } from '../src/context/share';
import { asShare, beforeFiles, blockServers, failure, NO_SHARE } from './network-share';

// Folders on a network share: what VS Code blocks, and servers that don't answer. Each test has servers of its own,
// because the module remembers who didn't answer.

/** Lets everything run that waits for nothing but promises. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('the server of a network path is its first part, and other paths have none', () => {
  const paths = { nas: ['\\\\nas\\notes', '//nas/notes/a.md', '\\\\nas', '\\\\?\\UNC\\nas\\notes'], 'nas.local': ['\\\\nas.local\\notes'], '192.168.1.5': ['\\\\192.168.1.5\\notes'] };
  for (const [server, all] of Object.entries(paths)) for (const p of all) assert.equal(serverOf(p), server, p);
  for (const p of ['C:\\notes', '\\\\?\\C:\\notes', '\\\\.\\pipe\\notes', '\\notes', '/notes', 'notes', '~', '']) assert.equal(serverOf(p), undefined, p);
});

test('a folder that is blocked or out of reach says so, and one that is only missing does not', async (t) => {
  const codes: Record<string, string> = { gone: 'ENOENT', file: 'ENOTDIR', long: 'ENAMETOOLONG', closed: 'EACCES', off: 'UNKNOWN', host: 'EHOSTUNREACH', login: 'EPERM', blocked: 'ERR_UNC_HOST_NOT_ALLOWED' };
  beforeFiles(t, (p) => {
    const code = codes[serverOf(p) ?? ''];
    if (code) throw failure(code);
  });
  const states = Object.fromEntries(await Promise.all(Object.keys(codes).map(async (server) => [server, await outOfReach(`\\\\${server}\\notes`)])));
  assert.deepEqual(states, { gone: undefined, file: undefined, long: undefined, closed: undefined, off: 'away', host: 'away', login: 'away', blocked: 'blocked' });
  assert.equal(await outOfReach(process.cwd()), undefined);
});

test('a share that is allowed is as good as a local folder', { skip: NO_SHARE }, async (t) => {
  const dir = asShare(process.cwd());
  const allowed = blockServers(t);
  assert.equal(await outOfReach(dir), 'blocked');
  allowed.add('localhost');
  assert.equal(await outOfReach(dir), undefined);
});

test("a server that doesn't answer gets three seconds the first time and one after that, and one look at a time", async (t) => {
  let looks = 0;
  let back = false;
  /** ends the look that is running, as Windows does after half a minute */
  let end = (): Promise<void> => settle();
  beforeFiles(t, (p) => {
    if (serverOf(p)?.toLowerCase() !== 'silent') return undefined;
    looks++;
    if (back) throw failure('ENOENT');
    return new Promise((_, reject) => (end = () => (reject(failure('UNKNOWN')), settle())));
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  /** How long somebody waits for an answer, in ms, and what it is. */
  const wait = async (dir: string): Promise<[number, string | undefined]> => {
    let answer: { state: string | undefined } | undefined;
    void outOfReach(dir).then((state) => (answer = { state }));
    for (let ms = 0; ; ms += 100) {
      await settle();
      t.mock.timers.tick(0);
      await settle();
      if (answer) return [ms, answer.state];
      t.mock.timers.tick(100);
    }
  };
  assert.deepEqual(await wait('\\\\silent\\notes'), [3000, 'away']);
  // the look goes on in the background, so nobody waits for it again, whatever folder on this server it is about
  assert.deepEqual([await wait('\\\\silent\\notes'), await wait('\\\\SILENT\\other'), looks], [[0, 'away'], [0, 'away'], 1]);
  await end();
  assert.deepEqual([await wait('\\\\silent\\notes'), looks], [[1000, 'away'], 2]);
  await end();
  // once it is back, the next message knows that, and it gets its three seconds again
  back = true;
  assert.deepEqual(await wait('\\\\silent\\notes'), [0, undefined]);
  back = false;
  assert.deepEqual(await wait('\\\\silent\\other'), [3000, 'away']);
  await end();
});

test('on macOS and Linux, a share that is off takes the folders next to it along, but none on this computer', { timeout: 10_000 }, async (t) => {
  const looks: string[] = [];
  beforeFiles(t, (p) => (p.startsWith('/Volumes/off/') ? (looks.push(p), new Promise(() => undefined)) : undefined));
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const [homelab, garden, work] = ['/Volumes/off/homelab', '/Users/me/garden', '/Volumes/off/work'].map(outOfReach);
  assert.equal(await garden, undefined);
  t.mock.timers.tick(3000);
  assert.deepEqual([await homelab, await work, looks], ['away', 'away', ['/Volumes/off/homelab']]);
});

test('each place of a command stands for its server, its drive or itself, and one that is off does not hide behind its neighbour', async (t) => {
  const looks: string[] = [];
  beforeFiles(t, (p) => {
    looks.push(p);
    if (/^(?:\/Volumes\/nas2|\\\\nas2|Q:)/i.test(p)) throw failure('EHOSTUNREACH');
    if (serverOf(p)) throw failure('ENOENT');
  });
  for (const places of [['/Volumes/data', '/Volumes/nas2'], ['/Volumes/nas2/a', '/Volumes/data/a', '/Volumes/nas2/b']]) {
    assert.deepEqual([...(await placesAway(places))], places.filter((p) => p.includes('nas2')), places.join(' '));
    assert.deepEqual(looks.splice(0), places);
  }
  if (process.platform !== 'win32') return;
  assert.deepEqual([...(await placesAway(['C:\\a', 'Q:\\a', 'q:\\b', 'C:\\b', '\\\\nas1\\a', '\\\\NAS2\\a', '\\\\nas2\\b']))], ['Q:\\a', 'q:\\b', '\\\\NAS2\\a', '\\\\nas2\\b']);
  assert.deepEqual(looks, ['C:\\a', 'Q:\\a', '\\\\nas1\\a', '\\\\NAS2\\a']);
});

test('of many servers that do not answer, a command asks two', { timeout: 10_000 }, async (t) => {
  const looks: string[] = [];
  beforeFiles(t, (p) => {
    looks.push(p);
    if (p.includes('dead')) return new Promise(() => undefined);
    if (serverOf(p)) throw failure('ENOENT');
    return undefined;
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const dead = [1, 2, 3, 4, 5].map((n) => `\\\\dead${n}\\notes`);
  const all = placesAway([process.cwd(), '\\\\well\\notes', ...dead]);
  for (let i = 0; i < 20; i++) await settle();
  t.mock.timers.tick(3000);
  assert.deepEqual([[...(await all)], looks], [dead, [process.cwd(), '\\\\well\\notes', ...dead.slice(0, 2)]]);
});

test('a read is joined while it runs, also by somebody who waits less, and starts anew after that', async () => {
  let reads = 0;
  let done = (_: string): void => undefined;
  const read = () => readOnce('a folder', () => (reads++, new Promise<string>((resolve) => (done = resolve))));
  const all = [read().result, within(read(), 60_000, 'late'), within(read(), 0, 'late')];
  assert.equal(await all[2], 'late');
  done('the files');
  assert.deepEqual([await Promise.all(all), reads], [['the files', 'the files', 'late'], 1]);
  // one that has had its second already isn't waited for any longer: the other wait begins at the same time and ends later
  const hanging = { result: new Promise<string>(() => undefined), since: Date.now() - 1000 };
  assert.equal(await Promise.race([within(hanging, 1000, 'late'), new Promise((resolve) => setTimeout(resolve, 500, 'waited'))]), 'late');
  const again = read();
  done('new files');
  assert.deepEqual([await again.result, reads], ['new files', 2]);
});
