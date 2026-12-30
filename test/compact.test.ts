import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConvMessage } from '../src/agent/loop';
import { compactionCut, dropOlderIndexes, giveWay, inSight, shortResult, SUMMARY_MARK, summaryInput, summaryMessage } from '../src/context/compact';
import { charsThatFit, messageChars, promptChars, TokenMeter, weight } from '../src/context/tokens';
import { MASK } from '../src/secrets/filter';

// ---------- what the model has in front of it ----------

test('a file counts as read while its text stands in front of the model', () => {
  const ask = (content: string, files?: ConvMessage['files']): ConvMessage => ({ role: 'user', content, request: true, files });
  const read = (path: string, content = 'text'): ConvMessage[] => [
    { role: 'assistant', content: '', toolCalls: [{ id: path, name: 'read_file', args: { path } }] },
    { role: 'tool', callId: path, name: 'read_file', content, summary: `Read ${path}`, path },
  ];
  const file = (path: string, text?: string) => ({ path, name: path, what: 'text file', text });
  const conv = [ask('1', [file('attached', 'x'), file('too long')]), ...read('old'), ask('2'), ...read('a'), ask('3'), ...read('gave way', shortResult('Read gave way')), ask('4'), ...read('now')];
  assert.deepEqual(inSight(conv), ['attached', 'a'], 'the last reply can write the file that it reads, without its text');
  assert.deepEqual(inSight([...conv, { role: 'assistant', content: 'I have read it.' }]), ['attached', 'a', 'now']);
  assert.deepEqual(inSight([ask('1'), ...read('a'), { role: 'assistant', content: 'I have read it.' }]), ['a'], 'a short chat');
  assert.deepEqual(inSight([]), []);
});

// ---------- tokens ----------

test('tokens are estimated at four characters each until the server counts them', () => {
  const meter = new TokenMeter();
  assert.equal(meter.tokens('m', 4000), 1000);
  assert.equal(meter.calibrated('m'), false);
  meter.calibrate('m', 4000, 1500);
  assert.equal(meter.calibrated('m'), true);
  assert.equal(meter.tokens('m', 4000), 1500);
  assert.equal(meter.tokens('other', 4000), 1000, 'each model has its own ratio');
});

test('calibration ignores small requests and missing counts, and stays within bounds', () => {
  const meter = new TokenMeter();
  meter.calibrate('m', 500, 400);
  meter.calibrate('m', 4000, undefined);
  meter.calibrate('m', 4000, 0);
  assert.equal(meter.calibrated('m'), false);
  meter.calibrate('big', 4000, 100_000);
  assert.equal(meter.tokens('big', 4000), 3000);
  meter.calibrate('small', 4000, 10);
  assert.equal(meter.tokens('small', 4000), 334);
});

test('a request counts the system prompt, the messages, their tool calls and the tool definitions', () => {
  const call = { id: 'c1', name: 'read_file', args: { path: 'a.ts' } };
  assert.equal(messageChars({ role: 'user', content: 'hello' }), 17);
  assert.equal(messageChars({ role: 'assistant', content: '', toolCalls: [call] }), 12 + 9 + JSON.stringify(call.args).length + 24);
  assert.equal(messageChars({ role: 'tool', callId: 'c1', name: 'read_file', content: 'x'.repeat(10) }), 10 + 12 + 9 + 24);
  assert.equal(messageChars({ role: 'tool', callId: 'c1', name: 'read_file', content: '1'.repeat(10) }), 40 + 12 + 9 + 24, 'a result counts by its weight');
  assert.equal(messageChars({ role: 'user', content: '1'.repeat(10) }), 40 + 12, 'and so does an attached table');
  const picture = { mime: 'image/png' as const, data: 'x'.repeat(5000), tokens: 460 };
  assert.equal(messageChars({ role: 'user', content: 'hello', pictures: [picture, picture] }), 17 + 2 * 460 * 4, 'a picture by its tokens');
  const tools = [{ name: 'read_file', description: 'Reads a file.', parameters: { type: 'object' } }];
  assert.equal(promptChars('system', [{ role: 'user', content: 'hello' }], tools), 6 + 17 + JSON.stringify(tools).length);
  assert.equal(promptChars('system', []), 6);
});

