import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { ValidCall } from '../src/agent/validate';
import { BrainReader } from '../src/brains/brain';
import { BrainGate, heldLine } from '../src/brains/gate';
import { Focus } from '../src/context/paths';
import { Place } from '../src/context/place';
import { unreadNote, withPages } from '../src/context/scans';
import { ChatFolder } from '../src/diag/folder';
import { readDocument } from '../src/documents/read';
import { inBareRepository, namelessContent, onlyReading, workingTrees } from '../src/exec/git';
import { DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS } from '../src/exec/policy';
import { MASK } from '../src/secrets/filter';
import type { Approval } from '../src/shared/protocol';
import { Decision, ToolEnv } from '../src/tools/env';
import { executeTool } from '../src/tools/execute';
import { takesNoTime } from './cpu';
import { excelOf, para, pdfOf, type PdfPage, scanOf, wordOf } from './documents';
import { asShare, beforeFiles, failure, looksAtOnce, NO_SHARE } from './network-share';
import { pngOf } from './pictures';
import { toolEnvFor } from './tool-env';

// One tool call at a time, without a session or a model: what happens on disk, and what the model reads.

const temps: string[] = [];
after(async () => {
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

async function project(files: Record<string, string | Buffer>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'automcode-tools-'));
  temps.push(root);
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), content);
  }
  return root;
}

/** The environment of a call in Manual mode with the whole project in focus. `answer` decides each card. */
async function toolEnv(root: string, answer: (card: Approval) => string | Promise<string>, over: Partial<ToolEnv> = {}) {
  const asked: string[] = [];
  const ask = async (card: Approval): Promise<Decision> => {
    asked.push(card.type);
    return { choice: await answer(card) };
  };
  const env = await toolEnvFor(root, await project({}), { ask, ...over });
  return { env, asked, run: (call: ValidCall) => executeTool(call, env) };
}

const edit = (file: string, search: string, replace: string): ValidCall => ({ name: 'replace_in_file', args: { path: file, edits: [{ search, replace }] } });

// ---------- changes ----------

test('a file that changed while its card was open is not written over', async () => {
  const root = await project({ 'a.ts': 'const a = 1;\nconst b = 1;\n', 'gone.ts': 'x = 1\n' });
  const file = path.join(root, 'a.ts');
  const { run } = await toolEnv(root, async (card) => {
    if (card.type !== 'edit') return 'stop';
    // the user edits the same file, or something else does, before pressing Apply
    if (card.path === 'a.ts') await writeFile(file, 'const a = 1;\nconst b = 2; // mine\n');
    if (card.path === 'new.ts') await writeFile(path.join(root, 'new.ts'), 'mine\n');
    if (card.path === 'gone.ts') await unlink(path.join(root, 'gone.ts'));
    return 'apply';
  });
  const changed = await run(edit('a.ts', 'const a = 1;', 'const a = 2;'));
  assert.equal(changed.state, 'error');
  assert.match(changed.content, /a\.ts changed in the meantime, so nothing was written\. Read the file again/);
  assert.equal(changed.checkpoint, undefined, 'nothing to undo');
  assert.equal(await readFile(file, 'utf8'), 'const a = 1;\nconst b = 2; // mine\n');

  const created = await run({ name: 'write_file', args: { path: 'new.ts', content: 'theirs\n' } });
  assert.match(created.content, /new\.ts changed in the meantime/);
  assert.equal(await readFile(path.join(root, 'new.ts'), 'utf8'), 'mine\n');

  const gone = await run(edit('gone.ts', 'x = 1', 'x = 2'));
  assert.match(gone.content, /gone\.ts changed in the meantime/);
  await assert.rejects(readFile(path.join(root, 'gone.ts')), { code: 'ENOENT' }, 'a file the user deleted does not come back');
});

