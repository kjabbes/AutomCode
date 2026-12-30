import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, utimes, writeFile, mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { CheckpointStore, pruneCheckpoints } from '../src/edits/checkpoints';
import { diffLines, summarizeDiff } from '../src/edits/diff';
import { applyEdits, type EditBlock, secretsAfter } from '../src/edits/matcher';
import { countLines, decodeText, encodeText, findMaskedLines, findPlaceholders } from '../src/edits/text';
import { MASK, maskSecrets } from '../src/secrets/filter';
import { takesNoTime } from './cpu';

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

test('a file that mixes line endings keeps them on every line that stays', () => {
  const dec = decodeText(Buffer.from('a\r\nb\nc\r\nd\ne\r\n'));
  assert.ok(dec.ok);
  assert.equal(dec.text, 'a\nb\nc\nd\ne\n');
  assert.equal(encodeText(dec.text, dec).toString(), 'a\r\nb\nc\r\nd\ne\r\n', 'nothing changed');
  // only the edited line and the new one take the file's usual ending
  assert.equal(encodeText('a\nb\nC\nnew\nd\ne\n', dec).toString(), 'a\r\nb\nC\r\nnew\r\nd\ne\r\n');
  assert.equal(encodeText('b\nd', dec).toString(), 'b\nd');
});

