import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, utimes, writeFile, mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { CheckpointStore, pruneCheckpoints } from '../src/edits/checkpoints';
import { diffLines, summarizeDiff } from '../src/edits/diff';
import { applyEdits } from '../src/edits/matcher';
import { countLines, decodeText, encodeText, findPlaceholders } from '../src/edits/text';

const temps: string[] = [];
after(async () => {
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});
async function temp(): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), 'automcode-edits-'));
  temps.push(d);
  return d;
}

// ---------- text ----------

test('line endings and the BOM survive a decode/encode round trip', () => {
  const crlf = Buffer.from('\uFEFFa\r\nb\r\n', 'utf8');
  const dec = decodeText(crlf);
  assert.ok(dec.ok);
  assert.deepEqual([dec.text, dec.eol, dec.bom], ['a\nb\n', '\r\n', true]);
  assert.deepEqual(encodeText(`${dec.text}c\n`, dec), Buffer.from('\uFEFFa\r\nb\r\nc\r\n', 'utf8'));
  const lf = decodeText(Buffer.from('a\nb\n'));
  assert.ok(lf.ok);
  assert.equal(lf.eol, '\n');
});

test('only UTF-8 files are edited', () => {
  const utf16 = decodeText(Buffer.from([0xff, 0xfe, 0x61, 0x00]));
  assert.equal(utf16.ok, false);
  const latin1 = decodeText(Buffer.from([0x63, 0x61, 0x66, 0xe9])); // "café" in Latin-1
  assert.equal(latin1.ok, false);
  assert.equal(decodeText(Buffer.from('caf\u00e9 \uFFFD', 'utf8')).ok, true, 'a real U+FFFD is fine');
});

test('countLines counts a missing final newline as a line', () => {
  assert.deepEqual(['', 'a', 'a\n', 'a\nb', 'a\nb\n'].map(countLines), [0, 1, 1, 2, 2]);
});

test('new placeholder lines are found; ones already in the file are not', () => {
  const next = ['function a() {', '  // ... rest of the function unchanged', '}', '# ... existing code ...', 'const x = 1; // (unchanged)'].join('\n');
  assert.deepEqual(findPlaceholders(next, ''), ['// ... rest of the function unchanged', '# ... existing code ...', 'const x = 1; // (unchanged)']);
  assert.deepEqual(findPlaceholders('// ...\nreal();', '// ...\n'), [], 'an existing "// ..." line is fine');
  assert.deepEqual(findPlaceholders('const rest = items.slice(1); // the rest', ''), []);
});

// ---------- matcher ----------

const FILE = ['function greet(name) {', '    return `Hello, ${name}`;', '}', '', 'function bye() {', '    return "Bye";', '}', ''].join('\n');

test('an exact search text is replaced once', () => {
  const r = applyEdits(FILE, [{ search: 'return "Bye";', replace: 'return "Goodbye";' }]);
  assert.ok(r.ok);
  assert.match(r.text, /return "Goodbye";/);
});

test('indentation differences still match, and the replacement is re-indented', () => {
  const r = applyEdits(FILE, [{ search: 'function bye() {\n  return "Bye";\n}', replace: 'function bye() {\n  return "See you";\n}' }]);
  assert.ok(r.ok);
  assert.match(r.text, /^ {4}return "See you";$/m);
});

test('a search text without the common indent keeps the file indent, also for new lines', () => {
  const file = 'class A {\n    run() {\n        go();\n    }\n}\n';
  const r = applyEdits(file, [{ search: 'run() {\n    go();\n}', replace: 'run() {\n    go();\n    if (ok) {\n        stop();\n    }\n}' }]);
  assert.ok(r.ok);
  assert.equal(r.text, 'class A {\n    run() {\n        go();\n        if (ok) {\n            stop();\n        }\n    }\n}\n');
});

test('tab-indented files stay tab-indented', () => {
  const file = 'function a() {\n\tif (x) {\n\t\ty();\n\t}\n}\n';
  const r = applyEdits(file, [{ search: '    if (x) {\n        y();\n    }', replace: '    if (x) {\n        y();\n        z();\n    }' }]);
  assert.ok(r.ok);
  assert.equal(r.text, 'function a() {\n\tif (x) {\n\t\ty();\n\t\tz();\n\t}\n}\n');
});

test('an ambiguous search text is refused with the line numbers', () => {
  const r = applyEdits(FILE, [{ search: '}', replace: '};' }]);
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : '', /appears 3 times \(lines 2, 3, 7\)/, 'the ${name} on line 2 counts too');
});

