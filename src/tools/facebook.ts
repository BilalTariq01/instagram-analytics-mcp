import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { defaultPageMetrics, defaultPostMetrics, lookupMetric, validateMetrics } from '../catalog/validate.js';
import type { MetricObject } from '../catalog/types.js';
import { resolveRange, splitRange, toUnix, toYmd } from '../core/dates.js';
import { MetaApiError } from '../core/errors.js';
import { mergeChunked, normalizeInsights, type NormalizedMetric } from '../core/normalize.js';
import { paginate } from '../core/paginate.js';
import type { UsageInfo } from '../core/rate-limit.js';
import { ok, READ_ONLY, tool, type ToolContext } from './context.js';

const NO_DATA =
  'no data returned (Meta can lag up to 48h; insights need 100+ followers/likes)';
const PAGE_FIELDS =
  'id,name,about,category,category_list,fan_count,followers_count,link,website,phone,emails,single_line_address,verification_status,picture';
const POST_FIELDS =
  'id,message,created_time,permalink_url,full_picture,status_type,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)';
const VIDEO_FIELDS = 'id,title,description,created_time,length,permalink_url,views';

export const FB_REEL_METRICS = [
  'blue_reels_play_count', 'fb_reels_total_plays', 'post_video_avg_time_watched',
  'post_video_view_time', 'post_video_followers', 'post_video_social_actions',
];
export const FB_VIDEO_METRICS = [
  'total_video_views', 'total_video_views_organic', 'total_video_views_paid',
  'total_video_complete_views', 'total_video_avg_time_watched', 'total_video_view_total_time',
];

const validation = (message: string, hint?: string): never => {
  throw new MetaApiError({ category: 'VALIDATION', message, hint });
};

function pathId(value: string, name: string): string {
  const v = value.trim();
  if (!/^[0-9A-Za-z_]+$/.test(v)) validation(`Invalid ${name} '${value}'.`, 'Ids contain only letters, digits and underscores.');
  return v;
}

interface Call { metrics: string[]; breakdown?: string }

/** One call per requested breakdown; metrics supporting none of them are fetched once without a breakdown. */
function planCalls(object: MetricObject, metrics: string[], breakdowns: string[]): { calls: Call[]; warnings: string[] } {
  if (!breakdowns.length) return { calls: [{ metrics }], warnings: [] };
  const calls: Call[] = [];
  const warnings: string[] = [];
  const supports = (m: string, b: string) => lookupMetric(object, m)?.breakdowns?.includes(b) === true;
  for (const b of breakdowns) {
    const withB = metrics.filter((m) => supports(m, b));
    if (withB.length) calls.push({ metrics: withB, breakdown: b });
  }
  const plain = metrics.filter((m) => !breakdowns.some((b) => supports(m, b)));
  if (plain.length) calls.push({ metrics: plain });
  for (const m of metrics) {
    const missing = breakdowns.filter((b) => !supports(m, b));
    if (missing.length === breakdowns.length) warnings.push(`${m} does not support breakdown ${missing.join(', ')}; fetched without it`);
    else if (missing.length) warnings.push(`${m} not split by ${missing.join(', ')}`);
  }
  return { calls, warnings };
}

export function pagesOf(ctx: ToolContext): NonNullable<ToolContext['pages']> {
  return ctx.pages ?? validation('Facebook Page access needs a Facebook or Instagram token', 'Set META_ACCESS_TOKEN or FACEBOOK_ACCESS_TOKEN.');
}

/** Scopes every request to a Page by using that Page's token. */
export async function pageGetFor<T = any>(
  ctx: ToolContext, pid: string, path: string, params: Record<string, string | number>, usages: UsageInfo[],
): Promise<T> {
  const apiVersion = ctx.config.apiVersionFor.facebook;
  const token = await pagesOf(ctx).getPageToken(pid);
  const res = await ctx.graph.request<T>({ path, token, params, apiVersion });
  usages.push(res.usage);
  return res.body;
}

