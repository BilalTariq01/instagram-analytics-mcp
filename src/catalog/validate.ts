import { MetaApiError } from '../core/errors.js';
import { IG_MEDIA_METRICS, IG_USER_METRICS } from './instagram.js';
import { PAGE_METRICS, POST_METRICS, REMOVED_PATTERNS, VIDEO_METRICS } from './facebook.js';
import { ADS_ATTRIBUTION_WINDOWS, ADS_BREAKDOWNS, ADS_DATE_PRESETS, ADS_DEFAULT_FIELDS, ADS_FIELDS } from './ads.js';
import type { AdsInsightsInput } from './ads.js';
import type { IgMediaKind, MetricDef, MetricObject } from './types.js';

export function allMetrics(object: MetricObject): MetricDef[] {
  switch (object) {
    case 'ig_user': return IG_USER_METRICS;
    case 'ig_media': return IG_MEDIA_METRICS;
    case 'page': return PAGE_METRICS;
    case 'post': return POST_METRICS;
    case 'video': return VIDEO_METRICS;
    case 'ads': return ADS_FIELDS;
    default: return [];
  }
}

const norm = (s: string): string => s.trim().toLowerCase();

export function lookupMetric(object: MetricObject, name: string): MetricDef | undefined {
  const n = norm(name);
  return allMetrics(object).find((m) => m.name === n);
}

function removedMessage(name: string, removedOn: string, replacement?: string, kind: 'Metric' | 'Breakdown' | 'Field' = 'Metric'): string {
  if (removedOn === 'unknown') {
    return replacement
      ? `${kind} '${name}' was removed by Meta (date unverified); use '${replacement}' instead.`
      : `${kind} '${name}' was removed by Meta (date unverified); no direct replacement.`;
  }
  return replacement
    ? `${kind} '${name}' was removed by Meta on ${removedOn}; use '${replacement}' instead.`
    : `${kind} '${name}' was removed by Meta on ${removedOn}; no direct replacement.`;
}

function reject(message: string, hint?: string): never {
  throw new MetaApiError({ category: 'VALIDATION', message, hint });
}

export function validateMetrics(
  object: MetricObject,
  names: string[],
  opts: { allowUnknown?: boolean; mediaKind?: IgMediaKind; period?: string } = {},
): { metrics: string[]; warnings: string[] } {
  const metrics: string[] = [];
  const warnings: string[] = [];
  const kind = opts.mediaKind === 'CAROUSEL_ALBUM' ? 'FEED' : opts.mediaKind;
  if (object === 'ig_media' && opts.mediaKind === 'CAROUSEL_ALBUM') {
    warnings.push('carousel insights unverified: the parent is queried as FEED; children have no insights');
  }
  for (const raw of names) {
    const name = norm(raw);
    if (metrics.includes(name)) continue;
    const def = lookupMetric(object, name);
    if (!def) {
      const p = REMOVED_PATTERNS.find((r) => r.object === object && r.pattern.test(name));
      if (p) reject(removedMessage(name, p.removedOn, p.replacement));
      if (!opts.allowUnknown) {
        reject(`Unknown metric '${name}' for ${object}.`, 'Use meta_list_metrics to list valid metrics, or pass allow_unknown_metrics: true.');
      }
      warnings.push(`'${name}' is not in the catalog; passed through unchecked`);
      metrics.push(name);
      continue;
    }
    if (def.status === 'deprecated') {
      reject(removedMessage(name, def.removedOn ?? 'an unknown date', def.replacement));
    }
    if (object === 'ig_media' && kind && def.mediaKinds && !def.mediaKinds.includes(kind)) {
      reject(`Metric '${name}' is not available for ${opts.mediaKind}.`, `Available for: ${def.mediaKinds.join(', ')}.`);
    }
    if (opts.period && def.periods && !def.periods.includes(opts.period)) {
      reject(`Metric '${name}' does not support period '${opts.period}'.`, `Supported periods: ${def.periods.join(', ')}.`);
    }
    if (def.requires?.sharedToFacebook) {
      warnings.push(`'${name}' errors if the media was not shared to Facebook`);
    }
    if (def.status === 'unverified') {
      warnings.push(`'${name}' is unverified against the live API; results may error or be empty`);
    }
    metrics.push(name);
  }
  return { metrics, warnings };
}

