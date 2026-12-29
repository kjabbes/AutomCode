import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { foundNothing, shortErrors, unshown } from '../src/diag/output';
import { MASK } from '../src/secrets/filter';
import { chat, results, rows, RUN, script, sent, tempDir, WINDOWS } from './diag-chat';

/** The output of a script in a chat: complete, readable, short enough, and without secrets. */

test('umlauts survive in script and output, in a folder with a space and an apostrophe', WINDOWS, async () => {
  const home = path.join(await tempDir('names'), "Jörg O'Neil’s files", '.automcode');
  const { session, files } = await chat({ home, decide: RUN });
  await session.send(script("Write-Output 'Größe: 5 €, 名前'"), 'diag');
  assert.match(sent(), /Exit code 0\\nGröße: 5 €, 名前/);
  const output = (await files()).find((f) => f.endsWith('.out.txt')) ?? '';
  assert.equal(await readFile(output, 'utf8'), 'Größe: 5 €, 名前');
});

test('a small table at the end of a script is printed too', WINDOWS, async () => {
  const { session } = await chat({ decide: RUN });
  // PowerShell holds the first rows back to measure the columns: a script that ends at once would lose them
  await session.send(script("[pscustomobject]@{ Colour = 'blue'; Size = 42 }"), 'diag');
  assert.match(sent(), /Exit code 0\\n\\nColour Size\\n-+ -+\\nblue\s+42/);
  await session.send(script("[pscustomobject]@{ Colour = 'red'; Size = 43 }\ncmd /c 'exit 5'"), 'diag');
  assert.match(sent(), /Exit code 5\\n\\nColour Size\\n-+ -+\\nred\s+43/);
});