/** Runs planned Page/post/video insights calls, chunking ranged calls into 90 day windows and merging. */
export async function runPageInsights(
  ctx: ToolContext, pid: string, path: string, object: MetricObject, calls: Call[], usages: UsageInfo[], raw: boolean,
  opts: { period?: string; range?: { since: number; until: number } } = {},
) {
  const budget = ctx.budget();
  const warnings: string[] = [];
  const rawBodies: unknown[] = [];
  const out: Array<{ breakdown?: string; result: Record<string, NormalizedMetric> }> = [];
  let continuation: { since: string } | undefined;
  let expired = false;
  let fetched = 0;
  for (const call of calls) {
    const windows = opts.range ? splitRange(opts.range.since, opts.range.until, 90) : [undefined];
    const chunks: Array<{ since: number; until: number; result: Record<string, NormalizedMetric> }> = [];
    for (const w of windows) {
      // The first chunk always runs so the call makes progress; later chunks stop at the budget.
      if (expired || (fetched > 0 && budget.expired())) {
        if (!expired) {
          warnings.push('time budget reached; results are partial');
          // Only ranged calls can resume from a date.
          if (w) continuation = { since: toYmd(w.since) };
        }
        expired = true;
        break;
      }
      fetched++;
      const body = await pageGetFor<{ data?: unknown[] }>(ctx, pid, path, {
        metric: call.metrics.join(','),
        ...(opts.period && { period: opts.period }),
        ...(w && { since: w.since, until: w.until }),
        ...(call.breakdown && { breakdown: call.breakdown }),
      }, usages);
      if (raw) rawBodies.push(body);
      chunks.push({ since: w?.since ?? 0, until: w?.until ?? 0, result: normalizeInsights(body.data ?? []) });
    }
    const merged = mergeChunked(chunks, (m) => lookupMetric(object, m)?.aggregation);
    warnings.push(...merged.warnings);
    out.push({ breakdown: call.breakdown, result: merged.result });
  }
  const nothing = out.every((o) => Object.keys(o.result).length === 0);
  if (nothing) warnings.push(NO_DATA);
  // Without a breakdown the result is flat; with breakdowns each call is labelled (never added together).
  const labelled = out.some((o) => o.breakdown);
  const data = labelled
    ? Object.fromEntries(out.map((o) => [o.breakdown ?? 'unsplit', o.result]))
    : (out[0]?.result ?? {});
  return { data: { ...data, ...(raw && { _raw: rawBodies }) }, warnings, continuation };
}