export interface IgUserCall {
  metrics: string[];
  metricType: 'time_series' | 'total_value';
  period: string;
  breakdown?: string;
  timeframe?: string;
}

const TIMEFRAMES = ['this_week', 'this_month'];

export function planIgUserCalls(
  metrics: string[],
  opts: { breakdown?: string; metricType?: 'time_series' | 'total_value'; timeframe?: string },
): { calls: IgUserCall[]; warnings: string[] } {
  const warnings: string[] = [];
  const calls: IgUserCall[] = [];
  const meta = (m: string) => lookupMetric('ig_user', m);
  const demo = metrics.filter((m) => meta(m)?.requires?.timeframe);
  const lifetimeOnly = metrics.filter((m) => !demo.includes(m) && meta(m)?.periods?.length === 1 && meta(m)?.periods?.[0] === 'lifetime');
  const seriesOnly = metrics.filter(
    (m) => !demo.includes(m) && !lifetimeOnly.includes(m) && meta(m)?.metricTypes?.length === 1 && meta(m)?.metricTypes?.[0] === 'time_series',
  );
  const rest = metrics.filter((m) => !demo.includes(m) && !lifetimeOnly.includes(m) && !seriesOnly.includes(m));

  if (opts.timeframe && !TIMEFRAMES.includes(opts.timeframe)) {
    reject(`Invalid timeframe '${opts.timeframe}'; must be this_week|this_month.`);
  }
  if (opts.timeframe && !demo.length) {
    warnings.push(`timeframe '${opts.timeframe}' ignored: only demographics metrics use it`);
  }

  if (opts.breakdown) {
    const withB = rest.filter((m) => meta(m)?.breakdowns?.includes(opts.breakdown!));
    const without = rest.filter((m) => !withB.includes(m));
    for (const m of without) warnings.push(`\`${m}\` does not support breakdown \`${opts.breakdown}\`; fetched without it`);
    if (withB.length) {
      if (opts.metricType === 'time_series') warnings.push('breakdowns require total_value; metric_type time_series ignored for the breakdown call');
      calls.push({ metrics: withB, metricType: 'total_value', period: 'day', breakdown: opts.breakdown });
    }
    if (without.length) calls.push(...plainCalls(without, opts.metricType, warnings));
    for (const m of [...lifetimeOnly, ...seriesOnly]) warnings.push(`\`${m}\` does not support breakdown \`${opts.breakdown}\`; fetched without it`);
  } else if (rest.length) {
    calls.push(...plainCalls(rest, opts.metricType, warnings));
  }

  if (lifetimeOnly.length) calls.push({ metrics: lifetimeOnly, metricType: 'total_value', period: 'lifetime' });
  if (seriesOnly.length) {
    if (opts.metricType === 'total_value') {
      warnings.push(`\`${seriesOnly.join('`, `')}\` only supports time_series; fetched as time_series`);
    }
    calls.push({ metrics: seriesOnly, metricType: 'time_series', period: 'day' });
  }

  for (const m of demo) {
    const b = meta(m)?.breakdowns ?? [];
    const useB = opts.breakdown && b.includes(opts.breakdown) ? opts.breakdown : 'country';
    if (opts.breakdown && useB !== opts.breakdown) {
      warnings.push(`\`${m}\` does not support breakdown \`${opts.breakdown}\`; using \`country\``);
    }
    calls.push({ metrics: [m], metricType: 'total_value', period: 'lifetime', timeframe: opts.timeframe ?? 'this_month', breakdown: useB });
  }
  return { calls, warnings };
}

function plainCalls(
  metrics: string[],
  metricType: 'time_series' | 'total_value' = 'total_value',
  warnings: string[],
): IgUserCall[] {
  if (metricType === 'total_value') return [{ metrics, metricType, period: 'day' }];
  const ts = metrics.filter((m) => lookupMetric('ig_user', m)?.metricTypes?.includes('time_series'));
  const tv = metrics.filter((m) => !ts.includes(m));
  for (const m of tv) warnings.push(`\`${m}\` does not support time_series; fetched as total_value`);
  const out: IgUserCall[] = [];
  if (ts.length) out.push({ metrics: ts, metricType: 'time_series', period: 'day' });
  if (tv.length) out.push({ metrics: tv, metricType: 'total_value', period: 'day' });
  return out;
}

