import { describe, expect, it } from 'vitest';
import { mapLimit } from '../src/cli/pool.js';
import { parseArgs } from '../src/cli/args.js';

const tick = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('mapLimit', () => {
  it('keeps input order whatever the completion order', async () => {
    const out = await mapLimit([30, 1, 15, 2], 3, async (ms, i) => { await tick(ms); return `${String(i)}:${String(ms)}`; });
    expect(out).toEqual(['0:30', '1:1', '2:15', '3:2']);
  });

  it('never runs more than `limit` calls at once', async () => {
    let active = 0;
    let peak = 0;
    await mapLimit(Array.from({ length: 12 }, (_, i) => i), 3, async () => {
      active++;
      peak = Math.max(peak, active);
      await tick(2);
      active--;
    });
    expect(peak).toBe(3);
  });

  it('handles empty input and limits larger than the input', async () => {
    expect(await mapLimit([], 4, () => Promise.resolve(1))).toEqual([]);
    expect(await mapLimit([1, 2], 10, (n) => Promise.resolve(n * 2))).toEqual([2, 4]);
  });

  it('stops starting work after a failure and rethrows the first error', async () => {
    const started: number[] = [];
    await expect(
      mapLimit([0, 1, 2, 3, 4, 5], 1, async (n) => {
        started.push(n);
        if (n === 2) throw new Error('boom');
        await tick(1);
      }),
    ).rejects.toThrow('boom');
    expect(started).toEqual([0, 1, 2]);
  });

  it('rejects an invalid limit', async () => {
    await expect(mapLimit([1], 0, () => Promise.resolve(1))).rejects.toThrow(RangeError);
    await expect(mapLimit([1], 1.5, () => Promise.resolve(1))).rejects.toThrow(RangeError);
  });
});

describe('--jobs', () => {
  it('parses a positive integer and defaults to automatic', () => {
    expect(parseArgs(['a', 'b']).jobs).toBeNull();
    expect(parseArgs(['a', 'b', '--jobs', '4']).jobs).toBe(4);
    expect(() => parseArgs(['a', 'b', '--jobs', '0'])).toThrow(/positive integer/);
    expect(() => parseArgs(['a', 'b', '--jobs=x'])).toThrow(/positive integer/);
  });
});