test('only UTF-8 files are edited', () => {
  const utf16 = decodeText(Buffer.from([0xff, 0xfe, 0x61, 0x00]));
  assert.equal(utf16.ok, false);
  const latin1 = decodeText(Buffer.from([0x63, 0x61, 0x66, 0xe9])); // "café" in Latin-1
  assert.equal(latin1.ok, false);
  // a U+FFFD in the file doesn't hide the byte that isn't UTF-8: writing it back would lose the é
  assert.equal(decodeText(Buffer.concat([Buffer.from('\uFFFD caf'), Buffer.from([0xe9])])).ok, false);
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

test('a masked value copied into new text is found; a line already in the file is not', () => {
  assert.deepEqual(findMaskedLines(`API_KEY=${MASK}\nDEBUG=true\n`, 'API_KEY=abcd1234efgh\nDEBUG=false\n'), [`API_KEY=${MASK}`]);
  // code about masking can hold the marker itself
  assert.deepEqual(findMaskedLines(`const MASK = '${MASK}';\nuse(MASK);\n`, `const MASK = '${MASK}';\n`), []);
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

test('a missing search text shows the closest region, without line numbers to copy into the next search', () => {
  const r = applyEdits(FILE, [{ search: 'function bye() {\n    return "Ciao";\n}', replace: 'x' }]);
  assert.equal(r.ok, false);
  const error = !r.ok ? r.error : '';
  assert.match(error, /wasn't found\.\nThe closest match is at lines 5-7\. Lines 3-8 as they are in the file:\n\}\n\nfunction bye\(\) \{\n {4}return "Bye";\n\}\n$/);
  assert.doesNotMatch(error, /\d\|/);
});

test('the closest region is masked, a private key body above it too, and masked lines are to be copied whole or left out', () => {
  const file = [
    '-----BEGIN PRIVATE KEY-----',
    'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC',
    'c2VjcmV0LWtleS1ib2R5LWxpbmUtMQ==',
    'c2VjcmV0LWtleS1ib2R5LWxpbmUtMg==',
    '-----END PRIVATE KEY-----',
    'DB_PASSWORD=hunter2-secret',
    'DB_PORT=5432',
    '',
  ].join('\n');
  const errorOf = (text: string): string => {
    // the port is wrong, so the search misses
    const r = applyEdits(text, [{ search: `DB_PASSWORD=${MASK}\nDB_PORT=5431`, replace: `DB_PASSWORD=${MASK}\nDB_PORT=5433` }]);
    assert.equal(r.ok, false);
    return !r.ok ? r.error : '';
  };
  // the region starts below the BEGIN line. The model saw the key in one line, and an edit takes it that way too
  const error = errorOf(file);
  assert.match(error, /closest match is at lines 6-7\. Lines 4-8 as they are in the file:\n«masked»\n-----END PRIVATE KEY-----\nDB_PASSWORD=«masked»\nDB_PORT=5432\n/);
  assert.match(error, /The lines that are only «masked» are a private key\. Take it into the search text in one line, as read_file shows it, or leave it out\.$/);
  for (const raw of ['hunter2', 'c2VjcmV0', 'MIIEvQ']) assert.doesNotMatch(error, new RegExp(raw), raw);
  assert.match(errorOf('A=1\nB=2\nDB_PASSWORD=hunter2-secret\nDB_PORT=5432\n'), /«masked» hides a secret value: take its line whole into the search text, or leave it out\.$/);
});

test('an edit can stand next to a secret: a line that the model copied with «masked» in it keeps its value', () => {
  const secret = "  password: 'hunter2-secret',  "; // the blanks at the end stay too
  const file = `const login = {\n  user: 'anna',\n${secret}\n};\n`;
  const added = applyEdits(file, [{ search: `  password: '${MASK}',\n};`, replace: `  password: '${MASK}',\n  port: 5432,\n};` }]);
  assert.equal(added.ok && added.text, `const login = {\n  user: 'anna',\n${secret}\n  port: 5432,\n};\n`);
  // it moves with the lines around it, as every line does
  const moved = applyEdits(file, [{ search: `user: 'anna',\npassword: '${MASK}',`, replace: `db: {\n  user: 'anna',\n  password: '${MASK}',\n},` }]);
  assert.equal(moved.ok && moved.text, `const login = {\n  db: {\n    user: 'anna',\n  ${secret}\n  },\n};\n`);
  // the name of this value stands on the line above, so only the whole file shows that it is one; and no line break ends the file
  const list = '- name: DB_PASSWORD\n  value: hunter2-secret';
  const next = applyEdits(list, [{ search: `  value: ${MASK}`, replace: `  value: ${MASK}\n- name: PORT\n  value: "5432"` }]);
  assert.equal(next.ok && next.text, `${list}\n- name: PORT\n  value: "5432"`);
});

test('a private key is one line for the model, and an edit can stand next to it, move it or take it out', () => {
  const key = '-----BEGIN PRIVATE KEY-----\n    MIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n    c2VjcmV0LWtleS1ib2R5LWxpbmUtMQ==\n    -----END PRIVATE KEY-----';
  const file = `tls:\n  key: |\n    ${key}\n  port: 443\n`;
  const seen = `-----BEGIN PRIVATE KEY-----${MASK}-----END PRIVATE KEY-----`;
  assert.ok(maskSecrets(file).text.includes(`    ${seen}\n`));
  const edit = (search: string, replace: string): string => {
    const r = applyEdits(file, [{ search, replace }]);
    return r.ok ? r.text : r.error;
  };
  assert.equal(edit(`    ${seen}\n  port: 443`, `    ${seen}\n  port: 8443`), file.replace('443', '8443'));
  assert.equal(edit(`  key: |\n    ${seen}\n`, '  keyFile: /run/key\n'), 'tls:\n  keyFile: /run/key\n  port: 443\n');
  // all of its rows get the new indentation
  assert.equal(edit(`  key: |\n    ${seen}`, `  files:\n    key: |\n      ${seen}`), `tls:\n  files:\n    key: |\n      ${key.replaceAll('\n    ', '\n      ')}\n  port: 443\n`);
  // the line number in an answer is the one of the file
  assert.match(edit('port: 80', ''), /^The search text wasn't found/);
});

test('an edit can take a masked line out or put another in its place, but it cannot change the line around the value', () => {
  const file = 'db:\n  password: hunter2-secret\n  port: 5432\nmail:\n  password: other-secret-1\n  port: 25\n';
  const errorOf = (search: string, replace: string): string => {
    const r = applyEdits(file, [{ search, replace }]);
    assert.equal(r.ok, false, replace);
    return r.ok ? '' : r.error;
  };
  const edit = (search: string, replace: string): string => {
    const r = applyEdits(file, [{ search, replace }]);
    return r.ok ? r.text : r.error;
  };
  const line = `password: ${MASK}`;
  assert.equal(edit(`  ${line}\n  port: 5432`, '  port: 5432'), file.replace('  password: hunter2-secret\n', ''));
  assert.equal(edit(`  ${line}\n  port: 5432`, '  password: ${DB_PASSWORD}\n  port: 5432'), file.replace('hunter2-secret', () => '${DB_PASSWORD}'));
  // the model doesn't know the value, so it can't write it into a line of another kind
  assert.match(errorOf(`  ${line}\n  port: 5432`, `  dbPassword: ${MASK}\n  port: 5432`), /^The new text has the line "password: «masked»" in another way, .*leave it out and it goes out of the file\. To change another part of it, search only for that part\.$/);
  // which of the two values belongs to which line isn't known any more
  assert.match(errorOf(`  ${line}\n  port: 5432\nmail:\n  ${line}`, `  ${line}\n  port: 5433\nmail:\n  ${line}`), /^The search text has the line "password: «masked»" twice, /);
  // a second copy is a new line: it keeps the mark, and applyChange refuses it
  const twice = applyEdits(file, [{ search: `  ${line}\n  port: 25`, replace: `  ${line}\n  port: 25\nftp:\n  ${line}` }]);
  assert.equal(twice.ok && twice.text, `${file}ftp:\n  ${line}\n`);
});

test('next to a masked line, a line that the model copied stays as it is in the file, and one with other blanks changes', () => {
  // the file is masked without its codes for colours, so the model doesn't know that there are some
  const file = '\x1b[1mTitle\x1b[0m\n\x1b[36mpassword\x1b[0m=hunter2-secret\na:  1\nb:  2\n';
  const r = applyEdits(file, [{ search: `Title\npassword=${MASK}\na:  1\nb:  2`, replace: `Title\npassword=${MASK}\na: 1\nb:  2` }]);
  assert.equal(r.ok && r.text, file.replace('a:  1', 'a: 1'));
});

test('an edit after which the model could read a masked value is noticed', () => {
  const after = (before: string, ...edits: EditBlock[]): { shown: boolean; gone: number } => {
    const r = applyEdits(before, edits);
    assert.ok(r.ok, r.ok ? '' : r.error);
    return secretsAfter(before, r.text, edits);
  };
  const code = "const ADMIN_PASSWORD = 'pizza4ever!2026';\nconst PORT = 80;\n";
  // only the words in front of the value change
  assert.deepEqual(after(code, { search: 'const ADMIN_PASSWORD =', replace: 'const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD; //' }), { shown: true, gone: 1 });
  assert.equal(after(code, { search: 'ADMIN_PASSWORD', replace: 'ADMIN' }).shown, true);
  assert.deepEqual(after(code, { search: 'ADMIN_PASSWORD', replace: 'STAFF_PASSWORD' }), { shown: false, gone: 0 });
  assert.deepEqual(after(code, { search: `const ADMIN_PASSWORD = '${MASK}';`, replace: 'const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;' }), { shown: false, gone: 1 });
  // the name on the line above, the title of a table, the first line of a key, and one of two values in a line
  assert.equal(after('- name: DB_PASSWORD\n  value: hunter2-secret\n', { search: '- name: DB_PASSWORD', replace: '- name: DB' }).shown, true);
  assert.equal(after('name,password\nNAS,hunter2-secret\nPC,hunter3-secret\n', { search: 'name,password', replace: 'name,note' }).shown, true);
  assert.equal(after('-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\n', { search: '-----BEGIN PRIVATE KEY-----\n', replace: '' }, { search: '-----END PRIVATE KEY-----', replace: '' }).shown, true);
  assert.equal(after('{"password": "hunter2-a", "token": "hunter2-b"}\n', { search: '"token"', replace: '"t"' }).shown, true);
  // a value with blanks is masked to its end only as long as its line begins with the name
  const phrase = 'PASSPHRASE=correct horse battery staple\n';
  assert.deepEqual(after(phrase, { search: 'PASSPHRASE=', replace: 'export FOO=1 PASSPHRASE=' }), { shown: true, gone: 0 });
  assert.equal(after(phrase, { search: 'PASSPHRASE=', replace: 'export PASSPHRASE=' }).shown, false);
  assert.equal(after(phrase.repeat(2).replace('PASS', 'FTP_PASS'), { search: 'FTP_PASSPHRASE=', replace: 'x; PASSPHRASE=' }).shown, true, 'the other one stays masked');
  assert.equal(after('db:\n  password: correct horse battery staple\n', { search: '  password:', replace: '  url: x?password=' }).shown, false, 'all of it is masked there');
  assert.equal(after(`${phrase}x; ${phrase}port: 80\n`, { search: 'port: 80', replace: 'port: 81' }).shown, false, 'it could be read before');
  assert.equal(after("DOOR_PASSWORD = 'xY7k'\n", { search: 'DOOR_PASSWORD', replace: 'DOOR' }).shown, true, 'a short one too');
  // both edits together show nothing, and the model knows what it writes itself or could read before
  assert.equal(after('- name: DB_PASSWORD\n  value: hunter2-secret\n', { search: '- name: DB_PASSWORD\n', replace: '' }, { search: `  value: hunter2-secret\n`, replace: '' }).shown, false);
  assert.equal(after('password: admin\nuser: ann\n', { search: 'user: ann', replace: 'user: admin' }).shown, false);
  assert.equal(after('password: admin\nuser: admin\n', { search: 'user:', replace: 'login:' }).shown, false);
  assert.deepEqual(after('a: 1\n', { search: 'a: 1', replace: 'a: 2' }), { shown: false, gone: 0 });
  // without edits, the model wrote all of the text itself
  assert.deepEqual(secretsAfter('password: admin\n', 'user: admin\n'), { shown: false, gone: 1 });
  // the file is masked without its codes for colours
  assert.equal(after('\x1b[36mpassword\x1b[0m=hunter2-secret\n', { search: 'password', replace: 'note' }).shown, true);
});

test('a line of the file that really says «masked» can be changed like any other', () => {
  const r = applyEdits(`const a = 1;\n    const MARK = '${MASK}';\n`, [{ search: `const a = 1;\nconst MARK = '${MASK}';`, replace: "const a = 1;\nconst MARK = '***';" }]);
  assert.equal(r.ok && r.text, "const a = 1;\nconst MARK = '***';\n");
});

test('a miss can leave the closest region out, for a file that may hold secrets', () => {
  const file = 'DB_HOST=db.internal\nDEBUG=false\n';
  const edits = [{ search: 'DB_HOST=db.internal\nDEBUG=true', replace: 'DEBUG=false' }];
  const shown = applyEdits(file, edits);
  assert.match(!shown.ok ? shown.error : '', /closest match is at lines 1-2/);
  const r = applyEdits(file, edits, false);
  assert.equal(!r.ok && r.error, "The search text wasn't found.");
});

test('an edit that changes nothing does not say whether its text is in the file: that would answer a guess at a masked value', () => {
  const file = 'user: ann\npassword: hunter2-secret\n';
  for (const guess of ['password: h', 'password: x']) assert.deepEqual(applyEdits(file, [{ search: guess, replace: guess }]), { ok: true, text: file });
  // beside a real change, it is no reason to refuse the call
  const both = applyEdits(file, [{ search: 'port: 80', replace: 'port: 80' }, { search: 'ann', replace: 'bob' }]);
  assert.equal(both.ok && both.text, file.replace('ann', 'bob'));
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
  assert.equal(await store.changedSince([c1]), false);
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
  assert.equal(await store.changedSince([c3]), false, 'the file is still absent');
  await store.restore(c3);
  assert.deepEqual(await readFile(deleted), Buffer.from([0, 1, 2, 255]));
});

test('changedSince notices later edits, and ids cannot point elsewhere', async () => {
  const dir = await temp();
  const store = new CheckpointStore(dir);
  const file = path.join(dir, 'a.txt');
  const id = await store.save(file, Buffer.from('1'), Buffer.from('2'));
  await writeFile(file, '3');
  assert.equal(await store.changedSince([id]), true);
  await assert.rejects(store.restore('../../evil'), /Invalid checkpoint id/);
  await assert.rejects(store.changedSince([id, '../../evil']), /Invalid checkpoint id/);
});

test('of several steps on a file, changedSince sees what came between them and after them', async () => {
  const dir = await temp();
  const store = new CheckpointStore(dir);
  const file = path.join(dir, 'a.txt');
  const step = (before: string | undefined, after: string | undefined): Promise<string> => store.save(file, before === undefined ? undefined : Buffer.from(before), after === undefined ? undefined : Buffer.from(after));
  // created, changed, deleted, created again, emptied and filled: each step begins where the one before it ended
  const chain = [await step(undefined, '1'), await step('1', '2'), await step('2', undefined), await step(undefined, ''), await step('', '3')];
  await writeFile(file, '3');
  assert.equal(await store.changedSince(chain), false);
  assert.equal(await store.changedSince(chain.slice(2)), false);
  assert.equal(await store.changedSince(chain.slice(0, 2)), true, 'the later steps changed it');
  const between = [await step('1', '2'), await step('2 and more', '3')];
  assert.equal(await store.changedSince(between), true, 'someone else changed it between the two');
  await writeFile(file, '3 and more');
  assert.equal(await store.changedSince(chain), true);
});

test('pruning keeps the 20 newest sessions, and of them nothing older than a given time', async () => {
  const dir = await temp();
  const now = Date.now() / 1000;
  for (let i = 0; i < 23; i++) {
    const s = path.join(dir, 'checkpoints', `s${i}`);
    await mkdir(s, { recursive: true });
    const age = i === 0 ? 30 * 24 * 3600 : i * 60; // s0 is a month old
    await utimes(s, now - age, now - age);
  }
  const left = (): Promise<string[]> => readdir(path.join(dir, 'checkpoints'));
  await pruneCheckpoints(dir, Date.now() - 14 * 24 * 3600 * 1000);
  const kept = await left();
  assert.equal(kept.length, 20);
  assert.equal(kept.includes('s0'), false);
  assert.equal(kept.includes('s21') || kept.includes('s22'), false, 'the oldest beyond 20 go');
  await pruneCheckpoints(dir, Date.now() - 3.5 * 60_000);
  assert.deepEqual((await left()).sort(), ['s1', 's2', 's3']);
});

test('an edit that misses in a long file is answered at once', async () => {
  const file = Array.from({ length: 20_000 }, (_, i) => `    const value${i} = compute(${i}, 'abc', { deep: true });`).join('\n');
  const search = Array.from({ length: 200 }, (_, i) => `const other${i} = compute(${i}, 'abc');`).join('\n');
  // the editor waits for it
  await takesNoTime(() => assert.equal(applyEdits(file, [{ search, replace: 'x' }]).ok, false));
});