test('numbers and signs take more room than letters, as in the token counts of a real model', () => {
  const prose = 'The service stopped because another program uses its port. '.repeat(20);
  const table = Array.from({ length: 40 }, (_, i) => `svchost   ${10_000 + i * 37}   ${200 + i}   ${(i * 1.37).toFixed(4)}`).join('\n');
  const ids = Array.from({ length: 40 }, (_, i) => `{2593F8B9-4EAF-457C-B68A-50F6B8EA${1000 + i}}`).join('\n');
  const perToken = (text: string): number => text.length / (weight(text) / 4);
  assert.equal(perToken(prose), 4);
  assert.ok(perToken(table) > 1.2 && perToken(table) < 2.2, String(perToken(table)));
  assert.ok(perToken(ids) > 1 && perToken(ids) < 1.7, String(perToken(ids)));
  assert.equal(weight(''), 0);
});

test('a text is cut where its weight fills the room, from its start or its end', () => {
  const prose = 'word '.repeat(400);
  const numbers = '1234567890\n'.repeat(200);
  assert.equal(charsThatFit(prose, 1000), 1000, 'never more than the room');
  assert.equal(charsThatFit('short', 1000), 5);
  assert.equal(charsThatFit('', 1000), 0);
  for (const [text, atEnd] of [[numbers + prose, false], [prose + numbers, true]] as const) {
    const n = charsThatFit(text, 1000, atEnd);
    assert.ok(n > 200 && n < 300, String(n));
    assert.ok(weight(atEnd ? text.slice(-n) : text.slice(0, n)) <= 1000);
  }
  assert.equal(charsThatFit(numbers + prose, 1000, true), 1000, 'only the part that is shown counts');
});

// ---------- compaction ----------

const user = (content: string, request = true): ConvMessage => ({ role: 'user', content, request });
const reply = (content: string): ConvMessage => ({ role: 'assistant', content });

test('compaction keeps the latest two requests and what followed them', () => {
  const conv = [user('one'), reply('r1'), user('two'), reply('r2'), user('three'), reply('r3')];
  assert.equal(compactionCut(conv), 2);
  assert.equal(compactionCut(conv.slice(0, 4)), 0, 'two requests: nothing older');
  assert.equal(compactionCut([]), 0);
});

test('it keeps only the latest one when asked to, also when that is the whole of what is new', () => {
  const conv = [summaryMessage('- earlier', []), user('two'), user('three'), reply('r3')];
  assert.deepEqual([compactionCut(conv, 1), compactionCut(conv, 2)], [2, 0]);
  assert.equal(compactionCut([conv[0], ...conv.slice(2)], 1), 0, 'only a summary is before it');
});

test('messages AutomCode adds in a turn do not count as requests', () => {
  const conv = [user('one'), reply('r1'), user('Go ahead: use the tools.', false), reply('r1b'), user('two'), reply('r2')];
  assert.equal(compactionCut(conv), 0);
  assert.equal(compactionCut([...conv, user('three'), reply('r3')]), 4);
});

test('a summary alone is never summarised again', () => {
  const summary = summaryMessage('- earlier', []);
  const conv = [summary, user('two'), reply('r2'), user('three'), reply('r3')];
  assert.equal(compactionCut(conv), 0);
  assert.equal(compactionCut([...conv, user('four'), reply('r4')]), 3);
});

test('the summary replaces the older turns and names the pins again', () => {
  const m = summaryMessage('  - the user wants X\n- decided Y  ', ['src/', 'package.json']);
  assert.equal(m.role, 'user');
  assert.equal(m.compacted, true);
  assert.equal(m.request, undefined);
  assert.equal(m.content, `${SUMMARY_MARK}\n- the user wants X\n- decided Y\n\n[Still pinned: src/, package.json]`);
  assert.equal(summaryMessage('- x', []).content, `${SUMMARY_MARK}\n- x`);
});