export function registerFacebookTools(server: McpServer, ctx: ToolContext): void {
  const { config } = ctx;
  const apiVersion = config.apiVersionFor.facebook;

  const finish = (
    data: unknown, usages: UsageInfo[],
    extra: { warnings?: string[]; paging?: { next_cursor?: string; continuation?: { since: string } } } = {},
  ) => {
    const top = usages.reduce<UsageInfo | undefined>((a, u) => (!a || u.maxPct > a.maxPct ? u : a), undefined);
    return ok(ctx, data, { ...extra, _meta: { api_version: apiVersion } }, top);
  };

  const resolver = (): NonNullable<ToolContext['pages']> => pagesOf(ctx);

  const pageGet = <T = any>(pid: string, path: string, params: Record<string, string | number>, usages: UsageInfo[]): Promise<T> =>
    pageGetFor<T>(ctx, pid, path, params, usages);

  const runInsights = (...args: Parameters<typeof runPageInsights> extends [any, ...infer R] ? R : never) =>
    runPageInsights(ctx, ...args);

  /** Page id: explicit arg, else prefix of `{page}_{object}`, else FACEBOOK_PAGE_ID, else the only page. */
  async function pageId(explicit?: string, objectId?: string): Promise<string> {
    const prefix = objectId?.includes('_') ? objectId.split('_')[0] : undefined;
    const given = explicit?.trim() || prefix || config.defaults.pageId;
    if (given) return pathId(given, 'page_id');
    const pages = await resolver().listPages();
    if (pages.length === 0) return validation('No Facebook Pages found for this token.', 'Pass page_id, or check pages_show_list permission.');
    if (pages.length > 1) {
      return validation(`Several Pages are available: ${pages.map((p) => `${p.id} (${p.name})`).join(', ')}. Pass page_id.`, 'Set FACEBOOK_PAGE_ID to choose a default.');
    }
    return pages[0].id;
  }


  const pageArg = z.string().optional().describe('Facebook Page id (default: FACEBOOK_PAGE_ID or the only Page)');
  const limit = (n: number) => z.number().int().min(1).max(500).optional().default(n);
  const cursor = z.string().optional().describe('Paging cursor from a previous call');
  const paging = (next?: string) => (next ? { next_cursor: next } : undefined);
  const cursorParam = (after?: string) => (after ? { after } : {});
  const date = (d: string) => z.union([z.string(), z.number()]).optional().describe(d);
  const given = (v?: string | number): v is string | number => v !== undefined && v !== '';
  const breakdownsOf = (a: { split_paid_organic?: boolean; split_followers?: boolean }) => [
    ...(a.split_paid_organic ? ['is_from_ads'] : []),
    ...(a.split_followers ? ['is_from_followers'] : []),
  ];

  server.registerTool(
    'facebook_list_pages',
    {
      title: 'List Facebook Pages',
      description: 'Lists the Facebook Pages this token can see (ids and names only, never tokens).',
      annotations: READ_ONLY,
    },
    tool(ctx, async () => {
      const pages = (await resolver().listPages()).map(({ id, name, category, tasks }) => ({ id, name, category, tasks }));
      return finish(pages, [], { warnings: pages.length ? [] : ['No Facebook Pages visible to this token (needs pages_show_list).'] });
    }),
  );

  server.registerTool(
    'facebook_get_page',
    {
      title: 'Get Facebook Page',
      description: 'Profile fields and follower counts for a Facebook Page.',
      inputSchema: { page_id: pageArg },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { page_id?: string }) => {
      const pid = await pageId(a.page_id);
      const usages: UsageInfo[] = [];
      return finish(await pageGet(pid, pid, { fields: PAGE_FIELDS }, usages), usages);
    }),
  );

  server.registerTool(
    'facebook_get_page_insights',
    {
      title: 'Get Facebook Page insights',
      description:
        'Page insights over a date range (default last 28 days), split into 90 day windows. split_paid_organic uses breakdown is_from_ads and split_followers uses is_from_followers, each as its own call; metrics without breakdown support are fetched without it. Organic and paid are never added together.',
      inputSchema: {
        page_id: pageArg,
        metrics: z.array(z.string()).optional().describe(`Default: ${defaultPageMetrics().join(',')}`),
        period: z.enum(['day', 'week', 'days_28']).optional().default('day'),
        since: date('YYYY-MM-DD or unix seconds'),
        until: date('YYYY-MM-DD or unix seconds'),
        split_paid_organic: z.boolean().optional(),
        split_followers: z.boolean().optional(),
        allow_unknown_metrics: z.boolean().optional(),
        raw: z.boolean().optional().describe('Also return the raw Graph responses'),
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: {
      page_id?: string; metrics?: string[]; period: string; since?: string | number; until?: string | number;
      split_paid_organic?: boolean; split_followers?: boolean; allow_unknown_metrics?: boolean; raw?: boolean;
    }) => {
      const pid = await pageId(a.page_id);
      let names = a.metrics?.length ? a.metrics : defaultPageMetrics();
      const dropWarnings: string[] = [];
      if (!a.metrics?.length) {
        const dropped = names.filter((m) => { const p = lookupMetric('page', m)?.periods; return p && !p.includes(a.period); });
        if (dropped.length) {
          names = names.filter((m) => !dropped.includes(m));
          dropWarnings.push(`${dropped.join(', ')} not available for period ${a.period}; dropped from the default metrics`);
        }
      }
      const v = validateMetrics('page', names, { allowUnknown: a.allow_unknown_metrics, period: a.period });
      const range = resolveRange(a.since, a.until, 28);
      const plan = planCalls('page', v.metrics, breakdownsOf(a));
      const usages: UsageInfo[] = [];
      const r = await runInsights(pid, `${pid}/insights`, 'page', plan.calls, usages, a.raw === true, { period: a.period, range });
      return finish(r.data, usages, {
        warnings: [...dropWarnings, ...v.warnings, ...plan.warnings, ...r.warnings],
        ...(r.continuation && { paging: { continuation: r.continuation } }),
      });
    }),
  );

  server.registerTool(
    'facebook_list_posts',
    {
      title: 'List Facebook Page posts',
      description: 'Posts of a Page from the posts, feed or published_posts edge, with reaction and comment counts. include_insights attaches the default post metrics.',
      inputSchema: {
        page_id: pageArg,
        edge: z.enum(['posts', 'feed', 'published_posts']).optional().default('posts'),
        limit: limit(25),
        since: date('YYYY-MM-DD or unix seconds'),
        until: date('YYYY-MM-DD or unix seconds'),
        include_insights: z.boolean().optional().default(false),
        after: cursor,
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: {
      page_id?: string; edge: string; limit: number; since?: string | number; until?: string | number; include_insights: boolean; after?: string;
    }) => {
      const pid = await pageId(a.page_id);
      if (given(a.since) || given(a.until)) resolveRange(given(a.since) ? a.since : undefined, given(a.until) ? a.until : undefined);
      const fields = a.include_insights ? `${POST_FIELDS},insights.metric(${defaultPostMetrics().join(',')})` : POST_FIELDS;
      const token = await resolver().getPageToken(pid);
      const res = await paginate<Record<string, any>>(
        ctx.graph,
        {
          path: `${pid}/${a.edge}`, token, apiVersion,
          params: {
            fields,
            ...(given(a.since) && { since: toUnix(a.since) }),
            ...(given(a.until) && { until: toUnix(a.until) }),
            ...cursorParam(a.after),
          },
        },
        { limit: a.limit, budget: ctx.budget() },
      );
      const items = res.items.map((p) => (p.insights?.data ? { ...p, insights: normalizeInsights(p.insights.data) } : p));
      const warnings = res.truncated ? [`Results truncated at ${items.length}; pass the cursor in 'after' for more.`] : [];
      return finish(items, [res.usage], { warnings, paging: paging(res.nextCursor) });
    }),
  );

  server.registerTool(
    'facebook_get_post_insights',
    {
      title: 'Get Facebook post insights',
      description: 'Insights for one post. The Page is taken from page_id, else from the prefix of post_id ({page}_{post}). split_paid_organic / split_followers run one call per breakdown.',
      inputSchema: {
        post_id: z.string(),
        page_id: pageArg,
        metrics: z.array(z.string()).optional().describe(`Default: ${defaultPostMetrics().join(',')}`),
        split_paid_organic: z.boolean().optional(),
        split_followers: z.boolean().optional(),
        allow_unknown_metrics: z.boolean().optional(),
        raw: z.boolean().optional(),
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: {
      post_id: string; page_id?: string; metrics?: string[]; split_paid_organic?: boolean;
      split_followers?: boolean; allow_unknown_metrics?: boolean; raw?: boolean;
    }) => {
      const postId = pathId(a.post_id, 'post_id');
      const pid = await pageId(a.page_id, postId);
      const v = validateMetrics('post', a.metrics?.length ? a.metrics : defaultPostMetrics(), { allowUnknown: a.allow_unknown_metrics });
      const plan = planCalls('post', v.metrics, breakdownsOf(a));
      const usages: UsageInfo[] = [];
      const r = await runInsights(pid, `${postId}/insights`, 'post', plan.calls, usages, a.raw === true);
      return finish(r.data, usages, { warnings: [...v.warnings, ...plan.warnings, ...r.warnings] });
    }),
  );

  server.registerTool(
    'facebook_list_videos',
    {
      title: 'List Facebook videos',
      description: 'Videos or reels of a Page.',
      inputSchema: { page_id: pageArg, type: z.enum(['videos', 'reels']).optional().default('videos'), limit: limit(25), after: cursor },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { page_id?: string; type: 'videos' | 'reels'; limit: number; after?: string }) => {
      const pid = await pageId(a.page_id);
      const token = await resolver().getPageToken(pid);
      const res = await paginate<unknown>(
        ctx.graph,
        { path: `${pid}/${a.type === 'reels' ? 'video_reels' : 'videos'}`, token, apiVersion, params: { fields: VIDEO_FIELDS, ...cursorParam(a.after) } },
        { limit: a.limit, budget: ctx.budget() },
      );
      return finish(res.items, [res.usage], { paging: paging(res.nextCursor) });
    }),
  );

  server.registerTool(
    'facebook_get_video_insights',
    {
      title: 'Get Facebook video insights',
      description: `Insights for one video or reel. Defaults: reels (is_reel true) ${FB_REEL_METRICS.join(',')}; videos ${FB_VIDEO_METRICS.join(',')}.`,
      inputSchema: {
        video_id: z.string(),
        page_id: pageArg,
        is_reel: z.boolean().optional(),
        metrics: z.array(z.string()).optional(),
        allow_unknown_metrics: z.boolean().optional(),
        raw: z.boolean().optional(),
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: {
      video_id: string; page_id?: string; is_reel?: boolean; metrics?: string[]; allow_unknown_metrics?: boolean; raw?: boolean;
    }) => {
      const vid = pathId(a.video_id, 'video_id');
      const pid = await pageId(a.page_id, vid);
      const defaults = a.is_reel ? FB_REEL_METRICS : FB_VIDEO_METRICS;
      const v = validateMetrics('video', a.metrics?.length ? a.metrics : defaults, { allowUnknown: a.allow_unknown_metrics });
      const usages: UsageInfo[] = [];
      const r = await runInsights(pid, `${vid}/video_insights`, 'video', [{ metrics: v.metrics }], usages, a.raw === true);
      return finish(r.data, usages, { warnings: [...v.warnings, ...r.warnings] });
    }),
  );

  server.registerTool(
    'facebook_get_comments',
    {
      title: 'Get Facebook comments',
      description: 'Comments on a post or video. The Page is taken from page_id, else from the prefix of a {page}_{post} id.',
      inputSchema: { object_id: z.string(), page_id: pageArg, limit: limit(50), after: cursor },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { object_id: string; page_id?: string; limit: number; after?: string }) => {
      const oid = pathId(a.object_id, 'object_id');
      const pid = await pageId(a.page_id, oid);
      const token = await resolver().getPageToken(pid);
      const res = await paginate<unknown>(
        ctx.graph,
        {
          path: `${oid}/comments`, token, apiVersion,
          params: { fields: 'id,message,from,created_time,like_count,comment_count', filter: 'stream', ...cursorParam(a.after) },
        },
        { limit: a.limit, budget: ctx.budget() },
      );
      return finish(res.items, [res.usage], { paging: paging(res.nextCursor) });
    }),
  );
}