test("a file that the model hasn't read isn't written anew, because the lists leave out what Git ignores", async () => {
  const root = await project({ '.gitignore': 'notes/\n', 'notes/ideas.md': '- a band\n- a cake\n', 'notes/empty.md': '' });
  const file = path.join(root, 'notes', 'ideas.md');
  const { env, run, asked } = await toolEnv(root, () => 'apply');
  const listed = await run({ name: 'list_files', args: {} });
  assert.doesNotMatch(listed.content, /ideas/);
  const blind = await run(write('notes/ideas.md', '- ask Mia\n'));
  assert.match(blind.content, /^Error: notes\/ideas\.md exists already, and you don't have its text in front of you\. Nothing was changed\. Read it with read_file first\./);
  assert.deepEqual([blind.meta, asked, await readFile(file, 'utf8')], ['not read yet', [], '- a band\n- a cake\n']);
  // an empty file has nothing to lose
  assert.equal((await run(write('notes/empty.md', 'x\n'))).state, 'done');
  env.inSight = [process.platform === 'win32' ? file.toUpperCase() : file]; // for Windows, both are one file
  assert.equal((await run(write('notes/ideas.md', '- a band\n- ask Mia\n'))).state, 'done');
});

test('changes typed into the editor while the card was open are asked about before the write', async () => {
  const root = await project({ 'a.ts': 'const a = 1;\n' });
  let dirty = false;
  const { run, asked } = await toolEnv(
    root,
    (card) => {
      if (card.type === 'edit') dirty = true;
      return card.type === 'edit' ? 'apply' : 'keep';
    },
    { hooks: { isDirty: () => dirty } },
  );
  const r = await run(edit('a.ts', 'const a = 1;', 'const a = 2;'));
  assert.deepEqual(asked, ['edit', 'unsaved']);
  assert.equal(r.state, 'rejected');
  assert.equal(await readFile(path.join(root, 'a.ts'), 'utf8'), 'const a = 1;\n');
});

test('after Stop or New chat nothing is written or deleted any more, also in Auto', async () => {
  const root = await project({ 'a.ts': 'const a = 1;\n', 'old.txt': 'old\n' });
  // Stop arrives while AutomCode asks the editor about the file, right before it would write
  const stopNow = new AbortController();
  const { run } = await toolEnv(root, () => 'stop', { auto: true, signal: stopNow.signal, hooks: { errors: async () => (stopNow.abort(), []) } });
  const edited = await run(edit('a.ts', 'const a = 1;', 'const a = 2;'));
  assert.deepEqual([edited.state, edited.checkpoint], ['stopped', undefined]);
  assert.equal(await readFile(path.join(root, 'a.ts'), 'utf8'), 'const a = 1;\n');

  const stopDelete = new AbortController();
  const second = await toolEnv(root, () => 'stop', { auto: true, signal: stopDelete.signal, hooks: { isDirty: () => (stopDelete.abort(), false) } });
  const deleted = await second.run({ name: 'delete_file', args: { path: 'old.txt' } });
  assert.deepEqual([deleted.state, deleted.checkpoint], ['stopped', undefined]);
  assert.equal(await readFile(path.join(root, 'old.txt'), 'utf8'), 'old\n');
});

test('Undo of a delete brings back the file as it was when it was deleted', async () => {
  const root = await project({ 'a.ts': 'old\n', 'b.ts': 'x\n' });
  const file = path.join(root, 'a.ts');
  const { env, run } = await toolEnv(root, async (card) => {
    if (card.type === 'delete' && card.path === 'a.ts') await writeFile(file, 'newer\n');
    if (card.type === 'delete' && card.path === 'b.ts') await unlink(path.join(root, 'b.ts'));
    return 'delete';
  });
  const r = await run({ name: 'delete_file', args: { path: 'a.ts' } });
  assert.equal(r.state, 'done');
  await env.checkpoints.restore(r.checkpoint as string);
  assert.equal(await readFile(file, 'utf8'), 'newer\n');
  assert.match((await run({ name: 'delete_file', args: { path: 'b.ts' } })).content, /b\.ts doesn't exist any more/);
});

test('"Add to focus" counts for the call that asked: in Auto the edit needs no second card', async () => {
  const root = await project({ 'src/a.ts': 'a\n', 'other.ts': 'const a = 1;\n' });
  const { run, asked } = await toolEnv(root, () => 'add', { auto: true, focus: await Focus.create([path.join(root, 'src')]) });
  const r = await run(edit('other.ts', 'const a = 1;', 'const a = 2;'));
  assert.equal(r.state, 'done');
  assert.deepEqual(asked, ['outside']);
});

// ---------- reading ----------

test('attached files are read, listed and searched without a card; a change in them asks, also in Auto', async (t) => {
  const root = await project({ 'src/a.ts': 'needle\n' });
  const kept = await project({ 'chat/picture-1.png': 'x', 'demo/report.txt': 'one\nneedle\n', 'demo/.env': 'KEY=abcdef123456\n', 'elsewhere/private.txt': 'needle\n' });
  await writeFile(path.join(kept, 'chat/picture-1.png'), pngOf(20, 10));
  const place = new Place({ pins: [], roots: [root], attached: { pictures: path.join(kept, 'chat'), of: () => path.join(kept, 'demo') } });
  const opened: [string, string][] = [];
  const openPicture = async (file: string, name: string) => (opened.push([file, name]), { content: 'shown', state: 'done' as const });
  const { env, run, asked } = await toolEnv(root, (card) => (card.type === 'sensitive' ? 'skip' : 'deny'), { place, home: kept, auto: true, openPicture });
  const read = (file: string): ValidCall => ({ name: 'read_file', args: { path: file } });

  assert.equal((await run(read('attached/report.txt'))).content, 'attached/report.txt (lines 1-2 of 2)\none\nneedle');
  assert.equal((await run({ name: 'list_files', args: { path: 'attached' } })).content, 'attached/\n  picture-1.png\nattached/\n  .env\n  report.txt');
  assert.equal((await run({ name: 'search_code', args: { query: 'needle', path: 'attached' } })).content, 'attached/report.txt:2: needle\n[1 file that may hold secrets was not searched.]');
  const search = async (seen: string[]): Promise<string> => {
    env.seen = seen.map((f) => path.join(kept, f));
    return (await run({ name: 'search_code', args: { query: 'needle' } })).content;
  };
  assert.equal(await search([]), 'src/a.ts:1: needle', 'a search in the project leaves out the files of other chats');
  assert.equal(await search(['demo/report.txt', 'chat/picture-1.png', 'demo/gone.txt', 'elsewhere/private.txt']), 'src/a.ts:1: needle\nattached/report.txt:2: needle', 'but not those of this one');
  assert.match(await search(['demo/.env']), /\n\[1 file that may hold secrets was not searched\.\]$/);
  env.seen = [path.join(kept, 'demo/report.txt')];
  assert.equal((await run({ name: 'search_code', args: { query: 'needle', path: 'src' } })).content, 'src/a.ts:1: needle', 'a path leaves them out');
  assert.equal((await run(read('attached/picture-1.png'))).content, 'shown');
  assert.deepEqual(opened, [[path.join(kept, 'chat', 'picture-1.png'), 'attached/picture-1.png']]);
  assert.deepEqual(asked, []);

  assert.match((await run(read('attached/.env'))).content, /chose not to share attached\/\.env/);
  assert.equal((await run(read('attached/missing.txt'))).content, 'Error: attached/missing.txt doesn\'t exist. list_files with the path "attached" shows the files the user attached.');
  assert.deepEqual(asked.splice(0), ['sensitive']);
  for (const call of [edit('attached/report.txt', 'one', 'two'), { name: 'delete_file', args: { path: 'attached/report.txt' } } as const]) {
    env.denied.length = 0; // as with the next message of the user
    await run(call);
    assert.deepEqual(asked.splice(0), ['outside'], call.name);
  }
  assert.equal(await readFile(path.join(kept, 'demo/report.txt'), 'utf8'), 'one\nneedle\n');
  // a new file is one of the project
  assert.equal((await run({ name: 'write_file', args: { path: 'attached/new.txt', content: 'x\n' } })).state, 'done');
  assert.equal(await readFile(path.join(root, 'attached/new.txt'), 'utf8'), 'x\n');

  // without a folder, they are all there is, and in Diag what the scripts printed
  const printed = new ChatFolder(kept);
  await mkdir(printed.dir, { recursive: true });
  await writeFile(path.join(printed.dir, 'disks.txt'), 'needle\n');
  const nowhere = { place: new Place({ pins: [], roots: [], scratch: printed.dir, attached: { pictures: path.join(kept, 'chat'), of: () => path.join(kept, 'demo') } }), focus: await Focus.create([]), seen: [path.join(kept, 'demo/report.txt')], home: kept };
  for (const [scratch, files, hits] of [
    [undefined, 'attached/\n  picture-1.png\nattached/\n  .env\n  report.txt', 'attached/report.txt:2: needle'],
    [printed, './\n  disks.txt\nattached/\n  picture-1.png\nattached/\n  .env\n  report.txt', 'disks.txt:1: needle\nattached/report.txt:2: needle'],
  ] as const) {
    const { run: there } = await toolEnv(root, () => 'deny', { ...nowhere, scratch });
    for (const args of [{}, { path: '.' }]) {
      assert.equal((await there({ name: 'list_files', args })).content, files);
      assert.equal((await there({ name: 'search_code', args: { query: 'needle', ...args } })).content, hits);
    }
  }

  // a folder of the project with this name comes first
  const own = await project({ 'attached/own.txt': 'needle\n' });
  const there = await toolEnv(own, () => 'deny', { place: new Place({ pins: [], roots: [own], attached: { pictures: path.join(kept, 'chat'), of: () => path.join(kept, 'demo') } }), home: kept });
  assert.equal((await there.run({ name: 'list_files', args: { path: 'attached' } })).content, 'attached/\n  own.txt');
  assert.equal((await there.run({ name: 'search_code', args: { query: 'needle', path: 'attached' } })).content, 'attached/own.txt:1: needle');

  // a link in there opens nothing that the user didn't attach
  try {
    await symlink(path.join(kept, 'elsewhere'), path.join(kept, 'demo', 'link'), 'junction');
  } catch {
    return t.diagnostic('no links here');
  }
  env.denied.length = 0;
  await run(read('attached/link/private.txt'));
  assert.deepEqual(asked, ['outside']);
});

test('a picture, and a file that holds no text, say what they are', async () => {
  const root = await project({ 'a.pdf': '%PDF-1.7\n\0\0', 'b.dat': '\0\0\x01\x02\0', 'ansi.txt': '' });
  await writeFile(path.join(root, 'shot.png'), pngOf(20, 10));
  await writeFile(path.join(root, 'ansi.txt'), Buffer.from('Gr\xfc\xdfe\r\n', 'latin1'));
  const { run } = await toolEnv(root, () => 'stop');
  const read = async (file: string): Promise<string> => (await run({ name: 'read_file', args: { path: file } })).content;
  assert.equal(await read('a.pdf'), "a.pdf can't be shown as text (PDF document). It is damaged.");
  assert.equal(await read('b.dat'), "b.dat can't be shown as text (DAT file).");
  // where nothing shows a picture to a model
  assert.equal(await read('shot.png'), "shot.png can't be shown as text (PNG picture).");
  assert.equal(await read('ansi.txt'), 'ansi.txt (lines 1-1 of 1)\nGrüße');
  assert.equal((await run({ name: 'search_code', args: { query: 'grüße' } })).content, 'ansi.txt:1: Grüße');
  // a change would save the whole file in another encoding
  assert.match((await run(edit('ansi.txt', 'Grüße', 'Hallo'))).content, /UTF-8/);
});

test('a path with a long row of slashes gets its answer at once', async () => {
  const { run } = await toolEnv(await project({ 'a.txt': 'one\n' }), () => 'stop');
  await takesNoTime(async () => {
    for (const name of ['read_file', 'list_files'] as const) assert.match((await run({ name, args: { path: `.${'/'.repeat(30)}b` } })).content, /doesn't exist/);
  }, 2000);
});

// ---------- documents ----------

/** A page with these lines, one below the other. */
const pageOf = (...lines: string[]): PdfPage => ({ texts: lines.map((text, i) => ({ text, x: 50, y: 100 + i * 12 })) });
const PLAN = pdfOf([pageOf('The plan for the new house', 'and its garden.'), pageOf('The roof costs 4711 francs.', 'token=abcdef123456', 'It is made of slate.')]);
const COSTS = excelOf({ sheets: { Costs: `<row r="1"><c r="A1" t="str"><v>Item</v></c><c r="B1" t="str"><v>Francs</v></c></row>${Array.from({ length: 500 }, (_, i) => `<row r="${i + 2}"><c r="A${i + 2}" t="str"><v>Tile ${i}</v></c><c r="B${i + 2}"><v>${i * 10}</v></c></row>`).join('')}` } });

test('read_file gives the text of a document. A part from its middle says on which page, sheet or chapter it is', async () => {
  const chapter = (name: string): string => para(name, '<w:outlineLvl w:val="0"/>');
  const root = await project({ 'plan.pdf': PLAN, 'costs.xlsx': COSTS, 'letter.docx': wordOf([chapter('Price'), para('It is high.'), para('Very high.'), chapter('Date'), para('In May.')].join('')) });
  const { run, asked } = await toolEnv(root, () => 'stop');
  const read = async (file: string, offset?: number, limit?: number) => run({ name: 'read_file', args: { path: file, offset, limit } });
  const whole = await read('plan.pdf');
  assert.equal(whole.content, `plan.pdf (text of the PDF document, lines 1-8 of 8)\n[Page 1 of 2]\nThe plan for the new house\nand its garden.\n\n[Page 2 of 2]\nThe roof costs 4711 francs.\ntoken=${MASK}\nIt is made of slate.\n[1 secret value masked.]`);
  assert.deepEqual([whole.state, whole.meta, whole.masked], ['done', '8 lines', 1]);
  assert.equal((await read('plan.pdf', 8)).content, 'plan.pdf (text of the PDF document, lines 8-8 of 8)\n[Page 2 of 2]\n…\nIt is made of slate.');
  assert.equal((await read('plan.pdf', 5, 2)).content, 'plan.pdf (text of the PDF document, lines 5-6 of 8)\n[Page 2 of 2]\nThe roof costs 4711 francs.\n[Lines 7-8 not shown. Call read_file with offset=7 to read on.]');
  // the letters of the columns and the first row say what the numbers are
  assert.equal((await read('costs.xlsx', 400, 2)).content, 'costs.xlsx (text of the Excel workbook, lines 400-401 of 503)\n[Sheet "Costs"]\n | A | B\n1 | Item | Francs\n…\n398 | Tile 396 | 3960\n399 | Tile 397 | 3970\n[Lines 402-503 not shown. Call read_file with offset=402 to read on.]');
  assert.match((await read('costs.xlsx', 3, 1)).content, /\)\n\[Sheet "Costs"\]\n \| A \| B\n…\n1 \| Item \| Francs\n/);
  assert.equal((await read('letter.docx', 3, 1)).content, 'letter.docx (text of the Word document, lines 3-3 of 6)\n# Price\n…\nVery high.\n[Lines 4-6 not shown. Call read_file with offset=4 to read on.]');
  await writeFile(path.join(root, 'keys.xlsx'), excelOf({ sheets: { Keys: ['API_KEY=abcdef123456', 'x', 'y'].map((v, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="str"><v>${v}</v></c></row>`).join('') } }));
  assert.equal((await read('keys.xlsx', 5)).content, `keys.xlsx (text of the Excel workbook, lines 5-5 of 5)\n[Sheet "Keys"]\n | A\n1 | API_KEY=${MASK}\n…\n3 | y`);
  assert.deepEqual(asked, []);
});

test('a document says what its text leaves out, or why there is none', async () => {
  const written = pageOf('This page has text about a stamp.');
  const root = await project({ 'half.pdf': pdfOf([written, {}]), 'empty.pdf': pdfOf([{}]), 'locked.pdf': pdfOf([written], { password: true }) });
  const { run } = await toolEnv(root, () => 'stop');
  const read = async (file: string) => run({ name: 'read_file', args: { path: file } });
  const search = async (file: string) => (await run({ name: 'search_code', args: { query: 'stamp', path: file } })).content;
  assert.match((await read('half.pdf')).content, /\n\(no text on this page\)\n\[Page 2 has no text\.\]$/);
  assert.equal(await search('half.pdf'), 'half.pdf:2 (Page 1 of 2): This page has text about a stamp.\n[half.pdf: Page 2 has no text.]');
  const none = 'No text can be read in it (1 page).';
  assert.deepEqual([(await read('empty.pdf')).content, (await read('empty.pdf')).meta], [`empty.pdf can't be shown as text (PDF document). ${none}`, 'PDF document']);
  assert.equal(await search('empty.pdf'), `No matches for "stamp".\n[empty.pdf can't be searched as text (PDF document). ${none}]`);
  assert.equal((await read('locked.pdf')).content, "locked.pdf can't be shown as text (PDF document). It has a password.");
});

/** A scan of five pages as the chat has it, and a model that writes down one of them when it is asked to. */
async function scan(readPage?: ToolEnv['readPage']) {
  const root = await project({ 'lease.pdf': pdfOf(Array.from({ length: 5 }, () => scanOf('A'))) });
  const written = new Map<number, string>();
  const asked: number[] = [];
  const metas: (string | undefined)[] = [];
  const { run, env } = await toolEnv(root, () => 'stop', {
    documents: {
      read: async (data, format) => {
        const read = await readDocument(data, format);
        const doc = 'why' in read ? assert.fail(read.why) : withPages(read, written);
        return { ...doc, missing: unreadNote(doc, true, true) };
      },
    },
    readPage: async (file, data, page) => {
      asked.push(page);
      assert.equal(file, path.join(root, 'lease.pdf'));
      assert.ok(data.equals(await readFile(file)));
      if (readPage) return readPage(file, data, page);
      written.set(page, `Page ${page} begins.\nThe rent is ${page}000 francs.\nIt ends.`);
      return true;
    },
    update: (change) => void metas.push(change.meta),
  });
  return { run, env, asked, metas, written, read: (offset?: number, limit?: number) => run({ name: 'read_file', args: { path: 'lease.pdf', offset, limit } }) };
}

test('read_file has the pages of a scan written down that are in the part it was asked for, and no others', async () => {
  const s = await scan();
  const first = await s.read(1, 8);
  assert.deepEqual([s.asked, s.metas], [[1, 2], ['reading page 1', 'reading page 2']]);
  const head = (n: number): string => `[Page ${n} of 5, read from a picture: may have mistakes]`;
  assert.equal(
    first.content,
    `lease.pdf (text of the PDF document, lines 1-8 of 12)\n${head(1)}\nPage 1 begins.\nThe rent is 1000 francs.\nIt ends.\n\n${head(2)}\nPage 2 begins.\nThe rent is 2000 francs.\n` +
      "[Lines 9-12 not shown. Call read_file with offset=9 to read on.]\n[Pages 3 to 5 are pictures that aren't read yet: read_file with offset=12 reads on there.]",
  );
  assert.deepEqual([first.state, first.meta], ['done', 'lines 1-8 of 12']);
  const { content } = await s.read(12);
  assert.deepEqual(s.asked, [1, 2, 3, 4, 5]);
  assert.ok(content.startsWith(`lease.pdf (text of the PDF document, lines 12-24 of 24)\n${head(3)}\n…\nPage 3 begins.\n`) && content.endsWith('\nIt ends.'), content);
  // what is there is there
  await s.read();
  assert.equal(s.asked.length, 5);
});

test('read_file on a scan ends when no page more is read, when the user says no, and with Stop', async () => {
  const none = await scan(async () => false);
  assert.equal((await none.read()).content, "lease.pdf (text of the PDF document, lines 1-2 of 2)\n[Pages 1 to 5 of 5]\n(These pages are pictures that aren't read yet.)\n[Pages 1 to 5 are pictures that aren't read yet: read_file with offset=2 reads on there.]");
  assert.deepEqual(none.asked, [1]);
  const no = { content: "The user didn't allow pictures to go to this server.", state: 'rejected', meta: 'not allowed', endTurn: true } as const;
  assert.deepEqual(await (await scan(async () => no)).read(), no);
  const stop = new AbortController();
  const stopped = await scan(async () => (stop.abort(), true));
  stopped.env.signal = stop.signal;
  assert.deepEqual([(await stopped.read()).state, stopped.asked], ['stopped', [1]]);
});

test('search_code names what Git ignores when it finds nothing, and searches it when the path names it', async () => {
  const root = await project({ '.gitignore': '*.local.json\nnotes/\n', 'a.ts': 'port\n', 'config/kitchen.local.json': '{ "debug": false }\n', 'notes/ideas.md': 'debug the oven\n' });
  const { run } = await toolEnv(root, () => 'reject');
  const search = async (query: string, at?: string) => (await run({ name: 'search_code', args: { query, path: at } })).content;
  assert.equal(await search('debug'), 'No matches for "debug".\n[Git ignores these, so they are only searched when the path names them: notes/, config/kitchen.local.json.]');
  assert.equal(await search('debug', 'config'), 'No matches for "debug".\n[Git ignores these, so they are only searched when the path names them: config/kitchen.local.json.]');
  assert.equal(await search('port'), 'a.ts:1: port');
  assert.equal(await search('debug', 'config/kitchen.local.json'), 'config/kitchen.local.json:1: { "debug": false }');
  assert.equal(await search('debug', 'notes'), 'notes/ideas.md:1: debug the oven');
});

test('search_code finds words in the pages of a scan that are written down, and names the others', async () => {
  const s = await scan();
  const search = async (query: string) => (await s.run({ name: 'search_code', args: { query, path: 'lease.pdf' } })).content;
  const rest = "[lease.pdf: Pages 1 to 5 are pictures that aren't read yet: read_file with offset=2 reads on there.]";
  assert.equal(await search('rent'), `No matches for "rent".\n${rest}`);
  s.written.set(2, 'The rent is 2000 francs.');
  assert.equal(await search('rent'), "lease.pdf:5 (Page 2 of 5, read from a picture: may have mistakes): The rent is 2000 francs.\n[lease.pdf: Pages 1 and 3 to 5 are pictures that aren't read yet: read_file with offset=2 reads on there.]");
  assert.deepEqual(s.asked, [], 'a search reads no pages');
});

test('search_code finds words in a document that the path names or that the user attached, and says on which page', async () => {
  const kept = await project({ 'demo/plan.pdf': PLAN, 'demo/costs.xlsx': COSTS, 'demo/empty.pdf': pdfOf([{}]) });
  const root = await project({ 'docs/plan.pdf': PLAN, 'docs/costs.xlsx': COSTS, 'readme.md': 'Nothing about slate here.\n' });
  const read: string[] = [];
  const place = new Place({ pins: [], roots: [root], attached: { pictures: path.join(kept, 'chat'), of: () => path.join(kept, 'demo') } });
  const { run, asked } = await toolEnv(root, () => 'stop', { place, home: kept, documents: { read: (data, format) => (read.push(format), readDocument(data, format)) } });
  const search = async (query: string, at?: string) => (await run({ name: 'search_code', args: { query, path: at } })).content;
  assert.equal(await search('roof', 'docs/plan.pdf'), 'docs/plan.pdf:6 (Page 2 of 2): The roof costs 4711 francs.');
  assert.equal(await search('page 2', 'docs/plan.pdf'), 'docs/plan.pdf:5: [Page 2 of 2]');
  assert.equal(await search('Tile 42 ', 'docs/costs.xlsx'), 'docs/costs.xlsx:46 (Sheet "Costs"): 44 | Tile 42 | 420');
  assert.equal(await search('4711', 'attached'), "attached/plan.pdf:6 (Page 2 of 2): The roof costs 4711 francs.\n[attached/empty.pdf can't be searched as text (PDF document). No text can be read in it (1 page).]");
  assert.equal(await search('abcdef', 'attached/plan.pdf'), 'No matches for "abcdef".', 'a masked value is not found');
  // all documents of a project would take minutes, so a search of all of it leaves them out, and says so when it finds nothing
  read.length = 0;
  assert.equal(await search('slate'), 'readme.md:1: Nothing about slate here.');
  assert.equal(await search('francs'), 'No matches for "francs".\n[PDF and Office files are only searched when the path names them: docs/costs.xlsx, docs/plan.pdf.]');
  assert.equal(await search('francs', 'docs'), 'No matches for "francs".\n[PDF and Office files are only searched when the path names them: docs/costs.xlsx, docs/plan.pdf.]');
  assert.deepEqual([read, asked], [[], []]);
});

test('a document is read, but never changed: its text is not what is in the file', async () => {
  const root = await project({ 'letter.docx': wordOf(para('Dear Anna')) });
  const { run, asked } = await toolEnv(root, () => 'apply', { auto: true });
  const before = await readFile(path.join(root, 'letter.docx'));
  const refused = "Error: letter.docx: you can read the text of this Word document, but not change the file. Offer the user the new text, or write it into a new text file.";
  for (const call of [edit('letter.docx', 'Dear Anna', 'Dear Peter'), { name: 'write_file', args: { path: 'letter.docx', content: 'Dear Peter' } } as const]) {
    const r = await run(call);
    assert.deepEqual([r.content, r.state, r.meta], [refused, 'error', 'only read']);
  }
  assert.deepEqual([await readFile(path.join(root, 'letter.docx')), asked], [before, []]);
});

test('Stop while a document is read ends the call', async () => {
  const root = await project({ 'plan.pdf': PLAN });
  for (const call of [{ name: 'read_file', args: { path: 'plan.pdf' } }, { name: 'search_code', args: { query: 'roof', path: 'plan.pdf' } }] as const) {
    const stop = new AbortController();
    // as the real reader: it hears of Stop by the signal
    const read = (_: Buffer, __: unknown, signal?: AbortSignal) => new Promise<{ why: string }>((resolve) => (signal?.addEventListener('abort', () => resolve({ why: 'Stopped.' })), stop.abort()));
    const { run } = await toolEnv(root, () => 'stop', { signal: stop.signal, documents: { read } });
    assert.equal((await run(call)).state, 'stopped');
  }
});

/** What read_file says below the text of a file with masked values. */
const maskedIn = (what: string): string => `[${what} masked. A change can take a line with ${MASK} as it is: its value stays in the file, or goes with the line.]`;

test('a private key inside an ordinary file stays masked when the excerpt begins in the middle of it', async () => {
  const body = Array.from({ length: 20 }, (_, i) => `c2VjcmV0LWtleS1ib2R5LWxpbmUt${String(i).padStart(2, '0')}`);
  const root = await project({ 'config.yaml': ['name: demo', 'tls: |', '  -----BEGIN PRIVATE KEY-----', ...body.map((l) => `  ${l}`), '  -----END PRIVATE KEY-----', 'port: 443', ''].join('\n') });
  const { run } = await toolEnv(root, () => 'stop');
  const middle = await run({ name: 'read_file', args: { path: 'config.yaml', offset: 8, limit: 5 } });
  assert.doesNotMatch(middle.content, /c2VjcmV0/);
  assert.match(middle.content, /\(lines 8-12 of 25\)/);
  assert.match(middle.content, /1 secret value masked/);
  const end = await run({ name: 'read_file', args: { path: 'config.yaml', offset: 20 } });
  assert.doesNotMatch(end.content, /c2VjcmV0/);
  assert.match(end.content, /-----END PRIVATE KEY-----\nport: 443/);
  const all = await run({ name: 'read_file', args: { path: 'config.yaml' } });
  assert.equal(all.content, `config.yaml (lines 1-25 of 25)\nname: demo\ntls: |\n  -----BEGIN PRIVATE KEY-----${MASK}-----END PRIVATE KEY-----\nport: 443\n${maskedIn('1 secret value')}`);
});

test('a value stays masked when its name stands above the part that is read or behind a code for a colour, and no search finds it', async () => {
  const root = await project({
    'build.log': '\x1b[32mok\x1b[0m start\n\x1b[36mpassword\x1b[0m=hunter2-xy\n',
    'deploy.yaml': 'env:\n  - name: DB_PASSWORD\n    value: correcthorse\n  - name: TZ\n    value: Europe/Zurich\n',
    'logins.csv': `name,user,password\n${'NAS,ann,hunter2-xy\n'.repeat(4)}`,
  });
  const { run } = await toolEnv(root, () => 'stop');
  const read = async (file: string, offset: number, limit: number): Promise<string> => (await run({ name: 'read_file', args: { path: file, offset, limit } })).content;
  assert.equal(await read('deploy.yaml', 3, 1), `deploy.yaml (lines 3-3 of 5)\n    value: ${MASK}\n[Lines 4-5 not shown. Call read_file with offset=4 to read on.]\n${maskedIn('1 secret value')}`);
  assert.equal(await read('logins.csv', 4, 2), `logins.csv (lines 4-5 of 5)\nNAS,ann,${MASK}\nNAS,ann,${MASK}\n${maskedIn('2 secret values')}`);
  assert.equal(await read('build.log', 1, 9), `build.log (lines 1-2 of 2)\nok start\npassword=${MASK}\n${maskedIn('1 secret value')}`);
  // a query that guesses the beginning of the value learns nothing
  const search = async (query: string): Promise<string> => (await run({ name: 'search_code', args: { query } })).content;
  for (const query of ['correct', 'value: c', 'hunter2', 'ann,h']) assert.equal(await search(query), `No matches for "${query}".`);
  assert.match(await search('value:'), new RegExp(`^deploy\\.yaml:3: value: ${MASK}\ndeploy\\.yaml:5: value: Europe/Zurich\n`));
  assert.equal(await search('ok start'), 'build.log:1: ok start');
});

test('a search says what it left out', async () => {
  const root = await project({
    'many.txt': 'needle\n'.repeat(1200),
    'big.txt': `needle\n${'x'.repeat(1024 * 1024)}\n`,
    'big.bin': `needle\n\0${'x'.repeat(1024 * 1024)}\n`,
    'z/late.txt': 'needle\n',
    'z/big.txt': `needle\n${'x'.repeat(1024 * 1024)}\n`,
  });
  const { run } = await toolEnv(root, () => 'stop');
  const r = await run({ name: 'search_code', args: { query: 'needle' } });
  assert.match(r.content, /\[50 of over 1000 hits shown\. The search stopped there: narrow the query or the path\.\]/);
  assert.equal(r.meta, 'over 1000 hits');
  const folder = await run({ name: 'search_code', args: { query: 'needle', path: 'z' } });
  assert.equal(folder.content, 'z/late.txt:1: needle\n[1 file over 1 MB was not searched.]');
  // a file that the model names is searched as far as it can be read
  const big = await run({ name: 'search_code', args: { query: 'needle', path: 'big.txt' } });
  assert.deepEqual([big.content, big.meta], ['big.txt:1: needle', '1 hit']);
  const binary = await run({ name: 'search_code', args: { query: 'needle', path: 'big.bin' } });
  assert.deepEqual([binary.content, binary.meta], ['No matches for "needle".\n[big.bin can\'t be searched as text (BIN file).]', 'no matches · incomplete']);
});

test('the live view of a running command masks a secret before it cuts the output', async () => {
  const secret = 'abcdefghij0123456789abcdefghij0123456789';
  // the last 8,000 characters begin in the middle of the secret
  const script = `console.log('API_KEY=${secret}\\n' + 'x'.repeat(7979)); setTimeout(() => undefined, 900);`;
  const root = await project({ 'out.js': script });
  const shown: string[] = [];
  const t = await toolEnv(root, () => 'run', { update: (patch) => void (patch.details !== undefined && shown.push(patch.details)) });
  const res = await t.run({ name: 'run_command', args: { command: 'node out.js' } });
  assert.match(res.content, /^Exit code 0/);
  assert.ok(shown.length > 0, 'the output shows while the command runs');
  for (const text of [...shown, res.content, res.details ?? '']) assert.doesNotMatch(text, /\d{4}|fghij/, text.slice(0, 80));
});

test('a colour between the name of a secret and its value hides it from no rule, in the live view neither', async () => {
  const script = `process.stdout.write('DB_PASSWORD\x1b[3'); setTimeout(() => console.log('6m=\x1b[33mhunter2-very-secret\x1b[0m\\nend'), 100); setTimeout(() => undefined, 900);`;
  const root = await project({ 'out.js': script });
  const shown: string[] = [];
  const t = await toolEnv(root, () => 'run', { update: (patch) => void (patch.details !== undefined && shown.push(patch.details)) });
  const res = await t.run({ name: 'run_command', args: { command: 'node out.js' } });
  assert.equal(res.masked, 1, res.content);
  assert.match(res.content, /^Exit code 0\nDB_PASSWORD=\S*«masked»\S*\nend$/);
  assert.ok(shown.some((text) => text.includes('end')), JSON.stringify(shown));
  for (const text of [...shown, res.content, res.details ?? '']) assert.doesNotMatch(text, /hunter2/, text);
});

test('pins that overlap give each hit once', async () => {
  const root = await project({ 'src/a.ts': 'needle\n', 'b.ts': 'needle\n' });
  const { run } = await toolEnv(root, () => 'stop', { focus: await Focus.create([root, path.join(root, 'src'), path.join(root, 'src', 'a.ts')]) });
  const r = await run({ name: 'search_code', args: { query: 'needle' } });
  assert.deepEqual(r.content.split('\n').sort(), ['b.ts:1: needle', 'src/a.ts:1: needle']);
});

// ---------- second brains ----------

const BRAIN = {
  'BRAIN.md': '---\nname: homelab\ndescription: My servers\nlocal-only: private\n---\n\nA page has one topic.\n',
  'wiki/index.md': '# Index\n\n- [[Backups]]: when they run\n- [[Logins]]: where they are kept\n',
  'wiki/Backups.md': '# Backups\n\nThe backups run at 2:40.\nThe second copy goes to the attic.\n',
  'wiki/people/Logins.md': '---\ntags: [private]\n---\n\nThe login for the backups is in the safe.\n',
  'raw/invoice.md': 'The disk for the backups cost 120.\n',
  'inbox/2026-12-30 New disk.md': '# New disk\n\nIt has 4 TB.\n',
};

/** A call in a project, or without one, with a brain that is switched on, and maybe others. Its folder isn't in the focus, unless it is the project itself. `dir`: its folder, when it isn't a new one. */
async function withBrain({ dir, outside = false, root, isProject = false, answer = () => 'deny', broken = [], off = [], over = {} }: { dir?: string; outside?: boolean; root?: string; isProject?: boolean; answer?: (card: Approval) => string; broken?: string[]; off?: string[]; over?: Partial<ToolEnv> } = {}) {
  dir ??= await project(BRAIN);
  const given = new Set<string>();
  const brains = new BrainGate(await new BrainReader().read([dir, ...broken], off), outside, given);
  const roots = isProject ? [dir] : root ? [root] : [];
  const place = new Place({ pins: [], roots, brains: brains.brains });
  const inSight = Object.keys(BRAIN).map((f) => path.join(dir, f));
  return { dir, given, ...(await toolEnv(dir, answer, { place, focus: await Focus.create(roots), brains, inSight, ...over })) };
}

test('the pages of a brain are read without a card, by the paths models use for them', async () => {
  const root = await project({ 'src/app.ts': 'const backups = 1;\n' });
  for (const over of [{ root }, {}]) {
    const { run, asked } = await withBrain(over);
    const read = async (file: string): Promise<string> => (await run({ name: 'read_file', args: { path: file } })).content;
    const page = 'brains/homelab/wiki/Backups.md (lines 1-4 of 4)\n# Backups';
    for (const file of ['brains/homelab/wiki/Backups.md', '/brains/homelab/wiki/Backups.md', '../brains/HomeLab/wiki/backups.md', 'brains\\homelab\\wiki\\Backups.md'.replaceAll('\\', path.sep), 'brains/homelab/Backups', 'brains/homelab/wiki/people/Backups.md']) assert.equal((await read(file)).slice(0, page.length).toLowerCase(), page.toLowerCase(), file);
    assert.match(await read('brains/homelab/BRAIN.md'), /A page has one topic/);
    assert.match(await read('brains/homelab/wiki/people/Logins.md'), /in the safe/, 'the model is inside the network');
    assert.equal(await read('brains/homelab/wiki/gone.md'), "Error: brains/homelab/wiki/gone.md doesn't exist. The brains are brains/homelab. brains/<name>/wiki/index.md has one line for each page.");
    assert.equal(await read('brains/other/wiki/index.md'), 'Error: There is no brain called other. The brains are brains/homelab. brains/<name>/wiki/index.md has one line for each page.');
    assert.deepEqual(asked, []);
  }
});

/** The answers of a user who says yes to every card. */
const yes = (card: Approval): string => ({ outside: 'once', edit: 'apply', delete: 'delete' })[card.type as string] ?? 'run';
const write = (file: string, content: string): ValidCall => ({ name: 'write_file', args: { path: file, content } });
const isThere = (...parts: string[]): boolean => existsSync(path.join(...parts));
const error = (details: string, meta: string) => ({ content: `Error: ${details}`, state: 'error', meta, details, failed: true });

test('a network path into a brain has the same results and the same cards as brains/<name>/', { skip: NO_SHARE }, async () => {
  const root = await project({ 'src/app.ts': 'x\n' });
  /** What each call says, and its cards. Each round has a brain of its own, because the calls change it. */
  const round = async (outside: boolean, network: boolean) => {
    const dir = asShare(await project(BRAIN));
    const { run, asked, given } = await withBrain({ dir, root, outside, answer: (card) => (card.type === 'command' ? 'reject' : yes(card)) });
    const at = (rel: string): string => (network ? `${dir}\\${rel.replaceAll('/', '\\')}` : `brains/homelab/${rel}`);
    const calls: ValidCall[] = [
      ...['wiki/Backups.md', 'wiki/index.md', 'BRAIN.md', 'Backups', 'wiki/gone.md', 'wiki/people/Logins.md', 'raw/invoice.md', 'wiki/Backups.md:stream'].map((p): ValidCall => ({ name: 'read_file', args: { path: at(p) } })),
      ...['', 'wiki/people', 'raw'].map((p): ValidCall => ({ name: 'list_files', args: { path: at(p) } })),
      { name: 'search_code', args: { query: 'login|attic', regex: true, path: at('wiki') } },
      edit(at('wiki/Backups.md'), '2:40', '3:10'),
      edit(at('wiki/people/Logins.md'), 'safe', 'cellar'),
      write(at('wiki/UPS.md'), '# UPS\n'),
      write(at('notes/UPS.md'), '# UPS\n'),
      { name: 'delete_file', args: { path: at('wiki/Backups.md') } },
      { name: 'run_command', args: { command: 'git --version', folder: at('') } },
    ];
    const said = [];
    for (const call of calls) said.push([call.name, (await run(call)).content, asked.splice(0).join()]);
    return { said, given: [...given] };
  };
  for (const outside of [false, true]) {
    const [named, network] = [await round(outside, false), await round(outside, true)];
    assert.deepEqual(network, named);
    const [page, , , , gone, note] = network.said.map(([, content]) => content);
    assert.match(page, /^brains\/homelab\/wiki\/Backups\.md \(lines 1-4 of 4\)\n# Backups\n/);
    assert.match(gone, /doesn't exist\. The brains are brains\/homelab\./);
    assert.match(note, outside ? /stays in the user's network, and you run outside it/ : /in the safe/);
    const found = network.said.filter(([name]) => /^(?:list|search)/.test(name));
    assert.deepEqual([found.length, /Logins|safe/.test(found.join())], [4, !outside]);
  }
});

test('every other network path is refused, and nothing asks for it on its server', { skip: NO_SHARE }, async (t) => {
  const [dir, off] = [asShare(await project(BRAIN)), asShare(await project({ 'BRAIN.md': '---\nname: Recipes\ndescription: x\n---\n', 'wiki/Soup.md': 'x\n' }))];
  await writeFile(path.join(path.dirname(dir), `${path.basename(dir)}2.md`), 'x\n');
  temps.push(path.join(path.dirname(dir), `${path.basename(dir)}2.md`));
  const { run, asked } = await withBrain({ dir, off: [off], root: await project({ 'a.txt': 'x\n' }), answer: yes });
  const touched: string[] = [];
  beforeFiles(t, (p) => void touched.push(p));
  const [, , server, drive, ...rest] = dir.split('\\');
  const paths = [`${dir}2.md`, `${dir}\\..\\${path.basename(dir)}2.md`, `\\\\?\\UNC\\${server}\\${drive}\\${rest.join('\\')}\\wiki\\Backups.md`, `\\\\127.0.0.1\\${drive}\\${rest.join('\\')}\\wiki\\Backups.md`, `${off}\\wiki\\Soup.md`, '\\\\nobody\\notes\\a.md', '//nobody/notes/a.md'];
  for (const p of paths) {
    const calls: ValidCall[] = [{ name: 'read_file', args: { path: p } }, { name: 'list_files', args: { path: p } }, { name: 'search_code', args: { query: 'x', path: p } }, write(p, 'y\n'), edit(p, 'x', 'y'), { name: 'delete_file', args: { path: p } }, { name: 'run_command', args: { command: 'git --version', folder: p } }];
    for (const call of calls) assert.match((await run(call)).content, /^Error: (?:Network \(UNC\) paths|Device paths \(\\\\\?\\ and \\\\\.\\\)) are not allowed\.$/, `${call.name} ${p}`);
  }
  assert.deepEqual([asked, touched], [[], []]);
});

test('the sources of a brain ask like any other file, and each change of a page has one card', async () => {
  const root = await project({});
  const { run, asked, dir } = await withBrain({ root, answer: yes });
  assert.match((await run({ name: 'read_file', args: { path: 'brains/homelab/raw/invoice.md' } })).content, /cost 120/);
  assert.deepEqual(asked.splice(0), ['outside']);
  assert.equal((await run(edit('brains/homelab/wiki/Backups.md', '2:40', '3:10'))).content, 'Changed brains/homelab/wiki/Backups.md (+1 −1).');
  assert.match((await run(write('brains/homelab/wiki/New page.md', '# New page\n'))).content, /^Created brains\/homelab\/wiki\/New page\.md \(1 line\)\.\n/);
  assert.equal((await run(edit('brains/homelab/BRAIN.md', 'one topic', 'one topic only'))).state, 'done');
  assert.equal((await run({ name: 'delete_file', args: { path: 'brains/homelab/wiki/New page.md' } })).content, 'Deleted brains/homelab/wiki/New page.md.');
  assert.deepEqual(asked.splice(0), ['edit', 'edit', 'edit', 'delete']);
  assert.match(await readFile(path.join(dir, 'wiki', 'Backups.md'), 'utf8'), /3:10/);
  // what isn't a page asks first, as everywhere outside the focus, and so does a command
  await run(write('brains/homelab/inbox/idea.md', 'x\n'));
  await run({ name: 'delete_file', args: { path: 'brains/homelab/raw/invoice.md' } });
  await run({ name: 'run_command', args: { command: 'git status', folder: 'brains/homelab/wiki' } });
  assert.deepEqual(asked.slice(0, 5), ['outside', 'edit', 'outside', 'delete', 'outside']);
  // only reading goes by the name alone: a change to the wrong page would be worse than a question back
  assert.match((await run(edit('brains/homelab/Backups', '3:10', '4:10'))).content, /^Error: brains\/homelab\/Backups doesn't exist/);

  // Auto has no say outside the focus, and a card that is answered with no changes nothing
  const auto = await withBrain({ root, answer: () => 'reject', over: { auto: true } });
  const page = 'brains/homelab/wiki/Backups.md';
  for (const call of [edit(page, '2:40', '3:10'), write(page, 'x'), { name: 'delete_file', args: { path: page } } as ValidCall, write('brains/homelab/wiki/New.md', 'x')]) assert.equal((await auto.run(call)).state, 'rejected');
  assert.deepEqual(auto.asked, ['edit', 'edit', 'delete', 'edit']);
  assert.deepEqual([await readFile(path.join(auto.dir, 'wiki', 'Backups.md'), 'utf8'), isThere(auto.dir, 'wiki', 'New.md')], [BRAIN['wiki/Backups.md'], false]);
});

test('a link in the wiki that leads out of it still asks before a change', async (t) => {
  const { run, asked, dir } = await withBrain({ root: await project({}), answer: yes });
  const elsewhere = await project({ 'page.md': 'x\n' });
  try {
    await symlink(elsewhere, path.join(dir, 'wiki', 'out'), 'junction');
  } catch {
    return t.skip('links are not allowed here');
  }
  await run(edit('brains/homelab/wiki/out/page.md', 'x', 'y'));
  await run(write('brains/homelab/wiki/out/new.md', 'x'));
  assert.deepEqual(asked, ['outside', 'edit', 'outside', 'edit']);
});

test('a new page only goes where chats find it', async () => {
  const { run, asked, dir } = await withBrain({ root: await project({}), answer: yes });
  for (const rel of ['UPS.md', 'power/UPS.md']) {
    assert.deepEqual(await run(write(`brains/homelab/${rel}`, '# UPS\n')), error(`Chats find the pages of this brain only in brains/homelab/wiki/, so nothing was written. Write it to brains/homelab/wiki/${rel} instead.`, 'not in the wiki'));
    assert.equal(isThere(dir, rel), false);
  }
  assert.deepEqual(asked, [], 'without a card');
  // a file that is there can be changed, and the user's own project may have what it wants
  await writeFile(path.join(dir, 'notes.md'), 'x\n');
  assert.equal((await run(edit('brains/homelab/notes.md', 'x', 'y'))).state, 'done');
  const own = await withBrain({ isProject: true, answer: yes });
  assert.equal((await own.run(write('UPS.md', '# UPS\n'))).state, 'done');
});

test('the index keeps the lines of its pages, whatever tool or mode a change comes with, and hears of new pages', async () => {
  const index = 'brains/homelab/wiki/index.md';
  const refused = 'Refused: this would take the line of a page that still exists out of the index, so nothing was changed. Keep it, and put a new line below it:\n- [[Backups]]: when they run';
  const reminder = '\nStill missing in brains/homelab/wiki/index.md, on a line of its own below the heading of its topic: "- [[UPS]]: <what it holds>". Keep the lines that are there.';
  for (const over of [{ root: await project({}) }, { isProject: true, over: { auto: true } }]) {
    const { run, asked, dir } = await withBrain({ ...over, answer: yes });
    const text = (): Promise<string> => readFile(path.join(dir, 'wiki', 'index.md'), 'utf8');
    const created = await run(write('brains/homelab/wiki/UPS.md', '# UPS\n'));
    assert.ok(created.content.endsWith(`wiki/UPS.md (1 line).${reminder}`), created.content);
    asked.length = 0;
    const line = '- [[Backups]]: when they run';
    const lost = [edit(index, line, '- [[UPS]]: the battery'), write(index, BRAIN['wiki/index.md'].replace(line, '- [[UPS]]: the battery'))];
    for (const call of lost) assert.deepEqual(await run(call), error(refused, 'would drop lines'));
    assert.deepEqual([asked, await text()], [[], BRAIN['wiki/index.md']], 'no card, and nothing is written');
    // a wrong name isn't the page
    const wrong = await run(edit(index, line, `${line}\n- [[USV]]: the battery`));
    assert.ok(wrong.content.endsWith(`wiki/index.md (+1 −0).${reminder}`), wrong.content);
    assert.match((await run(edit(index, '[[USV]]', '[[UPS]]'))).content, /^Changed \S+wiki\/index\.md \(\+1 −1\)\.$|^Changed wiki\/index\.md \(\+1 −1\)\.$/);
    assert.equal(await text(), BRAIN['wiki/index.md'].replace(line, `${line}\n- [[UPS]]: the battery`));
    // some models write a line break as two characters. The user can have written them on purpose
    const own = '- [[Lists]]: "x\\n- [y]"\n';
    await writeFile(path.join(dir, 'wiki', 'index.md'), (await text()) + own);
    await run(edit(index, '- [[UPS]]: the battery', '- [[UPS]]: the battery\\n- [[Router]]: its ports'));
    assert.equal(await text(), BRAIN['wiki/index.md'].replace(line, `${line}\n- [[UPS]]: the battery\n- [[Router]]: its ports`) + own);
  }
});

test('every tool says that a brain is off or cannot be used, and nothing is created in its place', async () => {
  const off = await project({ 'BRAIN.md': '---\nname: Recipes\ndescription: x\n---\n', 'wiki/Soup.md': 'x\n' });
  const broken = await project({ 'wiki/a.md': 'x\n' });
  const root = await project({ 'src/app.ts': 'x\n' });
  const { run, asked, env } = await withBrain({ root, broken: [broken], off: [off], answer: yes });
  const calls = (name: string): ValidCall[] => [
    { name: 'read_file', args: { path: `brains/${name}/wiki/Soup.md` } },
    { name: 'list_files', args: { path: `brains/${name}` } },
    { name: 'search_code', args: { query: 'x', path: `../brains/${name}/wiki` } },
    write(`brains/${name}/wiki/New.md`, '# New\n'),
    write(`/brains/${name}/wiki/Soup.md`, '# Soup\n'),
    edit(`brains/${name}/wiki/Soup.md`, 'x', 'y'),
    { name: 'delete_file', args: { path: `brains/${name}/wiki/Soup.md` } },
    { name: 'run_command', args: { command: 'git status', folder: `brains/${name}` } },
  ];
  const rest = "That is no terminal command. Don't run anything and don't create a folder for it: tell the user now.";
  const said = {
    recipes: `The brain recipes is switched off, so you can't read or change it. Only the user can switch it on, by typing /brains into this chat, or for one message by writing @recipes in it. ${rest}`,
    [path.basename(broken)]: `The brain ${path.basename(broken)} can't be used right now, so you can't read or change it: it has no BRAIN.md. Only the user can repair it, by typing /brains into this chat and clicking the brain. ${rest}`,
  };
  for (const [name, why] of Object.entries(said)) for (const call of calls(name)) assert.deepEqual(await run(call), error(why, 'not found'), `${call.name} ${name}`);
  assert.deepEqual([asked, isThere(root, 'brains')], [[], false]);

  // also when it is the only one, and when an older version left such a folder in the project
  const stray = await project({ 'brains/Recipes/wiki/Old.md': 'x\n' });
  const brains = new BrainGate(await new BrainReader().read([], [off]), false, new Set());
  const alone = await toolEnv(stray, yes, { brains });
  assert.deepEqual(await alone.run(write('brains/recipes/wiki/New.md', '# New\n')), error(said.recipes, 'not found'));
  assert.match((await alone.run({ name: 'read_file', args: { path: 'brains/Recipes/wiki/Old.md' } })).content, /x$/);
  // with several projects, a path without a folder's name gets another answer otherwise
  const two = await withBrain({ root, off: [off], over: { place: new Place({ pins: [], roots: [root, stray] }) } });
  assert.deepEqual(await two.run(write('brains/recipes/wiki/New.md', '# New\n')), error(said.recipes, 'not found'));
  // the project can hold the folder of the brain itself
  const holds = await project({ 'brains/Recipes/BRAIN.md': '---\nname: Recipes\ndescription: x\n---\n' });
  assert.equal((await (await toolEnv(holds, yes, { brains })).run(write('brains/Recipes/wiki/New.md', '# New\n'))).state, 'done');
  assert.equal(env.denied.length, 0);
});

test('a new file for a brain that is not there is turned away, unless the project has a folder of that name', async () => {
  const root = await project({});
  const { run } = await withBrain({ root, answer: yes });
  const file = write('brains/home-lab/wiki/UPS.md', '# UPS\n');
  assert.deepEqual(await run(file), error('There is no brain called home-lab. The brains are brains/homelab. brains/<name>/wiki/index.md has one line for each page.', 'not found'));
  assert.equal(isThere(root, 'brains'), false);
  assert.equal((await run(write('src/brains/UPS.md', 'x\n'))).state, 'done', 'a folder further down is no brain');

  const own = await project({ 'brains/notes.md': 'x\n' });
  assert.equal((await (await withBrain({ root: own, answer: yes })).run(file)).state, 'done');
  assert.equal(isThere(own, 'brains', 'home-lab', 'wiki', 'UPS.md'), true);
  // without any brain, brains/ is a folder like any other
  const none = new BrainGate(await new BrainReader().read([]), false, new Set());
  const free = await project({});
  assert.equal((await (await toolEnv(free, yes, { brains: none })).run(file)).state, 'done');
});

test('"brains" lists and searches all pages of all brains, and nothing else in their folders', async () => {
  const root = await project({ 'src/app.ts': 'const backups = 1;\n' });
  const { run, asked } = await withBrain({ root });
  const list = async (folder?: string): Promise<string> => (await run({ name: 'list_files', args: { path: folder } })).content;
  const search = async (query: string, where?: string) => (await run({ name: 'search_code', args: { query, path: where } })).content;
  for (const folder of ['brains', '../brains/', 'brains/homelab', 'brains/homelab/']) {
    const content = await list(folder);
    assert.match(content, /^brains\/homelab\/\n/, folder);
    for (const name of ['index.md', 'Backups.md', 'Logins.md']) assert.ok(content.includes(name), `${name} in ${folder}`);
    assert.doesNotMatch(content, /invoice|BRAIN|New disk/);
    // without a word about it, a model tells the user that a page of /learn was never saved
    assert.match(content, /\n {2}inbox\/ \(1 new note, which you can't open until the user has moved it to wiki\/\)$/, folder);
  }
  assert.doesNotMatch(await list('brains/homelab/wiki'), /inbox/);
  assert.doesNotMatch(await list('brains/homelab/wiki/people'), /Backups/);
  assert.doesNotMatch(await list(), /homelab/);

  for (const where of ['brains', 'brains/homelab', 'brains/homelab/wiki']) assert.equal(await search('backups run', where), 'brains/homelab/wiki/Backups.md:3: The backups run at 2:40.', where);
  assert.equal(await search('attic', 'brains/homelab/wiki/Backups.md'), 'brains/homelab/wiki/Backups.md:4: The second copy goes to the attic.');
  assert.equal(await search('cost 120', 'brains'), 'No matches for "cost 120".');
  // a search of the project says that there is more to search
  assert.equal(await search('backups'), 'src/app.ts:1: const backups = 1;');
  assert.equal(await search('attic'), 'No matches for "attic".\n[The user\'s brains weren\'t searched: that takes the path "brains".]');
  assert.deepEqual(asked, []);
});

test('without a project, no path means the brains, and a folder of the project called brains comes first', async () => {
  const alone = await withBrain();
  assert.match((await alone.run({ name: 'list_files', args: {} })).content, /^brains\/homelab\/\n/);
  assert.match((await alone.run({ name: 'search_code', args: { query: 'attic' } })).content, /^brains\/homelab\/wiki\/Backups\.md:4:/);
  assert.deepEqual(alone.asked, []);

  const own = await withBrain({ root: await project({ 'brains/homelab/wiki/index.md': 'of the project\n' }) });
  assert.match((await own.run({ name: 'read_file', args: { path: 'brains/homelab/wiki/index.md' } })).content, /of the project/);
  assert.doesNotMatch((await own.run({ name: 'list_files', args: { path: 'brains' } })).content, /Backups/);
  assert.match((await own.run({ name: 'read_file', args: { path: 'brains/homelab/wiki/Backups.md' } })).content, /2:40/, 'what the project does not have is still found');
});

test('a server outside the network never gets a local note: not read, listed, searched or changed, also not in the focus', async () => {
  for (const isProject of [false, true]) {
    const { run, given } = await withBrain({ outside: true, isProject, answer: (card) => (card.type === 'outside' ? 'once' : 'apply') });
    const at = (rel: string): string => (isProject ? rel : `brains/homelab/${rel}`);
    const note = at('wiki/people/Logins.md');
    const refused = { content: `${note} stays in the user's network, and you run outside it. Do without it, and say so if it matters.`, state: 'rejected', meta: 'stays in your network' };
    assert.deepEqual(await run({ name: 'read_file', args: { path: note } }), refused);
    // a miss would show the closest lines
    assert.deepEqual(await run(edit(note, 'The login for the backup is', 'x')), refused);
    assert.deepEqual(await run({ name: 'write_file', args: { path: note, content: 'x' } }), refused);
    assert.deepEqual(await run({ name: 'delete_file', args: { path: note } }), refused);
    for (const folder of [at(''), at('wiki'), at('wiki/people')]) {
      const { content } = await run({ name: 'list_files', args: { path: folder } });
      assert.doesNotMatch(content, /Logins/, folder);
      assert.match(content, /\n {2}\(notes that stay in the user's network aren't listed\)/, folder);
      assert.doesNotMatch(content, /empty/, folder);
    }
    if (isProject) assert.doesNotMatch((await run({ name: 'list_files', args: { path: 'raw' } })).content, /aren't listed/);
    const found = (await run({ name: 'search_code', args: { query: 'login|backups', regex: true, path: at('wiki') } })).content;
    assert.match(found, /Backups\.md:3:/);
    assert.doesNotMatch(found, /Logins|safe/);
    assert.equal(given.size, 0);
  }
});

test('the index goes to a server outside the network without the lines about local notes, and those lines are never lost', async () => {
  const { run, dir } = await withBrain({ outside: true, isProject: true, answer: () => 'apply' });
  const index = 'wiki/index.md';
  const { content } = await run({ name: 'read_file', args: { path: index } });
  assert.equal(content, `wiki/index.md (lines 1-4 of 4)\n# Index\n\n- [[Backups]]: when they run\n${MASK} (this line stays in the user's network)`);
  assert.equal((await run({ name: 'search_code', args: { query: 'kept' } })).content, 'No matches for "kept".');

  // with the mark in place of the line, and without the line
  for (const text of [content.split('\n').slice(1).join('\n'), '# Index\n\n- [[Backups]]: when they run\n']) {
    const written = await run({ name: 'write_file', args: { path: index, content: `${text}\n- [[New page]]: new\n` } });
    assert.equal(written.content, "Error: Refused: some lines of wiki/index.md stay in the user's network, and a new text for the whole file would lose them. Change the other lines with replace_in_file.");
  }
  assert.equal((await run(edit(index, '- [[Backups]]: when they run', `- [[Backups]]: when they run\n${MASK} (this line stays in the user's network)`))).meta, 'masked');
  const missed = await run(edit(index, '- [[Backups]]: when it runs', 'x'));
  assert.equal(missed.content, "Error: The edit failed in wiki/index.md: The search text wasn't found.\nNothing was changed. Read the file again and copy the search text exactly.", 'without the lines around it');
  assert.equal((await run(edit(index, '- [[Backups]]: when they run', '- [[Backups]]: when they run\n- [[New page]]: new'))).state, 'done');
  assert.equal(await readFile(path.join(dir, index), 'utf8'), '# Index\n\n- [[Backups]]: when they run\n- [[New page]]: new\n- [[Logins]]: where they are kept\n');
});

test('what a model inside the network reads or writes of the local notes is remembered for the chat', async () => {
  const note = 'brains/homelab/wiki/people/Logins.md';
  const known = async (call: ValidCall): Promise<string[]> => {
    const { run, given } = await withBrain({ answer: (card) => (card.type === 'outside' ? 'once' : 'reject') });
    await run(call);
    return [...given];
  };
  assert.deepEqual(await known({ name: 'read_file', args: { path: note } }), [note]);
  assert.deepEqual(await known({ name: 'search_code', args: { query: 'safe', path: 'brains' } }), [note]);
  assert.deepEqual(await known({ name: 'list_files', args: { path: 'brains' } }), ['the names of notes in brains/homelab']);
  assert.deepEqual(await known(edit(note, 'no such line', 'x')), [note]);
  // its text is in the chat, although the user rejected the change
  assert.deepEqual(await known({ name: 'write_file', args: { path: 'brains/homelab/wiki/Doctor.md', content: 'On Monday #private\n' } }), ['brains/homelab/wiki/Doctor.md']);
  assert.deepEqual(await known({ name: 'read_file', args: { path: 'brains/homelab/wiki/Backups.md' } }), []);
  assert.deepEqual(await known({ name: 'search_code', args: { query: 'attic', path: 'brains' } }), []);
});

test('a command that can print local notes asks when the model is outside the network, and the card says why', async () => {
  const policy = { safe: ['git status'], denied: [] };
  const git = (command: string): ValidCall => ({ name: 'run_command', args: { command } });
  const command = git('git status');
  const reasons: string[] = [];
  const answer = (card: Approval): string => {
    if (card.type === 'command') reasons.push(card.reason ?? '');
    return 'reject';
  };
  const auto = { auto: true, policy };
  const about = 'can print notes that stay in your network, and the model runs outside it.';
  const { run } = await withBrain({ outside: true, isProject: true, answer, over: auto });
  await run(command);
  await run(git('git log'));
  assert.deepEqual(reasons.splice(0), [`Needs your OK: it ${about}`, `Needs your OK: "git log" isn't on the list of safe commands. It ${about}`]);

  const elsewhere = await withBrain({ outside: true, root: await project({}), answer, over: auto });
  await elsewhere.run(command);
  const inside = await withBrain({ isProject: true, answer, over: auto });
  await inside.run(command);
  assert.equal(reasons.length, 0, 'both ran by themselves');
  const marks = ['what a command printed in or around brains/homelab'];
  assert.deepEqual([[...elsewhere.given], [...inside.given]], [[], marks]);

  // from another folder, it is enough that a command names the brain or a folder around it
  for (const place of [elsewhere.dir, path.join(elsewhere.dir, 'wiki', 'people', 'Logins.md'), path.dirname(elsewhere.dir)]) {
    await elsewhere.run(git(`git status "${place}"`));
    assert.match(reasons.splice(0).join(), /^Needs your OK: .* is outside the focus\. It can print notes that stay in your network/, place);
  }
  const near = await withBrain({ root: await project({}), answer, over: auto });
  await near.run(git(`git status "${path.relative(near.env.place.main, near.dir)}"`));
  assert.deepEqual([...near.given], marks);
  // a wildcard goes into a link that no word names
  const linked = await withBrain({ root: await project({}), answer, over: auto });
  await symlink(linked.dir, path.join(linked.env.place.main, 'docs'), 'junction');
  await linked.run(git('ls *'));
  assert.deepEqual([...linked.given], marks);
});

// ---------- Git ----------

/** Git for what a test sets up, without the settings of the person who runs it. */
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(tmpdir(), 'automcode-no-such-file') } });

/** A repository with these files in its first commit, in a new folder, or in one of this name there. */
async function repository(files: Record<string, string>, name = ''): Promise<string> {
  const root = path.join(await project(Object.fromEntries(Object.entries(files).map(([f, text]) => [path.join(name, f), text]))), name);
  git(root, 'init', '-q');
  for (const [name, value] of [['user.name', 'Ann'], ['user.email', 'ann@example.com'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git(root, 'config', name, value);
  git(root, 'add', '-Af');
  git(root, 'commit', '-qm', 'first');
  return root;
}

const AUTO: Partial<ToolEnv> = { auto: true, policy: { safe: DEFAULT_SAFE_COMMANDS, denied: DEFAULT_DENIED_COMMANDS } };
const command = (text: string, folder?: string): ValidCall => ({ name: 'run_command', args: { command: text, folder } });

test('in Auto, git says of a file that may hold secrets only that it changed, and shows every other one', async () => {
  // no rule masks these words, so they only stay away when Git doesn't print them
  const secret = ['.env', 'deploy/.ENV.prod', 'server/.kube/config', 'login.ppk'];
  const open = ['.env.example', 'kube/config', 'app.ts'];
  const text = (n: number): Record<string, string> => Object.fromEntries([...secret.map((f) => [f, `note: walrus ${n}\n`]), ...open.map((f) => [f, `note: ${f} ${n}\n`])]);
  const root = await repository({ ...text(1), ...Object.fromEntries(['old', 'new'].flatMap((dir, i) => Object.entries(text(i)).map(([f, t]) => [`${dir}/${f}`, t]))) });
  const change = (n: number) => Promise.all(Object.entries(text(n)).map(([f, t]) => writeFile(path.join(root, f), t)));
  await change(2);
  git(root, 'commit', '-qam', 'second');
  await change(3);
  git(root, 'add', '-A');
  await change(4);

  // a home folder with letters that a shell or Git could take for something else
  const home = path.join(await project({}), "Zoë's own $HOME");
  const { run, asked } = await toolEnv(root, () => 'reject', { ...AUTO, home });
  const reads = ['git diff', 'git diff HEAD~1', 'git diff --cached', 'git diff --word-diff=color', 'git show', 'git log -p', 'git log --patch -1', 'git status -vv', 'git diff --no-index old new'];
  const results = await Promise.all(reads.map((c) => run(command(c))));
  results.forEach(({ content, state }, i) => {
    assert.equal(state, 'done', `${reads[i]}: ${content}`);
    assert.doesNotMatch(content, /walrus/, reads[i]);
    for (const f of open) assert.match(content, new RegExp(`note: .*${f} `), `${reads[i]} shows ${f}`);
    assert.match(content, /\n\[A file that may hold secrets counts as binary here\. read_file asks the user before it shows one\.\]$/, reads[i]);
  });
  const others = await Promise.all(['git diff app.ts', 'git diff --stat app.ts', 'git diff --numstat app.ts', 'git diff --stat', 'git diff --numstat', 'git show --stat', 'git log --stat -1'].map((c) => run(command(c))));
  assert.deepEqual(others.map(({ content }) => /counts as binary/.test(content)), [false, false, false, true, true, true, true]);
  assert.deepEqual(asked, []);

  // the same after an OK, unless the command says that it shows them
  const manual = await toolEnv(root, () => 'run', { home });
  for (const c of ['git diff', 'git --no-pager diff', 'git -C . diff']) assert.doesNotMatch((await manual.run(command(c))).content, /walrus/, c);
  assert.match((await manual.run(command('git diff -a'))).content, /walrus 4/);
  assert.equal(manual.asked.length, 4);
});

test("in Auto, a line with an entry of the user's own runs like that entry alone, and with a command of Git it asks", async () => {
  const root = await repository({ 'show.js': "for (const name of ['GIT_CONFIG_PARAMETERS', 'NoDefaultCurrentDirectoryInExePath']) console.log(name, process.env[name]);\n", '.env': 'note: walrus 1\n' });
  await writeFile(path.join(root, '.env'), 'note: walrus 2\n');
  const reasons: string[] = [];
  const { run, asked } = await toolEnv(root, (card) => (card.type === 'command' && reasons.push(card.reason), 'reject'), { auto: true, policy: { safe: [...DEFAULT_SAFE_COMMANDS, 'node show.js'], denied: DEFAULT_DENIED_COMMANDS } });
  const lines = async (c: string): Promise<string[]> => (await run(command(c))).content.split(/\s*\n/);
  const alone = await lines('node show.js');
  assert.equal(alone[1], 'GIT_CONFIG_PARAMETERS undefined');
  assert.deepEqual(await lines(`node show.js 2>&1 | ${process.platform === 'win32' ? 'Select-Object -Last' : 'tail -n'} 2`), alone, 'in the same environment');
  assert.deepEqual(await lines('node show.js 2>&1; node show.js 2>&1'), [...alone, ...alone.slice(1)]);
  assert.deepEqual(await lines(`cd "${root}" && node show.js`), alone, 'PowerShell 5.1 has no &&, but this cd changes nothing');
  // such a path can fill the title of the row, and then the opened row says what ran
  const folder = 'a'.repeat(80);
  await mkdir(path.join(root, folder));
  const { details } = await run(command(`cd "${path.join(root, folder)}"; node --version`, folder));
  assert.match(details ?? '', /^node --version\n\n── Output ──\nv\d/);
  assert.doesNotMatch((await run(command('cd . ; node --version'))).details ?? '', /node/, 'here the title has all of it');
  assert.deepEqual(asked, []);
  for (const c of ['node show.js; git diff', 'git diff; node show.js', 'echo x | node show.js', 'node show.js | node other.js']) {
    const { content, meta } = await run(command(c));
    assert.equal(meta, 'not run', c);
    assert.doesNotMatch(content, /walrus/, c);
  }
  assert.equal(asked.length, 4);
  assert.match(reasons[3], /^Needs your OK: in a line like this, only commands that just read run without it, and node\b.* isn't one\.$/);
});

test('in Auto, git asks when a word stands for a file without its name: the ID of what is in it, a tag on that, or a folder', async () => {
  const root = await repository({ '.env': 'note: walrus 1\n', 'server/.kube/config': 'note: walrus 1\n', 'server/.kube/cache/a.txt': 'one\n', 'src/b.ts': 'one\n', 'app.ts': 'one\n' });
  await Promise.all(['.env', 'server/.kube/config'].map((f) => writeFile(path.join(root, f), 'note: walrus 2\n')));
  await writeFile(path.join(root, 'app.ts'), 'two\n');
  git(root, 'commit', '-qam', 'second');
  const id = (what: string): string => git(root, 'rev-parse', what).trim();
  const short = (what: string): string => id(what).slice(0, 9);
  git(root, 'tag', 'light', id('HEAD:.env'));
  git(root, 'tag', '-a', '-m', 'x', 'note', id('HEAD:.env'));
  git(root, 'tag', 'v1.0', 'HEAD~1');
  git(root, 'tag', '-a', '-m', 'x', 'v2.0', 'HEAD');
  const env = short('HEAD:.env');
  const shows = [
    `git show ${env}`, `git show ${id('HEAD:.env')}`, `git show ${env.toUpperCase()}`, 'git show light', 'git show refs/tags/note', `git show v1.0-1-g${env}`, `git show HEAD ${env}`, `git show ^${env} --no-walk`,
    `git show ${env}..${short('HEAD:app.ts')} --no-walk`, `git show --default ${env}`, `git show --default -x-1-g${env}`, `git show --decorate-refs -- ${env}`, `git show -S -n ${env}`, `git diff ${env} ${short('HEAD:app.ts')}`, `git diff ${env} app.ts`, 'git diff light..note',
    `git diff ${short('HEAD~1:server/.kube')} ${short('HEAD:server/.kube')}`, `git diff HEAD~1:server/.kube HEAD:server/.kube`, `git show ${short('HEAD:server/.kube')}:config`, 'git show --all', 'git show --tags', 'git show --indexed-objects',
    // there, a name with a \ or a .. in it doesn't fit the list of names that Git has
    ...(process.platform === 'win32' ? ['git diff --no-index server\\.kube src', 'git diff --no-index server/.kube app.ts/.', 'git diff --no-index server/.kube/cache app.ts/x/..'] : []),
  ];
  const reasons: string[] = [];
  const { run, asked } = await toolEnv(root, (card) => (card.type === 'command' && reasons.push(card.reason), 'reject'), AUTO);
  // to show that each of them is worth a question, they run in the environment that hides files by their name
  const hiding = await onlyReading(await project({}));
  for (const c of shows) {
    assert.match(spawnSync('git', c.split(' ').slice(1), { cwd: root, encoding: 'utf8', env: hiding }).stdout, /walrus/, `Git shows it: ${c}`);
    assert.equal((await run(command(c))).meta, 'not run', c);
    assert.match(reasons.pop() ?? '', /^Needs your OK: (?:\S+ (?:can show a file without its name, and it may be one with secrets|may contain secrets)|for \S+, git diff can take another file)\.$/, c);
  }
  // in quotes, a { behind an @ is part of a name. For an entry that isn't there, Git ends without an answer
  assert.equal((await run(command(`git show --grep "HEAD@{999}" ${env}`))).meta, 'not run');
  assert.match(reasons.pop() ?? '', /^Needs your OK: Git didn't say what HEAD@\{999\} stands for/);
  assert.equal(asked.splice(0).length, shows.length + 1);

  const first = short('HEAD~1');
  for (const c of [
    'git show', 'git show HEAD~1', `git show ${first}`, `git show ${id('HEAD~1')}`, 'git show v1.0', 'git show v2.0', 'git diff v1.0 v2.0', 'git show --stat HEAD~0 -- app.ts', 'git show HEAD:app.ts', `git show ${first}:app.ts`, 'git show -s --format="%h: %s" HEAD',
    'git diff', 'git diff HEAD~1', `git diff ${first}..HEAD`, 'git diff v1.0...HEAD', 'git diff ..HEAD~1', 'git diff app.ts', 'git diff HEAD~1 HEAD -- app.ts server', 'git diff HEAD~1:server HEAD:server', 'git diff --no-index app.ts app.ts', `git log -p ${env}`, 'git log -n 1000 --all',
    // behind a --, a file can have the name of an ID. And with an empty folder, all is new
    `git diff --stat HEAD~1 -- ${env}`, `git show HEAD -- ${env}`, 'git diff 4b825dc642cb6eb9a060e54bf8d69288fbee4904 HEAD',
  ]) {
    const r = await run(command(c));
    assert.match(r.meta ?? '', /^exit [01]$/, `${c}: ${r.content}`);
    assert.doesNotMatch(r.content, /walrus/, c);
  }
  assert.deepEqual(asked, []);

  // outside a repository there is nothing to show
  const words = (c: string): string[] => c.split(' ');
  const none = await project({});
  for (const c of ['git show HEAD', `git show ${id('HEAD:.env')}`, 'git diff --no-index a b']) assert.equal(namelessContent(words(c), none), undefined, c);
  // a folder that isn't there yet, as the one of a chat before its first script, counts like the one above it
  assert.equal(namelessContent(words('git show HEAD'), path.join(none, 'new', 'chat')), undefined);
  assert.match(namelessContent(words(`git show ${env}`), path.join(root, 'new')) ?? '', /can show a file/);
  // what follows a colon is a path. And a server could still have what a whole ID stands for
  assert.equal(namelessContent(words(`git show HEAD:${env}`), root), undefined);
  assert.match(namelessContent(words(`git show HEAD ${'12345'.repeat(8)}`), root) ?? '', /^(?:12345){8} can show/);
  // an older Git goes only by the end of such a word
  for (const c of ['x-1-g', 'x..-g', ':-g', 'HEAD:x-g', '^-g']) assert.match(namelessContent(words(`git show ${c}${env}`), root) ?? '', new RegExp(`${env} can show`), c);
  // and without an answer nobody knows. Git can also give up halfway: there is no such old entry, or a commit is damaged
  const damaged = await repository({ '.env': 'note: walrus\n' });
  git(damaged, 'tag', 'light', 'HEAD:.env');
  const commit = path.join(damaged, '.git', 'objects', git(damaged, 'rev-parse', 'HEAD').trim().replace(/^../, '$&/'));
  await chmod(commit, 0o600);
  await writeFile(commit, 'junk');
  for (const [c, where] of [['git --no-such-option show HEAD', root], [`git show --grep HEAD@{999} ${env}`, root], ['git show --grep HEAD light', damaged]] as const) {
    assert.match(namelessContent(words(c), where) ?? '', /^Git didn't say what HEAD\S* stands for, and it may be a file with secrets\.$/, c);
  }
  const PATH = process.env.PATH;
  process.env.PATH = '';
  try {
    assert.match(namelessContent(words('git show HEAD'), root) ?? '', /^Git didn't say what HEAD stands for/);
    for (const c of ['git log HEAD', 'git status', 'git show', 'git diff --stat', 'node HEAD']) assert.equal(namelessContent(words(c), root), undefined, `${c} needs no answer`);
  } finally {
    process.env.PATH = PATH;
  }

  // in a folder outside the workspace every command asks, and Git doesn't start before the answer
  const site = await repository({ '.env': 'x\n' });
  const away = await toolEnv(root, (card) => (card.type === 'command' && reasons.push(card.reason), 'reject'), { ...AUTO, focus: await Focus.create([root, site]) });
  await away.run(command(`git show ${git(site, 'rev-parse', 'HEAD:.env').trim()}`, site));
  assert.deepEqual(reasons, ['Needs your OK: the folder is outside the workspace.']);
  await away.run(command('git status; git log -1', site));
  assert.equal(reasons.length, 2, 'also several that only read');
});

test('in a repository that is .docker itself, and in a submodule, Git does not see that config.json is .docker/config.json, so it asks', async () => {
  const own = await repository({ 'config.json': 'note: walrus 1\n', 'cache/a.txt': 'one\n' }, '.docker');
  await writeFile(path.join(own, 'config.json'), 'note: walrus 2\n');
  git(own, 'commit', '-qam', 'second');
  await writeFile(path.join(own, 'config.json'), 'note: walrus 3\n');
  git(own, 'stash', '-q');
  const root = await repository({ 'a.txt': 'one\n' });
  git(root, 'clone', '-q', own, '.docker');
  for (const at of ['HEAD~1', 'HEAD']) {
    git(root, 'update-index', '--add', '--cacheinfo', `160000,${git(own, 'rev-parse', at).trim()},.docker`);
    git(root, 'commit', '-qm', at);
  }
  const hiding = await onlyReading(await project({}));
  const shown = (cwd: string, c: string): string => execFileSync('git', c.split(' ').slice(1), { cwd, encoding: 'utf8', env: hiding });
  const itself = /^Needs your OK: \.docker is a repository of its own, and what Git shows of it may contain secrets\.$/;
  for (const [folder, c, why] of [
    [own, 'git show', itself], [path.join(own, 'cache'), 'git log -p', itself], [own, 'git reflog -p', itself], [own, 'git stash list -p', itself], [own, 'git stash show -p', itself],
    [root, 'git diff HEAD~1 HEAD --submodule=diff', /--submodule=diff also shows/],
  ] as const) {
    assert.match(shown(folder, c), /walrus/, `Git shows it: ${c}`);
    const { run, asked } = await toolEnv(folder, (card) => (assert.match(card.type === 'command' ? card.reason : '', why), 'reject'), AUTO);
    await run(command(c));
    assert.deepEqual(asked, ['command'], c);
  }
  // a setting that asks for the same doesn't count
  git(root, 'config', 'diff.submodule', 'diff');
  assert.match(git(root, 'diff', 'HEAD~1', 'HEAD'), /walrus/);
  assert.doesNotMatch(shown(root, 'git diff HEAD~1 HEAD'), /walrus/);
});

test('a Git that gives no answer is left alone for a while, so a script with many lines for it waits only once', async () => {
  const root = await repository({ 'a.txt': 'one\n' });
  const broken = await project({ 'git.exe': '', git: '' });
  const ask = (): string | undefined => namelessContent(['git', 'show', 'HEAD'], root);
  const { PATH } = process.env;
  const { now } = Date;
  // a minute ago, so that the pause is over for the tests behind this one
  Date.now = () => now() - 60_000;
  try {
    process.env.PATH = broken;
    assert.match(ask() ?? '', /^Git didn't say what HEAD stands for/);
    process.env.PATH = PATH;
    assert.match(ask() ?? '', /^Git didn't say what HEAD stands for/, 'it would know by now');
  } finally {
    Date.now = now;
    process.env.PATH = PATH;
  }
  assert.equal(ask(), undefined, 'later it is asked again');
});

test('a command that names a server that is off asks, and nothing stops for a look at it', async (t) => {
  const off = process.platform === 'win32' ? '\\\\127.0.0.2\\notes\\' : '/off/notes/';
  beforeFiles(t, (p) => {
    if (p.startsWith(off)) throw failure('EHOSTUNREACH');
  });
  const root = await project({ 'a.txt': 'x\n' });
  const reasons: string[] = [];
  const answer = (card: Approval): string => (card.type === 'command' && reasons.push(card.reason), 'reject');
  const { run } = await withBrain({ root, broken: [`${off}homelab`], outside: true, answer, over: AUTO });
  const looks = looksAtOnce(t);
  const notes = "can't be reached. It can print notes that stay in your network, and the model runs outside it.";
  for (const [text, place, why] of [
    ['git diff --no-index a.txt', 'homelab', notes],
    ['git -C', 'homelab', notes],
    ['ls', '*', notes],
    ['git status', 'work', "can't be reached."],
  ]) {
    assert.equal((await run(command(`${text} ${off}${place}`))).meta, 'not run', text);
    assert.equal(reasons.pop(), `Needs your OK: ${off}${place} ${why}`);
  }
  assert.ok(looks.length > 0);
  assert.deepEqual(looks.filter((p) => p.startsWith(off)), []);
  // also after an OK. Git ends at once, because it doesn't know the option
  const { run: approved } = await withBrain({ root, answer: () => 'run', over: AUTO });
  assert.equal((await approved(command(`git --no-such-option -C ${off}homelab status`))).meta, 'exit 129');
  // a folder there in the focus stops no command that doesn't name it
  const pinned = await withBrain({ root, answer, over: { ...AUTO, focus: await Focus.create([root, `${off}work`]) } });
  assert.equal((await pinned.run(command('node --version'))).meta, 'exit 0');
  assert.deepEqual(looks.filter((p) => p.startsWith(off)), []);
});

test('a Diag script that names a server or a drive that is off asks, and nothing stops for a look at it', async (t) => {
  const windows = process.platform === 'win32';
  // a drive can stand for a folder on a server, as every folder can on macOS and Linux
  const [off, drive] = windows ? ['\\\\127.0.0.3\\notes\\', 'Q:\\'] : ['/off/notes/', '/away/'];
  beforeFiles(t, (p) => {
    if (p.startsWith(off) || p.startsWith(drive)) throw failure('EHOSTUNREACH');
  });
  const root = await project({ 'a.txt': 'x\n' });
  const cards: Extract<Approval, { type: 'script' }>[] = [];
  const over = { ...AUTO, readOnly: true, scratch: new ChatFolder(await project({})) };
  const { run } = await toolEnv(root, (card) => (card.type === 'script' && cards.push(card), 'reject'), over);
  const looks = looksAtOnce(t);
  const scripts = [`git -C ${off}homelab log -3`, `git -C "${off}homelab" status; git status`, `git --git-dir=${off}homelab/.git log`];
  const named = windows ? ['Get-ChildItem -Path:Q:\\data | Select-Object Name', 'Test-Path "Q:"', "Get-Content 'Q:\\my data\\a.txt' -Tail 5"] : ['ls /away/data | head', "cat '/away/my data/a.txt'", 'du -sh --exclude=/away/data .'];
  for (const script of [...scripts, ...named]) {
    assert.equal((await run({ name: 'run_diag_script', args: { purpose: 'Look', script } })).meta, 'not run', script);
    const card = cards.pop();
    if (named.includes(script)) assert.match(card?.problem ?? '', windows ? /^Q:\\ can't be reached\.$/ : /^\/away\/.* can't be reached\.$/, script);
    else assert.ok(card?.problem || card?.unknown.length, script);
  }
  await run({ name: 'run_diag_script', args: { purpose: 'Look', script: windows ? 'Get-Content a.txt' : 'cat a.txt' } });
  assert.ok(looks.length > 0);
  assert.deepEqual(looks.filter((p) => p.startsWith(off) || p.startsWith(drive)), []);
});

test("in Diag, a command on the user's own list of what always asks doesn't run alone, and brings a card in a script", async () => {
  const root = await repository({ 'a.txt': 'x\n' });
  const cards: string[][] = [];
  const policy = { safe: [], denied: [...DEFAULT_DENIED_COMMANDS, 'git log'] };
  const over = { ...AUTO, policy, readOnly: true, scratch: new ChatFolder(await project({})) };
  const { run } = await toolEnv(root, (card) => (card.type === 'script' && cards.push([...card.unknown]), 'reject'), over);
  const script = (text: string): ValidCall => ({ name: 'run_diag_script', args: { purpose: 'Look', script: text } });
  for (const call of [command('git status'), script('git status; git branch')]) assert.match((await run(call)).meta ?? '', /^exit/);
  assert.match((await run(command('git log -1'))).content, /isn't allowed: "git log" always asks\. For a check that only reads, use run_diag_script\.$/);
  assert.deepEqual(cards, []);
  assert.equal((await run(script('git log -1'))).meta, 'not run');
  assert.deepEqual(cards, [['git log -1 ("git log" always asks)']]);
});

test('a clone that is not complete fetches nothing before the OK', async () => {
  const from = await repository({ '.env': 'note: walrus\n', 'app.ts': 'one\n' });
  const id = git(from, 'rev-parse', 'HEAD:.env').trim();
  git(from, 'rm', '-q', '.env');
  git(from, 'commit', '-qm', 'second');
  for (const name of ['uploadpack.allowFilter', 'uploadpack.allowAnySHA1InWant']) git(from, 'config', name, 'true');
  const root = path.join(await project({}), 'clone');
  git(path.dirname(root), 'clone', '-q', '--filter=blob:none', pathToFileURL(from).href, root);
  const missing = (): boolean => git(root, 'rev-list', '--objects', '--all', '--missing=print').includes(`?${id}`);
  assert.equal(missing(), true, 'the clone came without it');
  for (const c of [`git show ${id}`, `git diff ${id} app.ts`, `git show HEAD ${id}`]) {
    assert.match(namelessContent(c.split(' '), root) ?? '', new RegExp(`${id} (?:stands for|can show a file)`), c);
    assert.equal(missing(), true, `${c}: asking fetched it`);
  }
  assert.equal(namelessContent(['git', 'show', 'HEAD~1'], root), undefined);
  assert.match(git(root, 'show', id), /walrus/, 'the command itself would fetch and show it');
  assert.equal(missing(), false);
});

test('a command that only reads starts no hook of the repository, and one that the user approves does', async () => {
  const hook = '#!/bin/sh\necho ran >> ran.txt\n';
  const root = await repository({ 'a.txt': 'one\n', 'hooks/post-index-change': hook, 'hooks/pre-commit': hook });
  await Promise.all(['post-index-change', 'pre-commit'].map((f) => chmod(path.join(root, 'hooks', f), 0o755)));
  git(root, 'config', 'core.hooksPath', 'hooks');
  /** Whether the hook ran. Git calls it when it writes its index anew, and that is when a file has another time. */
  const ran = async (what: () => unknown): Promise<boolean> => {
    await rm(path.join(root, 'ran.txt'), { force: true });
    await utimes(path.join(root, 'a.txt'), new Date(), new Date(Date.now() - 100_000 * Math.random()));
    await what();
    return existsSync(path.join(root, 'ran.txt'));
  };
  assert.equal(await ran(() => git(root, 'status')), true, 'Git by itself runs it');
  const { run, asked } = await toolEnv(root, () => 'run', AUTO);
  for (const c of ['git status', 'git diff']) assert.equal(await ran(() => run(command(c))), false, c);
  assert.deepEqual(asked, []);
  await writeFile(path.join(root, 'a.txt'), 'two\n');
  assert.equal(await ran(() => run(command('git commit -am second'))), true);
  assert.deepEqual(asked, ['command']);
});

test('the other commands of Git that only read show nothing of a file with secrets either', async () => {
  const root = await repository({ '.env': 'note: walrus 1\n', 'app.ts': 'one\n' });
  const change = (n: number) => Promise.all([writeFile(path.join(root, '.env'), `note: walrus ${n}\n`), writeFile(path.join(root, 'app.ts'), `line ${n}\n`)]);
  await change(2);
  git(root, 'commit', '-qam', 'second');
  await change(3);
  git(root, 'stash', '-q');
  await change(4);
  // a tag on what is in the file, whose text a format could print
  git(root, 'tag', 'light', git(root, 'rev-parse', 'HEAD:.env').trim());
  git(root, 'tag', '-a', '-m', 'on a file', 'note', 'light');
  const { run, asked } = await toolEnv(root, () => 'reject', AUTO);
  const shows: [command: string, text: RegExp][] = [
    ['git stash list', /stash@\{0\}: WIP on/], ['git stash show', /app\.ts/], ['git stash show -p', /\+line 3/], ['git stash list -p', /\+line 3/], ['git reflog', /commit: second/], ['git reflog -p', /\+line 2/], ['git status -s; git log -p', /M app\.ts[\s\S]*\+line 2/],
    ['git blame app.ts', /\bline 4/], ['git blame -L 1,1 HEAD~1 -- app.ts', /\bone/], ['git branch -avv', /second/], ['git branch --show-current', /\w/], ['git branch -a --merged HEAD', /\* \w/], ['git branch -a new', /fatal/], ['git branch -r new', /fatal/], ['git tag -n1', /note\s+on a file/], ['git tag "--format=%(refname:short) %(contents)"', /note on a file/],
    ['git for-each-ref', /refs\/tags\/light/], ['git shortlog -sn HEAD', /2\s+Ann/], ['git describe --all', /heads/], ['git rev-list --objects --all', /\.env/], ['git ls-files -s', /\.env/], ['git check-ignore -v app.ts', /exit code|Exit code 1/i], ['git config user.name', /Ann/], ['git remote -v', /no output/],
  ];
  const results = await Promise.all(shows.map(([c]) => run(command(c))));
  results.forEach(({ content }, i) => {
    assert.match(content, shows[i][1], shows[i][0]);
    assert.doesNotMatch(content, /walrus/, shows[i][0]);
  });
  assert.deepEqual(asked, []);
  assert.equal(git(root, 'branch', '--list', 'new'), '', 'behind -a and -r, Git makes no branch');
  // these would print it
  for (const c of ['git tag "--format=%(raw)" --points-at light', 'git for-each-ref "--format=%(raw)" refs/tags/light', 'git blame .env', 'git cat-file -p light', 'git grep walrus', 'git archive HEAD']) assert.equal((await run(command(c))).meta, 'not run', c);
});

test('Git shows all of its repository, so its commands ask when notes that stay in the network lie next to the open folder', async () => {
  const notes = Object.fromEntries(Object.entries(BRAIN).map(([f, text]) => [`notes/${f}`, text]));
  const root = await repository({ ...notes, 'app/a.ts': 'const a = 1;\n' });
  await writeFile(path.join(root, 'notes', 'wiki', 'people', 'Logins.md'), '#private\nwalrus\n');
  const [dir, app] = ['notes', 'app'].map((d) => path.join(root, d));
  const said: string[] = [];
  const answer = (card: Approval): string => {
    said.push(card.type === 'command' ? card.reason ?? '' : card.type === 'script' ? card.unknown.join() : card.type);
    return 'reject';
  };
  const here = { dir, root: app, answer };
  const near = await withBrain({ ...here, outside: true, over: AUTO });
  for (const c of ['git diff', 'git show', 'git log -3 -p', 'git status', 'git status; git diff']) {
    assert.equal((await near.run(command(c))).meta, 'not run', c);
    assert.match(said.splice(0).join(), /can print notes that stay in your network, and the model runs outside it\.$/, c);
  }
  assert.match((await near.run(command('ls'))).content, /a\.ts/, 'other commands show only their own folder');
  // in Diag too, also when it goes the way of a script
  const diag = await withBrain({ ...here, outside: true, over: { ...AUTO, readOnly: true, scratch: new ChatFolder(await project({})) } });
  for (const c of ['git log -1', 'git log -1; git status']) {
    assert.equal((await diag.run(command(c))).meta, 'not run', c);
    assert.match(said.splice(0).join(), /notes (?:there|that) stay in your network/, c);
  }
  // a model inside may have them, and that is noted
  const inside = await withBrain({ ...here, over: AUTO });
  assert.match((await inside.run(command('git diff'))).content, /walrus/);
  assert.deepEqual([...inside.given], ['what a command printed in or around brains/homelab']);
  // in a repository of its own, Git sees nothing of them
  git(app, 'init', '-q');
  assert.equal((await near.run(command('git status'))).state, 'done');
  assert.deepEqual(said, []);
  assert.deepEqual(workingTrees(path.resolve('/no-such-folder/app')), [], 'without any, the whole drive is none');
});

test('the working trees of a repository have the same commits, so Git asks in each of them when such notes lie in one', async () => {
  const notes = Object.fromEntries(Object.entries(BRAIN).map(([f, text]) => [`notes/${f}`, text]));
  const shop = await repository({ ...notes, 'app/a.ts': 'const a = 1;\n' });
  const around = await project({});
  git(around, 'clone', '-q', '--bare', shop, 'bare.git');
  const add = (repo: string, name: string): string => (git(repo, 'worktree', 'add', '-q', path.join(around, name)), path.join(around, name));
  const [fix, docs] = ['fix', 'docs'].map((name) => add(shop, name));
  const [one, two] = ['one', 'two'].map((name) => add(path.join(around, 'bare.git'), name));
  const asks = async (brain: string, root: string): Promise<boolean> => {
    const { run } = await withBrain({ dir: path.join(brain, 'notes'), root, outside: true, answer: () => 'reject', over: AUTO });
    return (await run(command('git log -1'))).meta === 'not run';
  };
  for (const [brain, root] of [[shop, fix], [shop, path.join(docs, 'app')], [fix, shop], [fix, docs], [one, two]]) assert.equal(await asks(brain, root), true, `${brain} ${root}`);
  assert.equal(await asks(one, shop), false, 'another repository');
  // an old Git, such as 2.20 on Windows, looks above the link
  await symlink(await project({ 'a.ts': '' }), path.join(shop, 'link'), 'junction');
  assert.equal(await asks(shop, path.join(shop, 'link')), true);
  // one that somebody has deleted stays on Git's list
  await rm(docs, { recursive: true, force: true });
  assert.equal(await asks(shop, fix), true);
});

test('the working trees of a repository are found from each of them, also with short paths between them, and a submodule stands alone', async () => {
  const root = await project({
    'shop/.git/worktrees/fix/gitdir': '../../../../fix/.git\n',
    'shop/a.ts': '',
    'shop/lib/.git': 'gitdir: ../.git/modules/lib\n',
    'fix/.git': 'gitdir: ../shop/.git/worktrees/fix\n',
    'fix/src/a.ts': '',
  });
  const trees = (dir: string): string[] => [...new Set(workingTrees(path.join(root, dir)).map((d) => path.relative(root, d)))].sort();
  for (const dir of ['shop', 'fix', 'fix/src']) assert.deepEqual(trees(dir), ['fix', 'shop'], dir);
  assert.deepEqual(trees('shop/lib'), [path.join('shop', 'lib')]);
  assert.deepEqual(trees('.'), []);
});

test('a command that names the transcript of a chat with private notes asks when the model is outside, also without a brain near it', async () => {
  const notes = ['brains/homelab/wiki/people/Logins.md'];
  const root = await repository({ 'a.ts': 'const a = 1;\n', 'docs/chat.md': ['# A chat', '', ...heldLine(notes), 'The walrus is safe.', ''].join('\n'), 'docs/other.md': '# Another chat\n' });
  const said: string[] = [];
  const answer = (card: Approval): string => {
    said.push(card.type === 'command' ? card.reason ?? '' : card.type === 'script' ? card.unknown.join() : card.type);
    return 'reject';
  };
  const show = process.platform === 'win32' ? 'Get-Content' : 'cat';
  const windows = process.platform === 'win32' ? ['Get-Content -Path:docs/chat.md', 'type -LiteralPath:docs/chat.md -Raw'] : [];
  const commands = [`${show} docs/chat.md`, 'git diff --no-index a.ts docs/chat.md', `git status; ${show} docs/chat.md`, ...windows];
  const outside = await withBrain({ root, outside: true, answer, over: AUTO });
  for (const c of commands) {
    assert.equal((await outside.run(command(c))).meta, 'not run', c);
    assert.match(said.splice(0).join(), /can print notes that stay in your network, and the model runs outside it\.$/, c);
  }
  assert.match((await outside.run(command(`${show} docs/other.md`))).content, /Another chat/);
  const diag = await withBrain({ root, outside: true, answer, over: { ...AUTO, readOnly: true, scratch: new ChatFolder(await project({})) } });
  assert.match((await diag.run(command(commands[2]))).content, /isn't allowed: .*notes there stay in your network/);
  assert.equal((await diag.run({ name: 'run_diag_script', args: { purpose: 'Look', script: `${show} '${path.join(root, 'docs', 'chat.md')}'` } })).meta, 'not run');
  assert.match(said.splice(0).join(), /notes there stay in your network/);
  // a model inside may have them, and from then on the chat does
  const inside = await withBrain({ root, answer, over: AUTO });
  assert.match((await inside.run(command(commands[0]))).content, /The walrus is safe/);
  assert.deepEqual([[...inside.given], said], [notes, []]);
});

test('a line with many wildcards in a folder with many links is read in no time', async () => {
  const root = await project({ 'away/a.txt': 'x\n' });
  await mkdir(path.join(root, 'links'));
  await Promise.all(Array.from({ length: 150 }, (_, i) => symlink(path.join(root, 'away'), path.join(root, 'links', `l${i}`), 'junction')));
  const { run, asked } = await toolEnv(root, () => 'reject', AUTO);
  await takesNoTime(() => run(command(`ls ${'links/* '.repeat(150)}; whoami x`)), 1500);
  assert.deepEqual(asked, ['command']);
});

test('no program of the project runs in place of a real one: a folder of PATH such as ./tools is left out', async () => {
  const name = process.platform === 'win32' ? 'git.cmd' : 'git';
  const root = await project({ [`tools/${name}`]: process.platform === 'win32' ? '@echo not the real one' : '#!/bin/sh\necho not the real one\n' });
  await chmod(path.join(root, 'tools', name), 0o755);
  const { run, asked } = await toolEnv(root, () => 'run', AUTO);
  const PATH = process.env.PATH;
  process.env.PATH = ['tools', './tools', PATH].join(path.delimiter);
  try {
    assert.match((await run(command('git --version'))).content, /git version \d/);
    assert.deepEqual(asked, []);
    // what the user approves gets the PATH as it is
    assert.match((await run(command('git no-such-command'))).content, /not the real one/);
    if (process.platform === 'win32') {
      // pyenv has a batch file for python, and cmd.exe looks for what that calls in the working folder first
      const pyenv = await project({ 'python.bat': '@call helper', 'helper.bat': '@echo the helper of pyenv' });
      await writeFile(path.join(root, 'helper.bat'), '@echo not the real one');
      process.env.PATH = [pyenv, PATH].join(path.delimiter);
      delete process.env.NoDefaultCurrentDirectoryInExePath; // where this is set already, the test would see nothing
      assert.match((await run(command('python --version'))).content, /the helper of pyenv/);
    }
  } finally {
    process.env.PATH = PATH;
  }
  assert.deepEqual(asked, ['command']);
  // Windows has the name of this variable in more ways than one
  const folders = (env: NodeJS.ProcessEnv): Promise<string | undefined> => onlyReading(root, env).then((e) => e.PATH);
  const real = path.dirname(process.execPath);
  for (const key of ['PATH', 'Path', 'path']) assert.equal(await folders({ [key]: ['bin', real, '', '.'].join(path.delimiter) }), real, key);
  assert.equal(await folders({}), undefined);
});

test('what git hands on in its own variable stays, and AutomCode adds to it', async () => {
  const root = await project({});
  const home = path.join(root, 'home');
  const env = await onlyReading(home, { ...process.env, GIT_CONFIG_PARAMETERS: "'user.name=Bea'" });
  const value = (name: string): string => execFileSync('git', ['config', name], { cwd: root, encoding: 'utf8', env }).trim();
  const list = value('core.attributesFile');
  assert.deepEqual([value('user.name'), value('core.hooksPath')], ['Bea', list]);
  assert.match(await readFile(list, 'utf8'), /^\.\[eE\]\[nN\]\[vV\]\* -diff\n/);
  // the list of an older AutomCode is replaced
  await writeFile(list, 'old');
  await onlyReading(home);
  assert.notEqual(await readFile(list, 'utf8'), 'old');
});

test('in Auto, several commands that only read run as one without a card, and one with a syntax error goes back to the model', async () => {
  const windows = process.platform === 'win32';
  const root = await project({ 'a.txt': 'one\ntwo\n', 'b.txt': 'three\n', '.env': 'note: walrus\n' });
  const reasons: string[] = [];
  const answer = (card: Approval): string => (card.type === 'command' && reasons.push(card.reason), 'reject');
  const { run, env } = await toolEnv(root, answer, AUTO);
  const runs: [command: string, text: RegExp][] = windows
    ? [['cat a.txt; pwd', /one\ntwo[\s\S]*automcode-tools-/], ['Get-ChildItem -Name | Sort-Object', /a\.txt\nb\.txt/], ['Test-Path a.txt', /True/], ['Get-Content a.txt | Select-String two', /two/], ['git --version; node --version', /git version[\s\S]*v\d+\./], ['Get-ChildItem *.txt | Measure-Object', /Count\s*: 2/]]
    : [['cat a.txt && pwd', /one\ntwo\n.*automcode-tools-/], ['ls | sort -r', /b\.txt\na\.txt/], ['cat a.txt b.txt 2>/dev/null | wc -l', /\b3\b/], ['grep -n "t[hw]" a.txt b.txt | head -1', /a\.txt:2:two/], ['git --version; node --version', /git version[\s\S]*v\d+\./], ['find . -name "*.txt" | sort', /\.\/a\.txt\n\.\/b\.txt/]];
  for (const [c, text] of runs) assert.match((await run(command(c))).content, text, c);
  assert.deepEqual(reasons, []);

  // the parser of PowerShell sees a mistake before anything runs. For sh there is none
  const broken = 'Write-Output "one';
  const back = await run(command(broken));
  if (windows) {
    assert.match(back.content, /Nothing ran: the command has a syntax error\. PowerShell can't read line 1/);
    assert.equal(back.meta, 'syntax error');
    assert.match(back.details ?? '', /Write-Output "one$/, 'the row shows what it was');
  }
  assert.equal(reasons.splice(0).length, windows ? 0 : 1);

  // the reason names what asks. Nothing of it ran
  const asks: [command: string, reason: RegExp][] = [
    ['git status; npm test', / only commands that just read run without it, and npm(?: test)? isn't one\.$/],
    [windows ? 'cat a.txt; cat .env' : 'cat a.txt && cat .env', /\.env \(.*secrets\)\.$/],
    [windows ? 'cat a.txt; Remove-Item b.txt' : 'cat a.txt; rm b.txt', windows ? /: Remove-Item changes something\.$/ : / and rm b\.txt isn't one\.$/],
    [windows ? 'cat ../x.txt | Select-Object -First 1' : 'cat ../x.txt | head -1', /x\.txt is outside the focus\.$/],
    [windows ? 'Get-Process | Select-Object -First 1' : 'ps -eo pid,comm | head -1', windows ? /\(about the PC, not the project\)\.$/ : / and ps -eo pid,comm isn't one\.$/],
    [windows ? 'cat *.txt; pwd' : 'cat *.txt', /wildcard/],
  ];
  for (const [c, reason] of asks) {
    assert.equal((await run(command(c))).meta, 'not run', c);
    assert.match(reasons.splice(0).join(), reason, c);
  }
  assert.equal(existsSync(path.join(root, 'b.txt')), true);

  // after a Deny, a chain could read that folder too. A single command that names nothing runs
  env.denied.push(tmpdir());
  assert.equal((await run(command(runs[0][0]))).meta, 'not run');
  assert.equal((await run(command('git --version'))).meta, 'exit 0');
  // a list of the user without the entry for AutomCode's own runs only what is on it, one command at a time
  const own = await toolEnv(root, answer, { auto: true, policy: { safe: ['git', 'node --version'], denied: [] } });
  for (const [c, meta] of [['git --version', 'exit 0'], ['node --version; git --version', 'not run'], ['cat a.txt', 'not run'], [broken, 'not run']]) assert.equal((await own.run(command(c))).meta, meta, c);
});

test('in a folder that Git takes for a repository without .git, every command asks', async () => {
  const bare = { HEAD: 'ref: refs/heads/main\n', 'objects/x': '', 'refs/x': '' };
  const inside = (dir: string, files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([f, t]) => [`${dir}/${f}`, t]));
  const root = await repository({ 'a.txt': 'x', ...inside('notes', { ...bare, 'deep/er/b.txt': 'x' }), ...inside('linked', { HEAD: 'x', commondir: '../.git' }), ...inside('half', { HEAD: 'x', 'c.txt': 'x' }), 'dead/objects/x': '' });
  // a HEAD that is a link counts for Git wherever it leads
  await symlink(path.join(root, 'nowhere'), path.join(root, 'dead', 'HEAD'), 'junction');
  assert.match(git(path.join(root, 'notes', 'deep', 'er'), 'rev-parse', '--absolute-git-dir'), /notes\s*$/, 'Git takes the settings of notes/');
  assert.deepEqual(['', 'notes', 'notes/deep/er', 'linked', 'dead', 'half', 'nowhere'].map((d) => inBareRepository(path.join(root, d))), [false, true, true, true, true, false, false]);

  const reasons: string[] = [];
  const { run } = await toolEnv(root, (card) => (card.type === 'command' && reasons.push(`${card.cwd}: ${card.reason}`), 'reject'), AUTO);
  for (const folder of [undefined, 'half']) assert.equal((await run(command('git status', folder))).meta, 'exit 0', folder);
  assert.equal(reasons.length, 0);
  await symlink(path.join(root, 'notes', 'deep'), path.join(root, 'half', 'link'), 'junction');
  for (const folder of ['notes', 'notes/deep/er', 'linked', 'half/link']) assert.equal((await run(command('git status', folder))).meta, 'not run', folder);
  assert.equal((await run(command('node --version', 'notes'))).meta, 'exit 0', 'what is no Git has nothing to do with its settings');
  // from another folder, for a user who lets every command of Git run
  const all = await toolEnv(root, (card) => (card.type === 'command' && reasons.push(card.reason), 'reject'), { auto: true, policy: { safe: ['git'], denied: [] } });
  assert.equal((await all.run(command('git -C half status'))).meta, 'exit 0');
  await symlink(path.join(root, 'half'), path.join(root, 'notes', 'link'), 'junction');
  for (const c of ['git -C notes -C deep status', 'git -C notes/link status']) assert.equal((await all.run(command(c))).meta, 'not run', c);
  assert.equal(reasons.length, 6);
  for (const r of reasons) assert.match(r, /Needs your OK: it runs in a Git repository without \.git, whose settings can name programs to run\.$/);

  // a bare repository that has its working trees inside is a usual layout, and each of them has a .git file
  const trees = await project({});
  git(trees, 'clone', '-q', '--bare', root, 'x.git');
  git(path.join(trees, 'x.git'), 'worktree', 'add', '-q', 'work');
  assert.deepEqual(['x.git', 'x.git/work', 'x.git/work/half'].map((d) => inBareRepository(path.join(trees, d))), [true, false, false]);
});

test('in Auto, a change of what can make Git or VS Code start a program asks', async (t) => {
  const root = await project({ '.git/config': 'x', '.vscode/settings.json': '{}', 'notes/HEAD': 'x', 'tree/HEAD': 'x', 'store/objects/x': '' });
  const { run, asked } = await toolEnv(root, () => 'reject', { ...AUTO, inSight: ['.git/config', '.GIT/config', 'link/config', '.vscode/settings.json'].map((f) => path.join(root, f)) });
  const asks = async (file: string): Promise<boolean> => {
    await run({ name: 'write_file', args: { path: file, content: 'new\n' } });
    return asked.splice(0).length > 0;
  };
  const settings = ['.git/config', '.git/hooks/pre-commit', '.GIT/config', 'sub/.git', 'sub/.git/config', '.vscode/tasks.json', 'sub/.vscode/settings.json', 'app.code-workspace', '.gitattributes', 'sub/.gitattributes', '.gitconfig', '.g\u200cit/config', '.v\u017fcode/tasks.json', 'node_modules/.bin/tsc', 'web/node_modules/left-pad/index.js'];
  // each of these makes a repository out of its folder, as Git sees it
  const making = ['notes/objects/x', 'tree/commondir', 'store/HEAD'];
  for (const file of [...settings, ...making]) assert.equal(await asks(file), true, file);
  for (const file of ['a.ts', '.gitignore', '.github/workflows/x.yml', 'git/config', 'vscode/settings.json', 'notes/a.ts', 'store/a.ts', 'x.code-workspace.md', 'my_node_modules/a.ts']) assert.equal(await asks(file), false, file);
  await run({ name: 'delete_file', args: { path: '.vscode/settings.json' } });
  assert.deepEqual(asked.splice(0), ['delete']);

  // where a project's own Python is in PATH, a git.cmd in its folder would run as git
  const before = process.env.PATH;
  process.env.PATH = [path.join(root, '.venv', 'Scripts'), before].join(path.delimiter);
  t.after(() => (process.env.PATH = before));
  assert.equal(await asks('.venv/Scripts/git.cmd'), true);
  assert.equal(await asks('.venv/Lib/a.py'), false);
  const gone = path.join(root, 'no-such-folder');

  // the folder of a project can lie in such a folder itself, as an installed extension does
  const inside = await project({ '.vscode/extensions/mine/a.ts': 'x\n' });
  const mine = path.join(inside, '.vscode', 'extensions', 'mine');
  const asksIn = async (dir: string, file: string): Promise<unknown[]> => {
    const own = await toolEnv(dir, () => 'reject', AUTO);
    return [(await own.run({ name: 'write_file', args: { path: file, content: 'x\n' } })).state, ...own.asked];
  };
  assert.deepEqual(await asksIn(mine, 'b.ts'), ['done']);

  try {
    await symlink(mine, path.join(inside, 'mine'), 'junction');
    await symlink(path.join(root, '.git'), path.join(root, 'link'), 'junction');
    await symlink(path.join(root, 'store'), path.join(root, 'notes', '.vscode'), 'junction');
    // as ~/bin can lead to the programs of a project
    await symlink(path.join(root, 'store'), path.join(inside, 'bin'), 'junction');
  } catch {
    return t.skip('no links here');
  }
  for (const file of ['link/config', 'notes/.vscode/tasks.json']) assert.equal(await asks(file), true, `${file}: by its real name, and by the one it has in the project`);
  assert.deepEqual(await asksIn(path.join(inside, 'mine'), 'c.ts'), ['done'], 'the project is opened through a link');
  assert.equal(await asks('store/node.cmd'), false);
  process.env.PATH = [gone, path.join(inside, 'bin'), before].join(path.delimiter);
  assert.equal(await asks('store/git.cmd'), true, 'a folder of PATH leads to it');
});