export function defaultIgMediaMetrics(kind: IgMediaKind): string[] {
  const base = ['views', 'reach', 'total_interactions'];
  switch (kind) {
    case 'STORY': return [...base, 'shares', 'follows', 'profile_visits', 'navigation', 'replies'];
    case 'REELS': return [...base, 'likes', 'comments', 'saved', 'shares', 'ig_reels_avg_watch_time', 'ig_reels_video_view_total_time'];
    default: return [...base, 'likes', 'comments', 'saved', 'shares'];
  }
}

export function defaultPageMetrics(): string[] {
  return ['page_media_view', 'page_total_media_view_unique', 'page_post_engagements', 'page_follows', 'page_daily_follows_unique', 'page_daily_unfollows_unique', 'page_views_total'];
}

export function defaultPostMetrics(): string[] {
  return ['post_media_view', 'post_total_media_view_unique', 'post_clicks', 'post_reactions_by_type_total'];
}

const SINGLE_ONLY = ['mmm', 'country', 'region', 'comscore_market', 'product_id', 'hourly_stats_aggregated_by_advertiser_time_zone',
  'hourly_stats_aggregated_by_audience_time_zone', 'frequency_value', 'pa_creator_ig_handle'];
const HOURLY = ['hourly_stats_aggregated_by_advertiser_time_zone', 'hourly_stats_aggregated_by_audience_time_zone'];
const ASSET_ALLOWED = ['impressions', 'clicks', 'spend', 'reach', 'actions', 'action_values'];
const IDENTITY = ['account_currency', 'date_start', 'date_stop'];
function defaultAdsFields(breakdowns: string[]): string[] {
  if (breakdowns.some((b) => b.endsWith('_asset'))) return [...ASSET_ALLOWED];
  if (breakdowns.includes('frequency_value')) return ['reach', 'account_currency'];
  if (breakdowns.some((b) => HOURLY.includes(b))) return ADS_DEFAULT_FIELDS.filter((n) => n !== 'reach' && n !== 'frequency');
  return [...ADS_DEFAULT_FIELDS];
}
export const ADS_ACTION_BREAKDOWNS = ['action_type', 'action_device', 'action_destination', 'action_target_id', 'action_reaction',
  'action_video_sound', 'action_video_type', 'action_carousel_card_id', 'action_carousel_card_name', 'conversion_destination'];
const OPT_IN = 'returns empty data unless the account has opted in in Ads Manager (required per account since 2026-08-06)';

