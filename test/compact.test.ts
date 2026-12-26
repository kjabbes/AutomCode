import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConvMessage } from '../src/agent/loop';
import { compactionCut, SUMMARY_MARK, summaryInput, summaryMessage } from '../src/context/compact';
import { charsThatFit, messageChars, promptChars, TokenMeter, weight } from '../src/context/tokens';
import { MASK } from '../src/secrets/filter';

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