test('the summary model reads requests, replies and short tool results, masked', () => {
  const older: ConvMessage[] = [
    user('Fix the loader. Key: ghp_1234567890abcdefghijABCDEFGHIJ1234'),
    { role: 'assistant', content: 'Reading it.', toolCalls: [{ id: 'c1', name: 'read_file', args: { path: 'a.ts' } }] },
    { role: 'tool', callId: 'c1', name: 'read_file', content: 'y'.repeat(3000), summary: 'Read a.ts · 120 lines' },
  ];
  // of an attached file only its name: the model can open it again
  const attached = { path: 'x', name: 'attached/log.txt', what: 'text file, 2 lines', text: 'Disk full\n' };
  assert.equal(summaryInput([{ role: 'user', content: 'Why?', request: true, files: [attached, { ...attached, name: 'src/a.ts' }] }], 1000), 'User: Why?\n(with attached/log.txt, text file, 2 lines; src/a.ts, text file, 2 lines)');
  const text = summaryInput(older, 20_000);
  assert.match(text, /^User: Fix the loader\. Key: ghp_«masked»/);
  assert.ok(text.includes(MASK));
  assert.match(text, /AutomCode: Reading it\.\n\(called read_file\)/);
  assert.match(text, /Result of Read a\.ts · 120 lines:\ny{1500} \[…\]$/);
});

test('too long, the oldest turns go first and an earlier summary stays', () => {
  const older: ConvMessage[] = [summaryMessage('- EARLIER SUMMARY', [])];
  for (let i = 0; i < 30; i++) older.push(user(`request ${i} ${'z'.repeat(300)}`), reply(`reply ${i}`));
  const text = summaryInput(older, 3000);
  assert.ok(text.length <= 3000);
  assert.match(text, /^Summary of the conversation before this:\n- EARLIER SUMMARY\n\n\[\d+ older messages left out\]/);
  assert.match(text, /reply 29$/);
  assert.doesNotMatch(text, /request 0 /);
});

test('secrets are masked before a message is cut short, so no part of one is left', () => {
  const token = `ghp_${'A'.repeat(36)}`;
  const text = summaryInput([user(`${'x'.repeat(5990)} ${token} tail`)], 20_000);
  assert.doesNotMatch(text, /AAAA/);
  assert.match(text, /ghp_/);
});

test('when one long message is all that is left, its start goes and the earlier summary stays', () => {
  const older: ConvMessage[] = [summaryMessage('- EARLIER SUMMARY', []), user(`START ${'z'.repeat(5000)} END`)];
  const text = summaryInput(older, 3000);
  assert.ok(text.length <= 3000);
  assert.match(text, /^Summary of the conversation before this:\n- EARLIER SUMMARY\n\n/);
  assert.match(text, /z END$/);
  assert.doesNotMatch(text, /START/);
  const alone = summaryInput([user(`START ${'z'.repeat(5000)} END`)], 3000);
  assert.equal(alone.length, 3000, 'without an earlier summary the end is kept as before');
  assert.match(alone, /z END$/);
});

test('a long earlier summary takes half the room at most, so the newer turns stay', () => {
  const older: ConvMessage[] = [summaryMessage(`- ${'s'.repeat(5000)}`, []), user('NEWEST REQUEST')];
  const text = summaryInput(older, 3000);
  assert.ok(text.length <= 3000);
  assert.match(text, /^Summary of the conversation before this:\n- s+ \[…\]\n\n/);
  assert.match(text, /User: NEWEST REQUEST$/);
});

test('of a long request, the summary model reads both ends, because the question can be at either', () => {
  const read = (text: string): string => summaryInput([user(text)], 20_000);
  assert.match(read(`START ${'z'.repeat(20_000)} END`), /^User: START z{2994}\n\[…\]\nz{2996} END$/);
  assert.equal(read('z'.repeat(6000)), `User: ${'z'.repeat(6000)}`);
  // digits take four times the room, so fewer go along
  const [words, digits] = ['z'.repeat(9000), '7'.repeat(9000)];
  assert.match(read(digits.slice(0, 5000)), /^User: 7{750}\n\[…\]\n7{750}$/);
  assert.match(read(digits + words), /^User: 7{750}\n\[…\]\nz{3000}$/);
  assert.match(read(words + digits), /^User: z{3000}\n\[…\]\n7{750}$/);
});

