import assert from 'node:assert/strict';

/**
 * Checks that something needs at most this many milliseconds of processor time. The clock would also count what else a busy PC
 * does meanwhile.
 */
export async function takesNoTime(run: () => unknown, max = 1000, what = 'it'): Promise<void> {
  const from = process.cpuUsage().user;
  await run();
  const ms = Math.round((process.cpuUsage().user - from) / 1000);
  assert.ok(ms < max, `${what} took ${ms} ms`);
}