test('a script that finds nothing says so, and the second one in a row tells the model that it may answer', WINDOWS, async () => {
  const { session } = await chat({ auto: true });
  const nothing = "Get-Service | Where-Object Name -eq 'no-such-service'";
  const noEvent = "Get-WinEvent -FilterHashtable @{LogName='System'; Id=64999}";
  await session.send(`${script(nothing)}\n${script(noEvent)}\n${script("'here'")}\n${script(nothing)}`, 'diag');
  const [first, second, third, fourth] = results();
  assert.equal(first, 'Exit code 0\n(no output: nothing matched)');
  // one line of the six that PowerShell takes for it
  assert.match(second, /^Exit code 0\n[^\n]+\(line 1\)\n\[2 checks in a row found nothing\. If the outputs above answer the question, answer now, and say what you couldn't find\.\]$/);
  const soFar = (n: number): string => `[${n} checks so far. If the outputs above answer the question, answer now, and say what stays open.]`;
  assert.deepEqual([third, fourth], [`Exit code 0\nhere\n${soFar(3)}`, `Exit code 0\n(no output: nothing matched)\n${soFar(4)}`]);
  assert.match(rows(session)[0].details ?? '', /──\n\(no output\)$/, 'the user reads it without the hint');
});

test("of a PowerShell error, the message and the line stay; only errors about something that doesn't exist are nothing", () => {
  const error = (message: string, place: string, category: string, id: string): string => `${message}\n${place}\n+ Get-Thing ...\n+ ~~~~~~~~~\n    + CategoryInfo          : ${category}\n    + FullyQualifiedErrorId : ${id}`;
  const missing = error('Get-Thing : No such thing.', 'At C:\\a b\\02-x.ps1:12 char:3', 'ObjectNotFound: (:) [Get-Thing], Exception', 'NoThing,X');
  // PowerShell in German
  const denied = error('Get-Thing : Zugriff verweigert', 'In C:\\a b\\02-x.ps1:3 Zeichen:1', 'PermissionDenied: (:) [Get-Thing], Exception', 'Denied,X');
  const command = error("Get-Foo : The term 'Get-Foo' is not recognized.", 'At C:\\x.ps1:1 char:1', 'ObjectNotFound: (Get-Foo:String) [], CommandNotFoundException', 'CommandNotFoundException');
  const own = error('C:\\x.ps1 : my own', 'At line:6 char:1', 'NotSpecified: (:) [Write-Error], WriteErrorException', 'X,x.ps1');
  assert.equal(shortErrors(`one\n${missing}\n\ntwo\n${denied}\n\n${own}\nthree`), 'one\nGet-Thing : No such thing. (line 12)\n\ntwo\nGet-Thing : Zugriff verweigert (line 3)\n\nC:\\x.ps1 : my own\nthree');
  for (const same of ['', 'a\nb', 'At C:\\x.ps1:1 char:1\n+ only a part', '+ a\n+ b']) assert.equal(shortErrors(same), same);
  assert.deepEqual([missing, `${missing}\n\n${missing}\n`, '', '\n\n'].map(foundNothing), [true, true, true, true]);
  assert.deepEqual([denied, command, `found\n${missing}`, `${missing}\n\nfound`, 'found'].map(foundNothing), [false, false, false, false, false]);

  // PowerShell 7: no indent, and the next error or output comes right behind
  const [missing7, denied7] = [missing, denied].map((e) => e.replace(/\n {4}\+/g, '\n+'));
  assert.equal(shortErrors(`one\n${missing7}\n${denied7}\ntwo`), 'one\nGet-Thing : No such thing. (line 12)\nGet-Thing : Zugriff verweigert (line 3)\ntwo');
  assert.deepEqual([missing7, `${missing7}\n${missing7}\n`, `${missing7}\n${denied7}`, `${missing7}\nfound`, `found\n${missing7}`].map(foundNothing), [true, true, false, false, false]);
});

test('objects in place of values are pointed out to the model, so it does not make the values up', WINDOWS, async () => {
  for (const [text, name] of [
    ['Ethernet {10.0.0.2} {MSFT_DNSClientServerAddress (Name = "11", CreationClassName = "", SystemName = "23")}', 'MSFT_DNSClientServerAddress'],
    ['Disk : Win32_LogicalDisk: C: (DeviceID = "C:")', 'Win32_LogicalDisk'],
    ['Name : a\nLanguages : System.String[]', 'System.String[]'],
    ['Settings : System.Collections.Hashtable', 'System.Collections.Hashtable'],
  ]) assert.equal(unshown(text), name);
  for (const text of ['', 'Win32_Service', 'The class MSFT_NetRoute (new) was not found', 'Unhandled: System.NullReferenceException', 'Microsoft.Windows.Photos (x64)', '{10.0.0.1, 10.0.0.2}']) assert.equal(unshown(text), undefined, text);

  const { session } = await chat({ auto: true });
  await session.send(script("Get-CimInstance Win32_LogicalDisk | Select-Object -First 1 DeviceID, @{n='Disk';e={$_}}"), 'diag');
  assert.match(results()[0], /\n\[The output shows objects such as Win32_LogicalDisk in place of values\. Don't guess the values: .*\]$/);
  assert.doesNotMatch(rows(session)[0].details ?? '', /Don't guess/, 'the user reads the output without the hint');
});

test('each heading comes right before its table', WINDOWS, async () => {
  const { session } = await chat({ decide: RUN });
  const table = (name: string): string => `Write-Host '--- ${name} ---'\n[pscustomobject]@{ Name = 'row of ${name}'; Size = 1 }`;
  await session.send(script(`${table('One')}\n${table('Two')}\nWrite-Host 'End'`), 'diag');
  assert.match(sent(), /--- One ---\\n(?:(?!--- Two).)*row of One(?:(?!--- Two).)*\\n--- Two ---\\n(?:(?!End).)*row of Two(?:(?!End).)*\\nEnd/);
});

test('a wide table reaches the model with all its columns, and without its padding', WINDOWS, async () => {
  const { session } = await chat({ decide: RUN });
  // in a window of 120 characters, PowerShell cuts the text or leaves out the last column
  await session.send(script("1..2 | ForEach-Object { [pscustomobject]@{ Name = 'n' + $_; Text = 'x' * 150; Last = 'end' } } | Format-Table"), 'diag');
  assert.match(sent(), new RegExp(String.raw`n1 {3}x{150} end\\nn2 {3}x{150} end`));
});

test('secrets are masked in the result, in the row and in the file, but not in the card', WINDOWS, async () => {
  const secret = 'correct-horse-battery-staple-42';
  const { session, cards, files } = await chat({ decide: RUN });
  await session.send(script(`Write-Output "API_KEY=${secret.slice(0, 12)}$('${secret.slice(12)}')"`), 'diag');
  const output = (await files()).find((f) => f.endsWith('.out.txt')) ?? '';
  assert.equal(await readFile(output, 'utf8'), `API_KEY=${MASK}`);
  const [row] = rows(session);
  assert.equal(row.masked, 1);
  assert.ok(row.details?.endsWith(`API_KEY=${MASK}`));
  assert.ok(!sent().includes(secret));
  assert.ok(cards[0]?.type === 'script' && cards[0].script.includes(secret.slice(0, 12)), 'the user approves what runs');
});

test('a script that nobody approved gets only the variables of Windows itself', WINDOWS, async () => {
  process.env.AUTOMCODE_TEST_VALUE = 'only-for-the-parent';
  try {
    // no drive and no type: a process as JSON lists the environment variables too
    const look = 'Get-Process -Id $PID | ConvertTo-Json -Depth 4 -WarningAction SilentlyContinue | Out-String | Select-String "only-for-the-parent", "SYSTEMROOT" -AllMatches | ForEach-Object { $_.Matches.Value }';
    const auto = await chat({ auto: true });
    await auto.session.send(script(look), 'diag');
    assert.equal(auto.cards.length, 0);
    assert.match(rows(auto.session)[0].details ?? '', /──\nSYSTEMROOT/i);
    assert.doesNotMatch((rows(auto.session)[0].details ?? '').split('──\n').at(-1) ?? '', /only-for-the-parent/);
    // an approved script sees what the user's own programs see
    const asked = await chat({ decide: RUN });
    await asked.session.send(script('$env:AUTOMCODE_TEST_VALUE'), 'diag');
    assert.match(rows(asked.session)[0].details ?? '', /──\nonly-for-the-parent$/);
  } finally {
    delete process.env.AUTOMCODE_TEST_VALUE;
  }
});

test('a long output is cut at a line, and the model reads on in the file without a card', WINDOWS, async () => {
  const root = await tempDir('project');
  const { session, cards, files } = await chat({ root, auto: true });
  await session.send([script('1..3000 | ForEach-Object { "line $_ of the output" }', 'Counts'), 'read 01-counts.out.txt', 'searchfile 01-counts.out.txt line 2999 '].join('\n'), 'diag');
  assert.deepEqual(cards, []);
  const [counts, read, found] = results();
  const [, last, total, next] = /\n\[Not complete: only lines 1-(\d+) of (\d+) are shown\. .*read_file with path "01-counts\.out\.txt" and offset (\d+)/.exec(counts) ?? [];
  assert.equal(total, '3000');
  assert.equal(Number(next), Number(last) + 1);
  assert.ok(counts.includes(`\nline ${last} of the output\n[Not complete`), 'cut at the end of a line');
  assert.ok(counts.length <= 8192, 'the session has nothing left to cut');
  assert.match(read, /^01-counts\.out\.txt \(lines 1-\d+ of 3000\)/);
  assert.match(found, /line 2999 of the output/);
  assert.equal(rows(session)[1].path, (await files()).find((f) => f.endsWith('.out.txt')), 'the row opens the real file');
});

test("the read tools reach only this chat's folder, and no other mode does", WINDOWS, async () => {
  const root = await tempDir('project');
  const { session, cards, files, scripts } = await chat({ root, decide: (c) => (c.type === 'script' ? 'run' : 'deny') });
  await session.send(script('Get-Date'), 'diag');
  const mine = (await files()).find((f) => f.endsWith('.out.txt')) ?? '';
  const other = path.join(scripts, '00000009-0000-4000-8000-000000000000');
  await mkdir(other);
  await writeFile(path.join(other, 'x.txt'), 'of another chat');
  cards.length = 0;
  await session.send(`read ${mine}\nlist ${path.dirname(mine)}\nread ${path.join(other, 'x.txt')}`, 'diag');
  assert.deepEqual(cards.map((c) => c.type), ['outside'], 'only the folder of another chat asks');
  assert.equal(rows(session).at(-1)?.state, 'rejected');
  cards.length = 0;
  await session.send(`read ${mine}`, 'ask');
  assert.deepEqual(cards.map((c) => c.type), ['outside']);
});

test('a script that fails gives its exit code and its errors as text', WINDOWS, async () => {
  const { session } = await chat({ decide: RUN });
  await session.send(script('Get-Item C:\\does-not-exist-here\nWrite-Output "after"\nexit 3'), 'diag');
  const details = rows(session)[0].details ?? '';
  assert.equal(rows(session)[0].meta, 'exit 3');
  assert.match(details, /does-not-exist-here[\s\S]*after$/);
  assert.doesNotMatch(details, /CLIXML|_x000D_/);
});