test('what the summary model reads takes no more room than it may, also when it is full of numbers', () => {
  const log = Array.from({ length: 400 }, (_, i) => `2026-12-27 14:03:${10 + (i % 50)}.482 [47${i}] WARN db.pool - waited 1203 ms for connection 17 (192.0.2.24:5432)`).join('\n');
  const results = Array.from({ length: 40 }, (_, i): ConvMessage => ({ role: 'tool', callId: `c${i}`, name: 'run_command', content: log.slice(i * 100), summary: 'Ran it' }));
  for (const [older, start] of [
    [[user(log)], /^User: 2026/],
    [[user('Check it.'), ...results], /^\[\d\d older messages left out\]\n\nResult of Ran it:\n/],
    [[summaryMessage(log, []), user(log), reply(log)], /^Summary of the conversation before this:\n2026/],
  ] as const) {
    const text = summaryInput(older, 8000);
    assert.match(text, start);
    assert.ok(weight(text) > 5000 && weight(text) <= 8000, String(weight(text)));
  }
});

// ---------- what gives way ----------

test('of an index that several messages have, the latest copy stays, and in the latest message it gives way like a file', () => {
  const index = (name: string, text = 'x'.repeat(3000)) => ({ path: `brains/${name}/wiki/index.md`, use: 'Use it.', text });
  const conv: ConvMessage[] = [{ ...user('one'), indexes: [index('homelab'), index('garden')] }, reply('r1'), { ...user('two'), indexes: [index('homelab'), index('kitchen', '')] }];
  const left = (): (number | undefined)[] => conv.flatMap((m) => (m.indexes ?? []).map((i) => i.text?.length));
  dropOlderIndexes(conv);
  assert.deepEqual(left(), [undefined, 3000, 3000, 0]);
  let steps = 0;
  giveWay(conv, false, () => ++steps < 3);
  const [, garden, homelab = 0, none] = left();
  assert.deepEqual([garden, none], [undefined, 0], 'the older one goes as a whole');
  assert.ok(homelab > 1000 && homelab < 2500, String(homelab));
});

test('older results shrink to their one line, the latest two from their end, and only until it is enough', () => {
  const result = (name: string, chars: number): ConvMessage => ({ role: 'tool', callId: name, name: 'read_file', content: name.repeat(chars), summary: `Read ${name}` });
  const make = (): ConvMessage[] => [user('one'), result('a', 3000), result('b', 3000), user('two'), result('c', 3000), result('d', 500)];
  const short = (name: string): string => `[Read ${name} · output removed to save space]`;
  const whole = make().map((m) => m.content);

  const some = make();
  let steps = 0;
  assert.equal(giveWay(some, false, () => ++steps < 2), 2);
  assert.deepEqual(some.map((m) => m.content), [whole[0], short('a'), short('b'), ...whole.slice(3)]);

  const all = make();
  assert.equal(giveWay(all, false, () => true), 3);
  const [, , , , c] = all.map((m) => m.content);
  assert.deepEqual(all.map((m) => m.content), [whole[0], short('a'), short('b'), whole[3], c, whole[5]]);
  assert.match(c, /^c{700,1000}\n\[The rest of this output was removed to leave room for the answer\.\]$/);
  assert.equal(giveWay([user('one'), reply('r1')], false, () => true), 0, 'what was typed or answered never does');

  // Diag cuts the longest of its turn first, whichever it is, and then the older ones of the turn become one line too
  const diag = [...make(), result('e', 500)];
  assert.equal(giveWay(diag, true, () => true), 3);
  assert.deepEqual(diag.map((m) => m.content), [whole[0], short('a'), short('b'), whole[3], short('c'), whole[5], 'e'.repeat(500)]);
});
