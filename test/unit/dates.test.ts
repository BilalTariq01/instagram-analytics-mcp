import { describe, it, expect } from 'vitest';
import { toUnix, toYmd, resolveRange, splitRange } from '../../src/core/dates.js';

const DAY = 86400;
describe('dates', () => {
  it('toUnix handles ymd, seconds and ms', () => {
    expect(toUnix('2026-01-01')).toBe(1767225600);
    expect(toUnix(1767225600)).toBe(1767225600);
    expect(toUnix(1767225600000)).toBe(1767225600);
  });
  it('toUnix rejects garbage', () => {
    expect(() => toUnix('not-a-date')).toThrow(/Invalid date/);
  });
  it('toUnix rejects short digit-only strings', () => {
    expect(() => toUnix('20260101')).toThrow(/Invalid date/);
  });
  it('toUnix rejects impossible calendar dates as VALIDATION', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '2026-04-31']) {
      let err: any;
      try { toUnix(bad); } catch (e) { err = e; }
      expect(err?.category, bad).toBe('VALIDATION');
    }
    expect(toUnix('2028-02-29')).toBe(Date.parse('2028-02-29T00:00:00Z') / 1000);
  });
  it('toYmd', () => {
    expect(toYmd(1767225600)).toBe('2026-01-01');
    expect(toYmd('2026-01-01')).toBe('2026-01-01');
  });
  it('resolveRange throws when since > until', () => {
    expect(() => resolveRange('2026-02-01', '2026-01-01')).toThrow(/since .* after until/);
  });
  it('resolveRange error shows resolved bounds, not undefined', () => {
    expect(() => resolveRange('2999-01-01')).toThrow(/since \(2999-01-01\) is after until \(\d{4}-\d{2}-\d{2}\)/);
  });
  it('resolveRange defaults', () => {
    const r = resolveRange(undefined, undefined, 7);
    expect(r.until % DAY).toBe(0);
    expect(r.until - r.since).toBe(7 * DAY);
    expect(resolveRange('2026-01-01', '2026-01-31')).toEqual({ since: 1767225600, until: 1767225600 + 30 * DAY });
  });
  it('splitRange chunks contiguously', () => {
    const since = 1767225600;
    const until = since + 200 * DAY;
    const r = splitRange(since, until, 90);
    expect(r).toHaveLength(3);
    expect(r[0].since).toBe(since);
    expect(r[2].until).toBe(until);
    r.forEach((c, i) => {
      expect(c.until - c.since).toBeLessThanOrEqual(90 * DAY);
      if (i > 0) expect(c.since).toBe(r[i - 1].until + 1);
    });
  });
  it('splitRange single chunk', () => {
    expect(splitRange(0, 30 * DAY, 30)).toEqual([{ since: 0, until: 30 * DAY }]);
  });
});