test('a missing search text shows the closest region', () => {
  const r = applyEdits(FILE, [{ search: 'function bye() {\n    return "Ciao";\n}', replace: 'x' }]);
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : '', /wasn't found[\s\S]*closest match is at lines 5-7[\s\S]*6\|     return "Bye";/);
});

test('several edits apply all or none', () => {
  const ok = applyEdits(FILE, [
    { search: 'Hello', replace: 'Hi' },
    { search: '"Bye"', replace: '"Later"' },
  ]);
  assert.ok(ok.ok);
  const bad = applyEdits(FILE, [
    { search: 'Hello', replace: 'Hi' },
    { search: 'not there', replace: '' },
  ]);
  assert.equal(bad.ok, false);
  assert.equal(!bad.ok && bad.index, 1);
});

test('an empty search text is refused', () => {
  const r = applyEdits(FILE, [{ search: '  \n', replace: 'x' }]);
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : '', /search text is empty/);
});

// ---------- diff ----------

test('the line diff finds the smallest change', () => {
  const ops = diffLines(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e']);
  assert.deepEqual(
    ops.map((o) => `${o.kind}:${o.line}`),
    ['eq:a', 'del:b', 'add:x', 'eq:c', 'eq:d', 'add:e'],
  );
});

test('the summary counts lines and keeps two lines of context with gaps', () => {
  const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
  const after = before.replace('line 3', 'line three').replace('line 18', 'line eighteen');
  const s = summarizeDiff(before, after);
  assert.deepEqual([s.added, s.removed], [2, 2]);
  assert.deepEqual(
    s.preview.map((l) => l.kind),
    ['ctx', 'ctx', 'del', 'add', 'ctx', 'ctx', 'gap', 'ctx', 'ctx', 'del', 'add', 'ctx', 'ctx'],
  );
  const created = summarizeDiff('', 'a\nb\n');
  assert.deepEqual([created.added, created.removed], [2, 0]);
});

test('a huge diff preview is capped', () => {
  const after = Array.from({ length: 500 }, (_, i) => `l${i}`).join('\n');
  const s = summarizeDiff('', after);
  assert.equal(s.added, 500);
  assert.equal(s.preview.length, 81);
  assert.deepEqual(s.preview.at(-1), { kind: 'gap', text: 'more changes in the diff view' });
});

// ---------- checkpoints ----------

test('a checkpoint restores a changed, a created and a deleted file', async () => {
  const dir = await temp();
  const store = new CheckpointStore(path.join(dir, 'storage'), 'session-1');
  const changed = path.join(dir, 'a.txt');
  await writeFile(changed, 'before');
  const c1 = await store.save(changed, Buffer.from('before'), Buffer.from('after'));
  await writeFile(changed, 'after');
  assert.equal(await store.changedSince(c1), false);
  await store.restore(c1);
  assert.equal(await readFile(changed, 'utf8'), 'before');

  const created = path.join(dir, 'new', 'b.txt');
  const c2 = await store.save(created, undefined, Buffer.from('new'));
  await mkdir(path.dirname(created), { recursive: true });
  await writeFile(created, 'new');
  await store.restore(c2);
  await assert.rejects(readFile(created), { code: 'ENOENT' });

  const deleted = path.join(dir, 'c.txt');
  const c3 = await store.save(deleted, Buffer.from([0, 1, 2, 255]), undefined);
  assert.equal(await store.changedSince(c3), false, 'the file is still absent');
  await store.restore(c3);
  assert.deepEqual(await readFile(deleted), Buffer.from([0, 1, 2, 255]));
});

test('changedSince notices later edits, and ids cannot point elsewhere', async () => {
  const dir = await temp();
  const store = new CheckpointStore(dir);
  const file = path.join(dir, 'a.txt');
  const id = await store.save(file, Buffer.from('1'), Buffer.from('2'));
  await writeFile(file, '3');
  assert.equal(await store.changedSince(id), true);
  await assert.rejects(store.restore('../../evil'), /Invalid checkpoint id/);
});

test('pruning keeps the 20 newest sessions and nothing older than 14 days', async () => {
  const dir = await temp();
  const now = Date.now() / 1000;
  for (let i = 0; i < 23; i++) {
    const s = path.join(dir, 'checkpoints', `s${i}`);
    await mkdir(s, { recursive: true });
    const age = i === 0 ? 30 * 24 * 3600 : i * 60; // s0 is a month old
    await utimes(s, now - age, now - age);
  }
  await pruneCheckpoints(dir);
  const left = await readdir(path.join(dir, 'checkpoints'));
  assert.equal(left.length, 20);
  assert.equal(left.includes('s0'), false);
  assert.equal(left.includes('s21') || left.includes('s22'), false, 'the oldest beyond 20 go');
});
