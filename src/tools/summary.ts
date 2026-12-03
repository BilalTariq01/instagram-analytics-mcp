import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { planIgUserCalls } from '../catalog/validate.js';
import { resolveRange, toYmd } from '../core/dates.js';
import { MetaApiError, toToolError } from '../core/errors.js';
import type { NormalizedMetric } from '../core/normalize.js';
import type { UsageInfo } from '../core/rate-limit.js';
import { actId, fetchAdsInsightRows } from './ads.js';
import { ok, READ_ONLY, tool, type ToolContext } from './context.js';
import { runPageInsights } from './facebook.js';
import { runIgUserInsights } from './instagram.js';

const DAY = 86400;
const MAX_DAYS = 90;
const NOTE =
  'Organic views on Facebook/Instagram already include views driven by ads; paid and organic are shown side by side, never added.';
const FB_METRICS = ['page_media_view', 'page_post_engagements', 'page_daily_follows_unique', 'page_daily_unfollows_unique', 'page_views_total'];
const IG_METRICS = ['views', 'reach', 'total_interactions', 'follows_and_unfollows'];
const ADS_FIELDS = 'spend,impressions,reach,clicks,inline_link_clicks,actions,purchase_roas,account_currency';
const NOT_CONFIGURED = { status: 'not configured' };

type Val = number | null | Record<string, number>;
type Section = Record<string, unknown>;

const validation = (message: string, hint?: string): never => {
  throw new MetaApiError({ category: 'VALIDATION', message, hint });
};

function plainId(value: string | undefined, fallback: string | undefined, name: string): string | undefined {
  const v = value?.trim() || fallback?.trim();
  if (!v) return undefined;
  if (!/^[0-9A-Za-z_]+$/.test(v)) validation(`Invalid ${name} '${v}'.`, 'Ids contain only letters, digits and underscores.');
  return v;
}

/** Sum of a daily series (numbers, or per-key objects such as is_from_ads); falls back to the merged total. */
function seriesSum(m?: NormalizedMetric): Val {
  if (!m) return null;
  if (!m.series?.length) return m.total ?? null;
  const vals = m.series.map((s) => s.value).filter((v): v is number | Record<string, number> => v !== null);
  if (!vals.length) return null;
  if (vals.every((v) => typeof v === 'number')) return (vals as number[]).reduce((a, b) => a + b, 0);
  const sum: Record<string, number> = {};
  for (const v of vals) if (typeof v === 'object') for (const [k, x] of Object.entries(v)) sum[k] = (sum[k] ?? 0) + x;
  return sum;
}

/** A single headline number, or per-chunk totals when Meta's unique metric could not be summed. */
function headline(m?: NormalizedMetric & { chunks?: unknown[] }): unknown {
  if (!m) return null;
  return m.chunks ? { chunks: m.chunks } : (m.series ? seriesSum(m) : (m.total ?? null));
}

