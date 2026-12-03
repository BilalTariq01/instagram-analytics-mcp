import { MetaApiError } from './errors.js';

const DAY = 86400;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

function bad(v: unknown): never {
  throw new MetaApiError({
    category: 'VALIDATION',
    message: `Invalid date "${String(v)}": use YYYY-MM-DD or unix seconds`,
  });
}

/** 'YYYY-MM-DD' -> 00:00:00Z unix seconds; numbers pass through (ms detected when > 1e12). */
export function toUnix(v: string | number): number {
  let n: number;
  if (typeof v === 'number') n = v;
  else if (YMD.test(v.trim())) {
    n = Date.parse(`${v.trim()}T00:00:00Z`) / 1000;
    // Date.parse rolls 2026-02-30 over to March; reject dates that do not round-trip.
    if (!Number.isFinite(n) || new Date(n * 1000).toISOString().slice(0, 10) !== v.trim()) return bad(v);
  }
  else if (/^\d{9,}$/.test(v.trim())) n = Number(v.trim());
  else return bad(v);
  if (!Number.isFinite(n)) return bad(v);
  return Math.floor(n > 1e12 ? n / 1000 : n);
}

export function toYmd(v: string | number): string {
  return new Date(toUnix(v) * 1000).toISOString().slice(0, 10);
}

export function resolveRange(
  since?: string | number,
  until?: string | number,
  defaultDays = 30,
): { since: number; until: number } {
  const u = until === undefined ? Math.floor(Date.now() / 1000 / DAY) * DAY : toUnix(until);
  const s = since === undefined ? u - defaultDays * DAY : toUnix(since);
  if (s > u) {
    throw new MetaApiError({
      category: 'VALIDATION',
      message: `since (${toYmd(s)}) is after until (${toYmd(u)})`,
    });
  }
  return { since: s, until: u };
}

/** Non-overlapping chunks (since/until are inclusive): next.since === prev.until + 1; each spans at most maxDays. */
export function splitRange(since: number, until: number, maxDays: number): Array<{ since: number; until: number }> {
  const step = Math.max(1, Math.floor(maxDays)) * DAY;
  const out: Array<{ since: number; until: number }> = [];
  let s = since;
  while (until - s > step) {
    out.push({ since: s, until: s + step - 1 });
    s += step;
  }
  out.push({ since: s, until });
  return out;
}
