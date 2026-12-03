import { toYmd } from './dates.js';

type Val = number | null | Record<string, number>;

export interface NormalizedMetric {
  period?: string;
  total?: Val;
  /** `date` is the Pacific calendar day the value covers; `end_time` is Meta's raw string. */
  series?: Array<{ date: string; end_time: string; value: Val }>;
  breakdown?: Array<{ dimensions: Record<string, string>; value: number | null }>;
}

type MergedMetric = NormalizedMetric & {
  chunks?: Array<{
    since: string;
    until: string;
    total?: Val;
    breakdown?: NormalizedMetric['breakdown'];
  }>;
};

function num(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
}

function toVal(v: unknown): Val {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, number>;
  const n = num(v);
  return Number.isNaN(n) ? null : n;
}

const PACIFIC = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});

/** Meta daily end_time is the END of a Pacific day, so the data day is (end_time - 1s) in Pacific time. */
function pacificDay(endTime: string): string {
  const t = Date.parse(endTime.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(t) ? endTime.slice(0, 10) : PACIFIC.format(new Date(t - 1000));
}

export function normalizeInsights(data: unknown[]): Record<string, NormalizedMetric> {
  const out: Record<string, NormalizedMetric> = {};
  for (const raw of data) {
    const item = raw as Record<string, any>;
    if (!item || typeof item.name !== 'string') continue;
    const m: NormalizedMetric = {};
    if (item.period) m.period = item.period;
    if (Array.isArray(item.values)) {
      const series: NonNullable<NormalizedMetric['series']> = [];
      for (const v of item.values) {
        if (v?.end_time) series.push({ date: pacificDay(String(v.end_time)), end_time: String(v.end_time), value: toVal(v.value) });
        else if (v && 'value' in v) m.total = toVal(v.value);
      }
      if (series.length) m.series = series;
    }
    const tv = item.total_value;
    if (tv && typeof tv === 'object') {
      if ('value' in tv) m.total = toVal(tv.value);
      const breakdown: NonNullable<NormalizedMetric['breakdown']> = [];
      for (const b of tv.breakdowns ?? []) {
        const keys: string[] = b.dimension_keys ?? [];
        for (const r of b.results ?? []) {
          const dimensions: Record<string, string> = {};
          keys.forEach((k, i) => { dimensions[k] = String(r.dimension_values?.[i]); });
          breakdown.push({ dimensions, value: toVal(r.value) as number | null });
        }
      }
      if (breakdown.length) m.breakdown = breakdown;
    }
    out[item.name] = m;
  }
  return out;
}

/** Null counts as missing: ignored in sums; all-null gives null. */
function sumVals(vals: Val[]): Val {
  const present = vals.filter((v): v is number | Record<string, number> => v !== null && v !== undefined && !(typeof v === 'number' && Number.isNaN(v)));
  if (!present.length) return null;
  if (present.every((v) => typeof v === 'number')) return (present as number[]).reduce((a, b) => a + b, 0);
  const r: Record<string, number> = {};
  for (const v of present) {
    if (typeof v === 'object') for (const [k, x] of Object.entries(v)) r[k] = (r[k] ?? 0) + (x ?? 0);
  }
  return r;
}

export function mergeChunked(
  chunks: Array<{ since: number; until: number; result: Record<string, NormalizedMetric> }>,
  aggregation: (metric: string) => 'sum' | 'unique' | 'snapshot' | undefined,
): { result: Record<string, MergedMetric>; warnings: string[] } {
  const result: Record<string, MergedMetric> = {};
  const warnings: string[] = [];
  const names = new Set<string>();
  for (const c of chunks) Object.keys(c.result).forEach((n) => names.add(n));

  for (const name of names) {
    const parts = chunks.filter((c) => c.result[name]).map((c) => ({ c, m: c.result[name] }));
    const merged: MergedMetric = {};
    const period = parts.find((p) => p.m.period)?.m.period;
    if (period) merged.period = period;

    const seen = new Set<string>();
    const series: NonNullable<NormalizedMetric['series']> = [];
    for (const { m } of parts) for (const s of m.series ?? []) {
      if (!seen.has(s.date)) { seen.add(s.date); series.push(s); }
    }
    if (series.length) merged.series = series;

    const withTotal = parts.filter((p) => p.m.total !== undefined);
    const withBreakdown = parts.filter((p) => p.m.breakdown?.length);
    const agg = aggregation(name);
    if (agg === 'sum' || parts.length === 1) {
      if (withTotal.length) merged.total = sumVals(withTotal.map((p) => p.m.total as Val));
      if (withBreakdown.length) {
        const byKey = new Map<string, { dimensions: Record<string, string>; values: Val[] }>();
        for (const { m } of withBreakdown) for (const b of m.breakdown!) {
          const k = JSON.stringify(b.dimensions);
          const prev = byKey.get(k);
          if (prev) prev.values.push(b.value); else byKey.set(k, { dimensions: b.dimensions, values: [b.value] });
        }
        merged.breakdown = [...byKey.values()].map((e) => ({
          dimensions: e.dimensions, value: sumVals(e.values) as number | null,
        }));
      }
    } else if (withTotal.length || withBreakdown.length) {
      merged.chunks = parts
        .filter((p) => p.m.total !== undefined || p.m.breakdown?.length)
        .map((p) => ({
          since: toYmd(p.c.since),
          until: toYmd(p.c.until),
          ...(p.m.total !== undefined ? { total: p.m.total } : {}),
          ...(p.m.breakdown?.length ? { breakdown: p.m.breakdown } : {}),
        }));
      warnings.push(
        `${name}: ${agg ?? 'unknown'} metric, per-chunk totals not summed (summing would double count); see chunks`,
      );
    }
    result[name] = merged;
  }
  return { result, warnings };
}

const KEEP_STRING = new Set([
  'date_start', 'date_stop', 'account_currency', 'attribution_setting', 'objective',
  'optimization_goal', 'buying_type', 'publisher_platform', 'platform_position', 'impression_device',
  'device_platform', 'frequency_value', 'image_asset', 'video_asset', 'body_asset', 'title_asset',
  'description_asset', 'call_to_action_asset', 'link_url_asset', 'ad_format_asset', 'comscore_market',
  'place_page_id', 'app_id', 'pa_creator_ig_handle', 'age', 'gender', 'country', 'region', 'dma', 'currency',
  'hourly_stats_aggregated_by_advertiser_time_zone', 'hourly_stats_aggregated_by_audience_time_zone',
]);
const NUMERIC = /^-?\d+(\.\d+)?$/;

function keepString(key: string): boolean {
  return KEEP_STRING.has(key) || key.endsWith('_id') || key === 'id' || key.endsWith('_name');
}

function isActionList(v: unknown): v is Array<Record<string, unknown>> {
  return Array.isArray(v) &&
    v.every((x) => x && typeof x === 'object' && 'action_type' in (x as object));
}

export function normalizeAdsRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (isActionList(value)) {
      const map: Record<string, number | null> = {};
      for (const a of value) {
        const type = String(a.action_type);
        for (const [k, v] of Object.entries(a)) {
          if (k === 'action_type') continue;
          const n = num(v);
          const nv = Number.isNaN(n) ? null : n;
          if (k === 'value') map[type] = nv;
          else if (/^\d+d_/.test(k)) map[`${type}:${k}`] = nv;
        }
      }
      out[key] = map;
    } else if (typeof value === 'string' && !keepString(key) && NUMERIC.test(value)) {
      out[key] = Number(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}