export function registerSummaryTool(server: McpServer, ctx: ToolContext): void {
  const { config } = ctx;

  async function facebook(pid: string, range: { since: number; until: number }, usages: UsageInfo[]): Promise<{ data: Section; warnings: string[] }> {
    const opts = { period: 'day', range };
    const [main, split] = await Promise.all([
      runPageInsights(ctx, pid, `${pid}/insights`, 'page', [{ metrics: FB_METRICS }], usages, false, opts),
      runPageInsights(ctx, pid, `${pid}/insights`, 'page', [{ metrics: ['page_media_view'], breakdown: 'is_from_ads' }], usages, false, opts),
    ]);
    const data: Section = {};
    for (const name of FB_METRICS) data[name] = seriesSum((main.data as Record<string, NormalizedMetric>)[name]);
    const byAds = seriesSum(((split.data as any).is_from_ads ?? {}).page_media_view);
    const warnings = [...main.warnings, ...split.warnings.filter((w) => !main.warnings.includes(w))];
    if (byAds && typeof byAds === 'object' && ('true' in byAds || 'false' in byAds)) {
      data.page_media_view_split = { paid: byAds.true ?? 0, organic: byAds.false ?? 0 };
    } else {
      warnings.push('paid/organic split unavailable: page_media_view by is_from_ads did not return true/false values');
    }
    return { data, warnings };
  }

  async function instagram(id: string, range: { since: number; until: number }, usages: UsageInfo[]): Promise<{ data: Section; warnings: string[] }> {
    const main = planIgUserCalls(IG_METRICS, {});
    const byType = planIgUserCalls(['views'], { breakdown: 'media_product_type' });
    const [a, b] = await Promise.all([
      runIgUserInsights(ctx, id, main.calls, range, usages, false),
      runIgUserInsights(ctx, id, byType.calls, range, usages, false),
    ]);
    const m = a.data as Record<string, NormalizedMetric>;
    const data: Section = {};
    for (const name of IG_METRICS) data[name] = headline(m[name]);
    const rows = (b.data as Record<string, NormalizedMetric>).views?.breakdown ?? [];
    const ad = rows.filter((r) => r.dimensions.media_product_type === 'AD');
    // The AD share is part of organic `views`; reported next to it, never subtracted or added to ads data.
    data.views_from_ads = ad.length ? ad.reduce((s, r) => s + (r.value ?? 0), 0) : (rows.length ? 0 : null);
    data.views_total = data.views;
    return { data, warnings: [...main.warnings, ...a.warnings, ...byType.warnings, ...b.warnings.filter((w) => !a.warnings.includes(w))] };
  }

  async function paid(account: string, range: { since: number; until: number }, usages: UsageInfo[]): Promise<{ data: Section; warnings: string[] }> {
    // Ads time_range is inclusive of `until`; stop the day before so paid covers [since, until) like organic.
    const time_range = { since: toYmd(range.since), until: toYmd(Math.max(range.since, range.until - DAY)) };
    const [total, platforms] = await Promise.all([
      fetchAdsInsightRows(ctx, account, { fields: ADS_FIELDS, time_range }, usages),
      fetchAdsInsightRows(ctx, account, { fields: ADS_FIELDS, time_range, breakdowns: 'publisher_platform' }, usages),
    ]);
    const strip = ({ date_start, date_stop, account_currency, publisher_platform, ...rest }: Record<string, unknown>) => rest;
    const by_platform = Object.fromEntries(platforms.map((r) => [String(r.publisher_platform), strip(r)]));
    // The account total never falls back to a platform row; platform rows may still supply the currency.
    const row = total[0];
    const currency = (row ?? platforms[0])?.account_currency ?? null;
    const warnings = row ? [] : ['no paid total returned (Meta can lag; check the date range and that the account had delivery)'];
    return {
      data: { ad_account_id: account, currency, total: row ? strip(row) : {}, by_platform },
      warnings,
    };
  }

  server.registerTool(
    'meta_get_performance_summary',
    {
      title: 'Get performance summary',
      description:
        'Headline numbers side by side: Facebook Page, Instagram account and ads for one date range (default last 28 days, max 90). source: organic, paid or all. Ids fall back only to FACEBOOK_PAGE_ID, INSTAGRAM_ACCOUNT_ID and META_AD_ACCOUNT_ID; nothing is discovered. Organic and paid are never added together. Every section covers since up to, but not including, until.',
      inputSchema: {
        source: z.enum(['organic', 'paid', 'all']).optional().default('all'),
        since: z.union([z.string(), z.number()]).optional().describe('YYYY-MM-DD or unix seconds'),
        until: z.union([z.string(), z.number()]).optional().describe('YYYY-MM-DD or unix seconds'),
        page_id: z.string().optional().describe('Default: FACEBOOK_PAGE_ID'),
        ig_account_id: z.string().optional().describe('Default: INSTAGRAM_ACCOUNT_ID'),
        ad_account_id: z.string().optional().describe('Default: META_AD_ACCOUNT_ID'),
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { source: 'organic' | 'paid' | 'all'; since?: string | number; until?: string | number; page_id?: string; ig_account_id?: string; ad_account_id?: string }) => {
      const range = resolveRange(a.since, a.until, 28);
      if ((range.until - range.since) / DAY > MAX_DAYS) {
        validation(`Range ${toYmd(range.since)} to ${toYmd(range.until)} is longer than ${MAX_DAYS} days.`, 'Use a shorter range or call the platform insight tools directly.');
      }
      const has = (t: 'facebook' | 'instagram' | 'ads') => config.toolsets.includes(t);
      const wantOrganic = a.source !== 'paid';
      const wantPaid = a.source !== 'organic' && has('ads');
      const usages: UsageInfo[] = [];
      const warnings: string[] = [];

      const run = async (key: string, id: string | undefined, fn: (id: string) => Promise<{ data: Section; warnings: string[] }>): Promise<[string, Section]> => {
        if (!id) return [key, NOT_CONFIGURED];
        const r = await Promise.allSettled([fn(id)]);
        if (r[0].status === 'fulfilled') {
          warnings.push(...r[0].value.warnings.map((w) => `${key}: ${w}`));
          return [key, r[0].value.data];
        }
        return [key, { error: toToolError(r[0].reason, ctx.secrets) }];
      };

      const tasks: Array<Promise<[string, Section]>> = [];
      if (wantOrganic && has('facebook')) tasks.push(run('facebook', plainId(a.page_id, config.defaults.pageId, 'page_id'), (id) => facebook(id, range, usages)));
      if (wantOrganic && has('instagram')) tasks.push(run('instagram', plainId(a.ig_account_id, config.defaults.igAccountId, 'ig_account_id'), (id) => instagram(id, range, usages)));
      const adId = wantPaid ? plainId(a.ad_account_id, config.defaults.adAccountId, 'ad_account_id') : undefined;
      if (wantPaid) tasks.push(run('paid', adId && actId(adId), (id) => paid(id, range, usages)));

      const results = Object.fromEntries(await Promise.all(tasks));
      const { paid: paidSection, ...organic } = results;
      const data = {
        range: { since: toYmd(range.since), until: toYmd(range.until) },
        ...(Object.keys(organic).length > 0 && { organic }),
        ...(paidSection && { paid: paidSection }),
        notes: [NOTE],
      };
      const top = usages.reduce<UsageInfo | undefined>((x, u) => (!x || u.maxPct > x.maxPct ? u : x), undefined);
      return ok(ctx, data, { warnings, _meta: { api_version: config.apiVersion } }, top);
    }),
  );
}
