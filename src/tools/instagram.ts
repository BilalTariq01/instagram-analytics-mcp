import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  defaultIgMediaMetrics,
  lookupMetric,
  planIgUserCalls,
  validateMetrics,
  type IgUserCall,
} from '../catalog/validate.js';
import type { IgMediaKind } from '../catalog/types.js';
import { resolveRange, splitRange, toUnix, toYmd } from '../core/dates.js';
import { MetaApiError, redact } from '../core/errors.js';
import type { GraphRequest } from '../core/graph-client.js';
import { mergeChunked, normalizeInsights, type NormalizedMetric } from '../core/normalize.js';
import { paginate } from '../core/paginate.js';
import type { UsageInfo } from '../core/rate-limit.js';
import { ok, READ_ONLY, tool, type ToolContext } from './context.js';

const NO_DATA =
  'no data returned (Meta can lag up to 48h; insights need 100+ followers/likes)';
const MEDIA_FIELDS =
  'id,caption,media_type,media_product_type,timestamp,permalink,like_count,comments_count,thumbnail_url,media_url';
const DEFAULT_ACCOUNT_METRICS = ['views', 'reach', 'accounts_engaged', 'total_interactions', 'follows_and_unfollows'];
const DAY_SECONDS = 86400;

const validation = (message: string, hint?: string): never => {
  throw new MetaApiError({ category: 'VALIDATION', message, hint });
};

function pathId(value: string, name: string): string {
  const v = value.trim();
  if (!/^[0-9A-Za-z_]+$/.test(v)) validation(`Invalid ${name} '${value}'.`, 'Ids contain only letters, digits and underscores.');
  return v;
}

const maxUsage = (usages: UsageInfo[]): UsageInfo | undefined =>
  usages.reduce<UsageInfo | undefined>((a, u) => (!a || u.maxPct > a.maxPct ? u : a), undefined);

function mediaKind(m: { media_type?: string; media_product_type?: string }): IgMediaKind {
  if (m.media_product_type === 'REELS') return 'REELS';
  if (m.media_product_type === 'STORY') return 'STORY';
  return m.media_type === 'CAROUSEL_ALBUM' ? 'CAROUSEL_ALBUM' : 'FEED';
}

const round4 = (n: number): number => Math.round(n * 10000) / 10000;

/** Runs planned user-insights calls; chunks ranged calls into 30 day windows and merges. */
export async function runIgUserInsights(
  ctx: ToolContext,
  id: string,
  calls: IgUserCall[],
  range: { since: number; until: number },
  usages: UsageInfo[],
  raw: boolean,
) {
  const token = ctx.config.tokens.instagram as string;
  const apiVersion = ctx.config.apiVersionFor.instagram;
  const budget = ctx.budget();
  const warnings: string[] = [];
  const chunks: Array<{ since: number; until: number; result: Record<string, NormalizedMetric> }> = [];
  const rawBodies: unknown[] = [];
  let continuation: { since: string } | undefined;
  let expired = false;
  for (const call of calls) {
    if (expired) break;
    const ranged = call.period !== 'lifetime' && !call.timeframe;
    const windows = ranged ? splitRange(range.since, range.until, 30) : [range];
    const hasTypes = call.metrics.some((m) => lookupMetric('ig_user', m)?.metricTypes?.length);
    for (const w of windows) {
      // The first chunk always runs so every call makes progress; later chunks stop at the budget.
      if (chunks.length > 0 && budget.expired()) {
        warnings.push('time budget reached; results are partial');
        // Only ranged calls can resume from a date.
        if (ranged) continuation = { since: toYmd(w.since) };
        expired = true;
        break;
      }
      const res = await ctx.graph.request<{ data?: unknown[] }>({ path: `${id}/insights`, token, apiVersion, params: {
        metric: call.metrics.join(','),
        period: call.period,
        ...(hasTypes && { metric_type: call.metricType }),
        ...(call.breakdown && { breakdown: call.breakdown }),
        ...(call.timeframe && { timeframe: call.timeframe }),
        ...(ranged && { since: w.since, until: w.until }),
      } });
      usages.push(res.usage);
      const body = res.body;
      if (raw) rawBodies.push(body);
      chunks.push({ since: w.since, until: w.until, result: normalizeInsights(body.data ?? []) });
    }
  }
  const merged = mergeChunked(chunks, (m) => lookupMetric('ig_user', m)?.aggregation);
  warnings.push(...merged.warnings);
  if (Object.keys(merged.result).length === 0) warnings.push(NO_DATA);
  return { data: merged.result, warnings, raw: raw ? rawBodies : undefined, continuation };
}

