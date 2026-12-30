import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchLines, SlowPatternError, WorkerMatcher } from '../src/tools/lineMatch';

/** A line that makes (a+)+$ backtrack for hours. */
const EVIL_LINE = `${'a'.repeat(40)}b`;

test('the worker finds the matching lines, and keeps working for the next file', async () => {
  const m = new WorkerMatcher(/to+do/i);
  try {
    assert.deepEqual(await m.match('first\nTODO: one\nnothing\ntoooodo two'), [1, 3]);
    assert.deepEqual(await m.match('no hits here'), []);
    assert.deepEqual(await m.match('todo'), [0]);
  } finally {
    m.dispose();
  }
});

test('a pattern that backtracks forever ends at its limit, and the event loop keeps running', async () => {
  const m = new WorkerMatcher(/(a+)+$/i, 300);
  let ticks = 0;
  const timer = setInterval(() => ticks++, 10);
  try {
    await assert.rejects(m.match(`fine\n${EVIL_LINE}`), (e: unknown) => e instanceof SlowPatternError && /longer than 0\.3 s/.test(e.message));
  } finally {
    clearInterval(timer);
  }
  // a blocked thread has none; on a busy PC there are only a few
  assert.ok(ticks > 0, 'the main thread was free');
  // the search stops there: a later file fails at once
  await assert.rejects(m.match('aaa\nb'), SlowPatternError);
  m.dispose();
});

test('Stop ends a slow match at once', async () => {
  const m = new WorkerMatcher(/(a+)+$/i, 60_000);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  await assert.rejects(m.match(EVIL_LINE, stop.signal), /Stopped/);
  m.dispose();
});

test('a plain-text query matches in place', () => {
  assert.deepEqual(matchLines(/a\.b/i, 'a.b\naxb\nA.B'), [0, 2]);
});