export function validateAdsRequest(
  input: AdsInsightsInput,
  opts: { now?: Date; async?: boolean } = {},
): { fields: string[]; breakdowns: string[]; warnings: string[] } {
  const warnings: string[] = [];
  const dedupe = (xs: string[] | undefined): string[] => [...new Set((xs ?? []).map(norm))];

  const explicit = dedupe(input.fields);
  for (const name of explicit) {
    const def = ADS_FIELDS.find((m) => m.name === name);
    if (!def) warnings.push(`'${name}' is not in the ads catalog; passed through unchecked`);
    else if (def.status === 'deprecated') reject(removedMessage(name, def.removedOn ?? 'an unknown date', def.replacement, 'Field'));
    else if (def.status === 'unverified') warnings.push(`'${name}' is unverified against the live API; results may error or be empty`);
  }

  const breakdowns = dedupe(input.breakdowns);
  for (const b of breakdowns) {
    if (b === 'mmm' && !opts.async) reject("Breakdown 'mmm' is only available through async reports.", 'Use ads_create_insights_report (async) for mmm.');
    const def = ADS_BREAKDOWNS.find((x) => x.name === b);
    if (!def) reject(`Unknown ads breakdown '${b}'.`, `Valid breakdowns: ${ADS_BREAKDOWNS.filter((x) => x.status !== 'deprecated').map((x) => x.name).join(', ')}.`);
    if (def.status === 'deprecated') reject(removedMessage(b, def.removedOn ?? 'an unknown date', def.replacement, 'Breakdown'));
  }
  for (const raw of input.actionBreakdowns ?? []) {
    const ab = norm(raw);
    if (!ADS_ACTION_BREAKDOWNS.includes(ab)) reject(`Unknown action_breakdown '${ab}'.`, `Valid action_breakdowns: ${ADS_ACTION_BREAKDOWNS.join(', ')}.`);
  }
  const fields = explicit.length ? explicit : defaultAdsFields(breakdowns);
  if (breakdowns.length > 1) {
    const single = breakdowns.find((b) => SINGLE_ONLY.includes(b));
    if (single) reject(`Breakdown '${single}' must be used alone, not combined with ${breakdowns.filter((b) => b !== single).join(', ')}.`);
  }
  if (breakdowns.includes('impression_device')) {
    const actionDevice = (input.actionBreakdowns ?? []).map(norm).includes('action_device');
    if (!breakdowns.includes('publisher_platform') && !actionDevice) {
      reject("Breakdown 'impression_device' cannot be used alone.", 'Combine it with publisher_platform or action_device.');
    }
    warnings.push(`'impression_device' ${OPT_IN}`);
  }
  const isVideo = (n: string) => n.startsWith('video_');
  const isUnique = (n: string) => n.startsWith('unique_') || n.startsWith('cost_per_unique_');
  const hourly = breakdowns.find((b) => HOURLY.includes(b));
  if (hourly) {
    const bad = fields.filter((n) => n === 'reach' || n === 'frequency' || isUnique(n) || isVideo(n));
    if (bad.length) warnings.push(`hourly breakdowns do not support reach, frequency, unique_* or video_* fields (${bad.join(', ')}); expect errors or empty values`);
  }
  if (breakdowns.includes('hourly_stats_aggregated_by_audience_time_zone')) warnings.push(`'hourly_stats_aggregated_by_audience_time_zone' ${OPT_IN}`);
  if (breakdowns.includes('frequency_value')) {
    if (!fields.includes('reach')) reject("Breakdown 'frequency_value' only supports the 'reach' field.", "Add 'reach' to fields.");
    const extra = explicit.filter((n) => n !== 'reach' && !IDENTITY.includes(n) && !/_(id|name)$/.test(n));
    if (extra.length) warnings.push(`frequency_value supports only reach; other fields may be empty or rejected (${extra.join(', ')})`);
    warnings.push(`'frequency_value' ${OPT_IN}`);
  }
  if (breakdowns.includes('region')) {
    const bad = fields.filter(isVideo);
    if (bad.length) reject(`Breakdown 'region' cannot be combined with video fields (${bad.join(', ')}).`);
  }
  const asset = breakdowns.find((b) => b.endsWith('_asset'));
  if (asset) {
    const bad = explicit.filter((n) => !ASSET_ALLOWED.includes(n));
    if (bad.length) reject(`Asset breakdown '${asset}' does not support fields: ${bad.join(', ')}.`, `Allowed fields: ${ASSET_ALLOWED.join(', ')}.`);
  }

  for (const raw of input.attributionWindows ?? []) {
    const w = norm(raw);
    if (w === '7d_view' || w === '28d_view') reject(`Attribution window '${w}' returns no data since 2026-01-12.`, `Valid windows: ${ADS_ATTRIBUTION_WINDOWS.join(', ')}.`);
    if (!ADS_ATTRIBUTION_WINDOWS.includes(w)) reject(`Unknown attribution window '${w}'.`, `Valid windows: ${ADS_ATTRIBUTION_WINDOWS.join(', ')}.`);
  }

  if (input.datePreset !== undefined) {
    const p = norm(input.datePreset);
    if (p === 'lifetime') reject("date_preset 'lifetime' is not valid for ads insights.", "Use 'maximum'.");
    if (!ADS_DATE_PRESETS.includes(p)) reject(`Unknown date_preset '${p}'.`, `Valid presets: ${ADS_DATE_PRESETS.join(', ')}.`);
  }

  if (input.timeRange) {
    const { since, until } = input.timeRange;
    const parse = (label: string, val: string): Date => {
      const d = new Date(`${val}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(val) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== val) {
        reject(`timeRange.${label} '${val}' is not a valid YYYY-MM-DD date.`);
      }
      return d;
    };
    const sinceD = parse('since', since);
    const untilD = parse('until', until);
    if (sinceD.getTime() > untilD.getTime()) reject(`timeRange.since ${since} is after until ${until}.`);
    const limit = new Date(opts.now ?? new Date());
    limit.setUTCMonth(limit.getUTCMonth() - 37);
    if (sinceD.getTime() < limit.getTime()) {
      reject(`timeRange.since ${since} is older than 37 months.`, 'Ads insights history is limited to the last 37 months (Meta error 3018). Use a more recent start date.');
    }
  }

  return { fields, breakdowns, warnings };
}