export function registerInstagramTools(server: McpServer, ctx: ToolContext): void {
  const { config } = ctx;
  const token = config.tokens.instagram as string;
  const apiVersion = config.apiVersionFor.instagram;

  const get = async <T = any>(path: string, params: GraphRequest['params'], usages: UsageInfo[]): Promise<T> => {
    const res = await ctx.graph.request<T>({ path, token, params, apiVersion });
    usages.push(res.usage);
    return res.body;
  };
  const finish = (
    data: unknown,
    usages: UsageInfo[],
    extra: { warnings?: string[]; paging?: { next_cursor?: string; continuation?: { since: string } } } = {},
  ) => ok(ctx, data, { ...extra, _meta: { api_version: apiVersion } }, maxUsage(usages));

  async function accountId(value?: string): Promise<string> {
    const given = value?.trim() || config.defaults.igAccountId;
    if (given) return pathId(given, 'account_id');
    const linked = ((await ctx.igPages?.listPages()) ?? []).filter((p) => p.instagram);
    if (linked.length === 0) {
      return validation('no Instagram professional account linked to your Pages', 'Link an Instagram professional account to a Facebook Page, or pass account_id.');
    }
    if (linked.length > 1) {
      const list = linked.map((p) => `${p.instagram!.id} (@${p.instagram!.username ?? '?'})`).join(', ');
      return validation(`Several Instagram accounts are linked: ${list}. Pass account_id.`, 'Set INSTAGRAM_ACCOUNT_ID to choose a default.');
    }
    return linked[0].instagram!.id;
  }

  const batchKind = (k: IgMediaKind): IgMediaKind => (k === 'CAROUSEL_ALBUM' ? 'FEED' : k);

  /** Attaches insights (or insights_error) to items using one Graph batch. */
  async function attachInsights(items: Array<Record<string, any>>, usages: UsageInfo[]): Promise<void> {
    if (!items.length) return;
    const kinds = items.map((m) => batchKind(mediaKind(m)));
    const reqs = items.map((m, i) => ({
      relative_url: `${m.id}/insights?metric=${defaultIgMediaMetrics(kinds[i]).join(',')}`,
    }));
    const results = await ctx.graph.batch(token, reqs, apiVersion);
    results.forEach((r, i) => {
      if (r.ok) {
        const data = (r.body as { data?: unknown[] } | undefined)?.data ?? [];
        items[i].insights = normalizeInsights(data);
      } else if (r.error.code === 10 && kinds[i] === 'STORY') {
        items[i].insights_error = 'fewer than 5 viewers or expired';
      } else {
        items[i].insights_error = redact(r.error.message, ctx.secrets);
      }
    });
  }

  const userInsights = (id: string, calls: IgUserCall[], range: { since: number; until: number }, usages: UsageInfo[], raw: boolean) =>
    runIgUserInsights(ctx, id, calls, range, usages, raw);

  const account = z.string().optional().describe('Instagram account id (default: INSTAGRAM_ACCOUNT_ID or the only linked account)');
  const limit = (n: number) => z.number().int().min(1).max(500).optional().default(n);
  const cursor = z.string().optional().describe('Paging cursor from a previous call');
  const pageParams = (after?: string) => (after ? { after } : {});
  const date = (d: string) => z.union([z.string(), z.number()]).optional().describe(d);

  server.registerTool(
    'instagram_list_accounts',
    {
      title: 'List Instagram accounts',
      description: 'Lists the Instagram professional accounts linked to the Facebook Pages this token can see.',
      annotations: READ_ONLY,
    },
    tool(ctx, async () => {
      const linked = ((await ctx.igPages?.listPages()) ?? []).filter((p) => p.instagram);
      const data = linked.map((p) => ({ ...p.instagram, page_id: p.id, page_name: p.name }));
      const warnings = data.length ? [] : ['No Instagram professional accounts linked to the Pages this token can see.'];
      return finish(data, [], { warnings });
    }),
  );

  server.registerTool(
    'instagram_get_profile',
    {
      title: 'Get Instagram profile',
      description: 'Profile fields and counts for an Instagram professional account.',
      inputSchema: { account_id: account },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { account_id?: string }) => {
      const id = await accountId(a.account_id);
      const usages: UsageInfo[] = [];
      const body = await get(id, {
        fields: 'id,username,name,biography,website,followers_count,follows_count,media_count,profile_picture_url,has_profile_pic',
      }, usages);
      return finish(body, usages);
    }),
  );

  server.registerTool(
    'instagram_get_account_insights',
    {
      title: 'Get Instagram account insights',
      description:
        'Account-level insights (views, reach, interactions, follows). Calls are planned per metric rules and split into 30 day windows; unique metrics are never summed across windows. Default range is the last 30 days.',
      inputSchema: {
        account_id: account,
        metrics: z.array(z.string()).optional().describe(`Default: ${DEFAULT_ACCOUNT_METRICS.join(',')}`),
        metric_type: z.enum(['time_series', 'total_value']).optional(),
        breakdown: z.string().optional(),
        since: date('YYYY-MM-DD or unix seconds'),
        until: date('YYYY-MM-DD or unix seconds'),
        allow_unknown_metrics: z.boolean().optional(),
        raw: z.boolean().optional().describe('Also return the raw Graph responses'),
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: {
      account_id?: string; metrics?: string[]; metric_type?: 'time_series' | 'total_value'; breakdown?: string;
      since?: string | number; until?: string | number; allow_unknown_metrics?: boolean; raw?: boolean;
    }) => {
      const id = await accountId(a.account_id);
      const v = validateMetrics('ig_user', a.metrics?.length ? a.metrics : DEFAULT_ACCOUNT_METRICS, { allowUnknown: a.allow_unknown_metrics });
      const plan = planIgUserCalls(v.metrics, { breakdown: a.breakdown, metricType: a.metric_type });
      const range = resolveRange(a.since, a.until, 30);
      const usages: UsageInfo[] = [];
      const r = await userInsights(id, plan.calls, range, usages, a.raw === true);
      return finish({ ...r.data, ...(r.raw && { _raw: r.raw }) }, usages, {
        warnings: [...v.warnings, ...plan.warnings, ...r.warnings],
        ...(r.continuation && { paging: { continuation: r.continuation } }),
      });
    }),
  );

  server.registerTool(
    'instagram_get_audience_demographics',
    {
      title: 'Get Instagram audience demographics',
      description: 'Follower or engaged-audience demographics by age, gender, city or country (needs 100+ followers or engagements).',
      inputSchema: {
        account_id: account,
        audience: z.enum(['follower', 'engaged']).optional().default('follower'),
        breakdown: z.enum(['age', 'gender', 'city', 'country']).optional().default('country'),
        timeframe: z.enum(['this_week', 'this_month']).optional().default('this_month'),
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { account_id?: string; audience: 'follower' | 'engaged'; breakdown: string; timeframe: string }) => {
      const id = await accountId(a.account_id);
      const metric = a.audience === 'engaged' ? 'engaged_audience_demographics' : 'follower_demographics';
      const plan = planIgUserCalls([metric], { breakdown: a.breakdown, timeframe: a.timeframe });
      const usages: UsageInfo[] = [];
      const r = await userInsights(id, plan.calls, resolveRange(undefined, undefined, 30), usages, false);
      return finish(r.data, usages, { warnings: [...plan.warnings, ...r.warnings] });
    }),
  );

  server.registerTool(
    'instagram_list_media',
    {
      title: 'List Instagram media',
      description:
        'Lists recent media (posts, reels, stories shown in feed). Optionally attaches per-media insights using one batched call. Filtering by media_product_type happens client side.',
      inputSchema: {
        account_id: account,
        limit: limit(25),
        since: date('YYYY-MM-DD or unix seconds'),
        until: date('YYYY-MM-DD or unix seconds'),
        media_product_type: z.enum(['FEED', 'REELS', 'STORY', 'AD']).optional(),
        include_insights: z.boolean().optional().default(false),
        after: cursor,
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: {
      account_id?: string; limit: number; since?: string | number; until?: string | number;
      media_product_type?: string; include_insights: boolean; after?: string;
    }) => {
      const id = await accountId(a.account_id);
      const res = await paginate<Record<string, any>>(
        ctx.graph,
        {
          path: `${id}/media`, token, apiVersion,
          params: {
            fields: MEDIA_FIELDS,
            ...(a.since !== undefined && a.since !== '' && { since: toUnix(a.since) }),
            ...(a.until !== undefined && a.until !== '' && { until: toUnix(a.until) }),
            ...pageParams(a.after),
          },
        },
        { limit: a.limit, budget: ctx.budget() },
      );
      const usages = [res.usage];
      const items = a.media_product_type ? res.items.filter((m) => m.media_product_type === a.media_product_type) : res.items;
      if (a.include_insights) await attachInsights(items, usages);
      const warnings = res.truncated ? [`Results truncated at ${res.items.length}; pass the cursor in 'after' for more.`] : [];
      return finish(items, usages, { warnings, paging: res.nextCursor ? { next_cursor: res.nextCursor } : undefined });
    }),
  );

  server.registerTool(
    'instagram_get_media',
    {
      title: 'Get Instagram media',
      description: 'One media item with children (for carousels) and the Facebook Login count fields.',
      inputSchema: { media_id: z.string() },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { media_id: string }) => {
      const usages: UsageInfo[] = [];
      const body = await get(pathId(a.media_id, 'media_id'), {
        fields: `${MEDIA_FIELDS},children{id,media_type,media_url},shares_count,saved_count,reposts_count,total_views_count,total_like_count,total_comments_count`,
      }, usages);
      return finish(body, usages);
    }),
  );

  server.registerTool(
    'instagram_get_media_insights',
    {
      title: 'Get Instagram media insights',
      description:
        'Insights for one media item. Defaults depend on the media kind (feed, reel, story). Use breakdown action_type for profile_activity or story_navigation_action_type for navigation. include_paid_totals adds the organic+paid total_* metrics (returned separately, never added to organic).',
      inputSchema: {
        media_id: z.string(),
        metrics: z.array(z.string()).optional(),
        breakdown: z.string().optional(),
        include_paid_totals: z.boolean().optional(),
        allow_unknown_metrics: z.boolean().optional(),
        raw: z.boolean().optional(),
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: {
      media_id: string; metrics?: string[]; breakdown?: string;
      include_paid_totals?: boolean; allow_unknown_metrics?: boolean; raw?: boolean;
    }) => {
      const mid = pathId(a.media_id, 'media_id');
      const usages: UsageInfo[] = [];
      const info = await get<{ media_type?: string; media_product_type?: string }>(mid, { fields: 'media_type,media_product_type' }, usages);
      const kind = mediaKind(info);
      const requested = a.metrics?.length ? a.metrics : defaultIgMediaMetrics(kind);
      const v = validateMetrics('ig_media', requested, { allowUnknown: a.allow_unknown_metrics, mediaKind: kind });
      const metrics = [...v.metrics];
      if (a.include_paid_totals) {
        for (const m of ['total_views', 'total_likes', 'total_comments']) {
          const def = lookupMetric('ig_media', m);
          if (!metrics.includes(m) && (!def?.mediaKinds || def.mediaKinds.includes(batchKind(kind)))) metrics.push(m);
        }
      }
      const warnings = [...v.warnings];
      const calls: Array<{ metrics: string[]; breakdown?: string }> = [];
      if (a.breakdown) {
        const withB = metrics.filter((m) => lookupMetric('ig_media', m)?.breakdowns?.includes(a.breakdown!));
        if (!withB.length) {
          validation(`Breakdown '${a.breakdown}' is not supported by any requested metric (${metrics.join(', ')}).`, 'Use action_type with profile_activity, or story_navigation_action_type with navigation.');
        }
        const without = metrics.filter((m) => !withB.includes(m));
        if (without.length) warnings.push(`${without.join(', ')} do not support breakdown ${a.breakdown}; fetched without it`);
        calls.push({ metrics: withB, breakdown: a.breakdown });
        if (without.length) calls.push({ metrics: without });
      } else {
        calls.push({ metrics });
      }
      const bodies: Array<{ data?: unknown[] }> = [];
      for (const c of calls) {
        bodies.push(await get<{ data?: unknown[] }>(`${mid}/insights`, {
          metric: c.metrics.join(','),
          ...(c.breakdown && { breakdown: c.breakdown }),
        }, usages));
      }
      const body = bodies.length === 1 ? bodies[0] : bodies;
      const data = normalizeInsights(bodies.flatMap((b) => b.data ?? []));
      if (Object.keys(data).length === 0) warnings.push(NO_DATA);
      return finish({ media_kind: kind, insights: data, ...(a.raw && { _raw: body }) }, usages, { warnings });
    }),
  );

  server.registerTool(
    'instagram_get_stories',
    {
      title: 'Get Instagram stories',
      description: 'Currently live stories (last 24h), with insights. Stories with fewer than 5 viewers or that expired report insights_error.',
      inputSchema: { account_id: account, include_insights: z.boolean().optional().default(true) },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { account_id?: string; include_insights: boolean }) => {
      const id = await accountId(a.account_id);
      const res = await paginate<Record<string, any>>(
        ctx.graph,
        { path: `${id}/stories`, token, apiVersion, params: { fields: MEDIA_FIELDS } },
        { limit: 100, budget: ctx.budget() },
      );
      const usages = [res.usage];
      const items = res.items.map((m) => ({ ...m, media_product_type: m.media_product_type ?? 'STORY' }));
      if (a.include_insights) await attachInsights(items, usages);
      return finish(items, usages, { warnings: items.length ? [] : ['No live stories (stories expire after 24 hours).'] });
    }),
  );

  server.registerTool(
    'instagram_get_comments',
    {
      title: 'Get Instagram comments',
      description: 'Comments on a media item, optionally with replies.',
      inputSchema: { media_id: z.string(), limit: limit(50), include_replies: z.boolean().optional().default(true), after: cursor },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { media_id: string; limit: number; include_replies: boolean; after?: string }) => {
      const base = 'id,text,username,timestamp,like_count';
      const res = await paginate<unknown>(
        ctx.graph,
        {
          path: `${pathId(a.media_id, 'media_id')}/comments`, token, apiVersion,
          params: { fields: a.include_replies ? `${base},replies{${base}}` : base, ...pageParams(a.after) },
        },
        { limit: a.limit, budget: ctx.budget() },
      );
      return finish(res.items, [res.usage], { paging: res.nextCursor ? { next_cursor: res.nextCursor } : undefined });
    }),
  );

  server.registerTool(
    'instagram_get_tagged_media',
    {
      title: 'Get media the account is tagged in',
      description: 'Media where other accounts tagged this account.',
      inputSchema: { account_id: account, limit: limit(25), after: cursor },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { account_id?: string; limit: number; after?: string }) => {
      const id = await accountId(a.account_id);
      const res = await paginate<unknown>(
        ctx.graph,
        { path: `${id}/tags`, token, apiVersion, params: { fields: 'id,caption,media_type,permalink,timestamp,username,like_count,comments_count', ...pageParams(a.after) } },
        { limit: a.limit, budget: ctx.budget() },
      );
      return finish(res.items, [res.usage], { paging: res.nextCursor ? { next_cursor: res.nextCursor } : undefined });
    }),
  );

  server.registerTool(
    'instagram_search_hashtag',
    {
      title: 'Search Instagram hashtag',
      description: 'Finds a hashtag id. Meta allows 30 unique hashtags per account per rolling 7 days.',
      inputSchema: { hashtag: z.string(), account_id: account },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { hashtag: string; account_id?: string }) => {
      const id = await accountId(a.account_id);
      const q = a.hashtag.trim().replace(/^#+/, '');
      if (!q) validation('hashtag is required.');
      const usages: UsageInfo[] = [];
      const body = await get<{ data?: unknown[] }>('ig_hashtag_search', { user_id: id, q }, usages);
      return finish(body.data ?? [], usages, {
        warnings: ['Meta limits each account to 30 hashtags per rolling 7 days; each new search counts.'],
      });
    }),
  );

  server.registerTool(
    'instagram_get_hashtag_media',
    {
      title: 'Get hashtag media',
      description: 'Top or recent public media for a hashtag id (from instagram_search_hashtag).',
      inputSchema: {
        hashtag_id: z.string(),
        type: z.enum(['top_media', 'recent_media']),
        account_id: account,
        limit: limit(25),
        after: cursor,
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { hashtag_id: string; type: 'top_media' | 'recent_media'; account_id?: string; limit: number; after?: string }) => {
      const id = await accountId(a.account_id);
      const res = await paginate<unknown>(
        ctx.graph,
        {
          path: `${pathId(a.hashtag_id, 'hashtag_id')}/${a.type}`, token, apiVersion,
          params: { user_id: id, fields: 'id,caption,media_type,permalink,timestamp,like_count,comments_count', ...pageParams(a.after) },
        },
        { limit: a.limit, budget: ctx.budget() },
      );
      return finish(res.items, [res.usage], { paging: res.nextCursor ? { next_cursor: res.nextCursor } : undefined });
    }),
  );

  server.registerTool(
    'instagram_business_discovery',
    {
      title: 'Instagram business discovery',
      description: 'Public profile and recent media of another Instagram business/creator account, with average likes, comments and engagement rate.',
      inputSchema: {
        username: z.string(),
        media_limit: z.number().int().min(1).max(50).optional().default(12),
        account_id: account,
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { username: string; media_limit: number; account_id?: string }) => {
      const id = await accountId(a.account_id);
      const username = a.username.trim().replace(/^@+/, '');
      if (!/^[A-Za-z0-9._]+$/.test(username)) validation(`Invalid Instagram username '${a.username}'.`);
      const usages: UsageInfo[] = [];
      const body = await get<{ business_discovery?: Record<string, any> }>(id, {
        fields:
          `business_discovery.username(${username}){username,name,biography,website,followers_count,follows_count,media_count,` +
          `media.limit(${a.media_limit}){id,caption,media_type,media_product_type,timestamp,permalink,like_count,comments_count,view_count}}`,
      }, usages);
      const bd = body.business_discovery ?? {};
      const media: Array<{ like_count?: number; comments_count?: number }> = bd.media?.data ?? [];
      // Hidden like counts are omitted by Meta: average only over items that report the field.
      const avg = (k: 'like_count' | 'comments_count'): number | null => {
        const vals = media.map((m) => m[k]).filter((v): v is number => typeof v === 'number');
        return vals.length ? round4(vals.reduce((s, v) => s + v, 0) / vals.length) : null;
      };
      const avg_likes = avg('like_count');
      const avg_comments = avg('comments_count');
      const followers = Number(bd.followers_count);
      const engagement_rate =
        followers > 0 && (avg_likes !== null || avg_comments !== null)
          ? round4(((avg_likes ?? 0) + (avg_comments ?? 0)) / followers)
          : null;
      return finish({ ...bd, avg_likes, avg_comments, engagement_rate }, usages);
    }),
  );

  server.registerTool(
    'instagram_get_content_publishing_limit',
    {
      title: 'Get content publishing limit',
      description: 'Current API publishing quota usage for the account.',
      inputSchema: { account_id: account },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { account_id?: string }) => {
      const id = await accountId(a.account_id);
      const usages: UsageInfo[] = [];
      const body = await get<{ data?: unknown[] }>(`${id}/content_publishing_limit`, { fields: 'config,quota_usage' }, usages);
      return finish(body.data?.[0] ?? body, usages);
    }),
  );
}
