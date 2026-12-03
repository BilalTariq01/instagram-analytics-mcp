import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ADS_ATTRIBUTION_WINDOWS, ADS_DATE_PRESETS } from '../catalog/ads.js';
import { validateAdsRequest } from '../catalog/validate.js';
import { toYmd } from '../core/dates.js';
import { MetaApiError } from '../core/errors.js';
import { normalizeAdsRow } from '../core/normalize.js';
import { paginate } from '../core/paginate.js';
import type { UsageInfo } from '../core/rate-limit.js';
import { ok, READ_ONLY, tool, type ToolContext } from './context.js';
import { AD_ACCOUNT_FIELDS, decodeAccountStatus, MONEY_UNIT_NOTE } from './meta.js';

const EFFECTIVE_STATUS = [
  'ACTIVE', 'PAUSED', 'DELETED', 'PENDING_REVIEW', 'DISAPPROVED', 'PREAPPROVED', 'PENDING_BILLING_INFO',
  'CAMPAIGN_PAUSED', 'ARCHIVED', 'ADSET_PAUSED', 'IN_PROCESS', 'WITH_ISSUES',
] as const;

const CAMPAIGN_FIELDS =
  'id,name,status,configured_status,effective_status,objective,daily_budget,lifetime_budget,budget_remaining,bid_strategy,buying_type,special_ad_categories,start_time,stop_time,created_time,updated_time';
const ADSET_FIELDS =
  `${CAMPAIGN_FIELDS.split(',').filter((f) => !['objective', 'buying_type', 'special_ad_categories', 'stop_time'].includes(f)).join(',')},campaign_id,optimization_goal,billing_event,bid_amount,destination_type,end_time,targeting,learning_stage_info`;
const AD_FIELDS =
  'id,name,status,configured_status,effective_status,adset_id,campaign_id,created_time,updated_time,creative{id,name,object_story_id,effective_object_story_id,effective_instagram_media_id,instagram_permalink_url,source_instagram_media_id,thumbnail_url,body,title,call_to_action_type,object_type,status},issues_info,preview_shareable_link';
const REPORT_FIELDS = 'async_status,async_percent_completion,error_code,error_message,error_user_msg';

const fail = (message: string, hint?: string): never => {
  throw new MetaApiError({ category: 'VALIDATION', message, hint });
};

function pathId(value: string, name: string): string {
  const v = value.trim();
  if (!/^[0-9A-Za-z_]+$/.test(v)) fail(`Invalid ${name} '${value}'.`, 'Ids contain only letters, digits and underscores.');
  return v;
}

/** Ad account node id: `act_` prefix added when missing. */
export function actId(id: string): string {
  const v = pathId(id, 'ad_account_id');
  return v.startsWith('act_') ? v : `act_${v}`;
}

type Platform = 'all' | 'facebook' | 'instagram';
interface InsightsArgs {
  object_id?: string; ad_account_id?: string; level?: string; date_preset?: string; since?: string | number; until?: string | number;
  time_increment?: string | number; fields?: string[]; breakdowns?: string[]; action_breakdowns?: string[];
  attribution_windows?: string[]; filtering?: Array<{ field: string; operator: string; value?: unknown }>;
  sort?: string; platform?: Platform; normalize?: boolean; limit?: number; after?: string;
}

const OPERATORS = [
  'EQUAL', 'NOT_EQUAL', 'GREATER_THAN', 'GREATER_THAN_OR_EQUAL', 'LESS_THAN', 'LESS_THAN_OR_EQUAL', 'IN_RANGE', 'NOT_IN_RANGE', 'CONTAIN',
  'NOT_CONTAIN', 'IN', 'NOT_IN', 'STARTS_WITH', 'ENDS_WITH', 'ANY', 'ALL', 'NONE', 'AFTER', 'BEFORE', 'ON_OR_AFTER', 'ON_OR_BEFORE',
] as const;
const filterNote = (platform: string) =>
  `rows were filtered client-side to publisher_platform=${platform} (breakdown publisher_platform added)`;

/** Sync insights for one ad object (e.g. `act_1`); rows come back normalized (numbers as numbers, actions as maps). */
export async function fetchAdsInsightRows(
  ctx: ToolContext, object: string, params: Record<string, string | object>, usages: UsageInfo[],
): Promise<Array<Record<string, unknown>>> {
  const token = ctx.config.tokens.ads ?? fail('Ads access needs an ads token', 'Set META_ADS_ACCESS_TOKEN or META_ACCESS_TOKEN.');
  const res = await paginate<Record<string, unknown>>(
    ctx.graph,
    { path: `${object}/insights`, token, params, apiVersion: ctx.config.apiVersionFor.ads },
    { limit: 100, budget: ctx.budget() },
  );
  usages.push(res.usage);
  return res.items.map(normalizeAdsRow);
}

export function registerAdsTools(server: McpServer, ctx: ToolContext): void {
  const { config } = ctx;
  const apiVersion = config.apiVersionFor.ads;
  const token = (): string =>
    config.tokens.ads ?? fail('Ads access needs an ads token', 'Set META_ADS_ACCESS_TOKEN or META_ACCESS_TOKEN.');

  const finish = (
    data: unknown,
    usages: UsageInfo[],
    extra: { warnings?: string[]; next?: string; money?: boolean } = {},
  ) => {
    const top = usages.reduce<UsageInfo | undefined>((a, u) => (!a || u.maxPct > a.maxPct ? u : a), undefined);
    return ok(
      ctx,
      data,
      {
        warnings: extra.warnings,
        ...(extra.next && { paging: { next_cursor: extra.next } }),
        ...(extra.money && { money_unit_note: MONEY_UNIT_NOTE }),
        _meta: { api_version: apiVersion },
      },
      top,
    );
  };

  const get = async <T>(path: string, params: Record<string, string | number | object | undefined>, usages: UsageInfo[], method: 'GET' | 'POST' = 'GET') => {
    const res = await ctx.graph.request<T>({ path, token: token(), params, apiVersion, method });
    usages.push(res.usage);
    return res.body;
  };

  const list = async <T = Record<string, unknown>>(
    path: string, params: Record<string, string | object | undefined>, a: { limit?: number; after?: string }, usages: UsageInfo[],
  ) => {
    const res = await paginate<T>(
      ctx.graph,
      { path, token: token(), params: { ...params, ...(a.after && { after: a.after }) }, apiVersion },
      { limit: a.limit ?? 50, budget: ctx.budget() },
    );
    usages.push(res.usage);
    return res;
  };

  /** Explicit arg, else META_AD_ACCOUNT_ID, else the only account the token can see. */
  async function accountId(explicit: string | undefined, usages: UsageInfo[]): Promise<string> {
    const given = explicit?.trim() || config.defaults.adAccountId;
    if (given) return actId(given);
    const res = await list<{ id: string; name?: string }>('me/adaccounts', { fields: 'id,name' }, { limit: 50 }, usages);
    if (res.items.length === 0) return fail('No ad accounts found for this token.', 'Pass ad_account_id, or check ads_read permission.');
    if (res.items.length > 1) {
      return fail(`Several ad accounts are available: ${res.items.map((x) => `${x.id} (${x.name})`).join(', ')}. Pass ad_account_id.`, 'Set META_AD_ACCOUNT_ID to choose a default.');
    }
    return res.items[0].id;
  }

  const limitArg = z.number().int().min(1).max(500).optional().default(50);
  const cursor = z.string().optional().describe('Paging cursor from a previous call');
  const acct = z.string().optional().describe('Ad account id (default: META_AD_ACCOUNT_ID or the only account)');
  const statuses = z.array(z.enum(EFFECTIVE_STATUS)).optional().describe('effective_status filter (default excludes ARCHIVED/DELETED)');
  const strs = (d: string) => z.array(z.string()).optional().describe(d);

  const listTool = (
    name: string, title: string, description: string, fields: string, edge: string,
    parent?: { arg: string; label: string },
  ) =>
    server.registerTool(
      name,
      {
        title,
        description,
        inputSchema: {
          ad_account_id: acct,
          ...(parent && { [parent.arg]: z.string().optional().describe(`${parent.label} id; lists its children instead of the account's`) }),
          effective_status: statuses,
          limit: limitArg,
          after: cursor,
        },
        annotations: READ_ONLY,
      },
      tool(ctx, async (a: { ad_account_id?: string; effective_status?: string[]; limit?: number; after?: string } & Record<string, unknown>) => {
        const usages: UsageInfo[] = [];
        const parentId = parent && typeof a[parent.arg] === 'string' ? pathId(a[parent.arg] as string, parent.arg) : undefined;
        const base = parentId ?? (await accountId(a.ad_account_id, usages));
        const res = await list(`${base}/${edge}`, { fields, effective_status: a.effective_status?.length ? a.effective_status : undefined }, a, usages);
        return finish(res.items, usages, { next: res.nextCursor, money: edge !== 'ads', warnings: res.truncated ? [`Truncated at ${res.items.length} items; pass the cursor for more.`] : [] });
      }),
    );

  server.registerTool(
    'ads_list_accounts',
    {
      title: 'List ad accounts',
      description: 'Lists ad accounts (account_status decoded, currency, spend caps). Pass business_id to list the Business Manager owned (and optionally client) accounts instead of me/adaccounts.',
      inputSchema: {
        business_id: z.string().optional().describe('Business Manager id'),
        include_client_accounts: z.boolean().optional().default(false).describe('With business_id: also list client_ad_accounts (needs business_management)'),
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { business_id?: string; include_client_accounts?: boolean }) => {
      const usages: UsageInfo[] = [];
      const params = { fields: AD_ACCOUNT_FIELDS };
      const warnings: string[] = [];
      let items: Array<Record<string, unknown>> = [];
      if (a.business_id) {
        const bid = pathId(a.business_id, 'business_id');
        const edges = ['owned_ad_accounts', ...(a.include_client_accounts ? ['client_ad_accounts'] : [])];
        for (const edge of edges) {
          const res = await list(`${bid}/${edge}`, params, { limit: config.maxItems }, usages);
          items = items.concat(res.items);
          if (res.truncated) warnings.push(`${edge} truncated at ${res.items.length}.`);
        }
      } else {
        const res = await list('me/adaccounts', params, { limit: config.maxItems }, usages);
        items = res.items;
        if (res.truncated) warnings.push(`Ad accounts truncated at ${res.items.length}.`);
      }
      if (!items.length) warnings.push('No ad accounts found for the ads token (needs ads_read and access to an ad account).');
      return finish(items.map(decodeAccountStatus), usages, { warnings, money: true });
    }),
  );

  listTool('ads_list_campaigns', 'List campaigns', 'Lists campaigns of an ad account with status, objective and budgets.', CAMPAIGN_FIELDS, 'campaigns');
  listTool('ads_list_adsets', 'List ad sets', 'Lists ad sets of an ad account, or of one campaign when campaign_id is given.', ADSET_FIELDS, 'adsets', { arg: 'campaign_id', label: 'Campaign' });
  listTool('ads_list_ads', 'List ads', 'Lists ads of an ad account, or of one ad set when adset_id is given, with creative ids linking to the organic post or Instagram media.', AD_FIELDS, 'ads', { arg: 'adset_id', label: 'Ad set' });

  const insightsShape = {
    object_id: z.string().optional().describe('act_ account, campaign, ad set or ad id (default: the ad account)'),
    ad_account_id: acct,
    level: z.enum(['account', 'campaign', 'adset', 'ad']).optional(),
    date_preset: z.string().optional().describe(`One of: ${ADS_DATE_PRESETS.join(', ')} (default last_30d)`),
    since: z.union([z.string(), z.number()]).optional().describe('YYYY-MM-DD or unix seconds (with until; overrides date_preset)'),
    until: z.union([z.string(), z.number()]).optional().describe('YYYY-MM-DD or unix seconds (inclusive)'),
    time_increment: z.union([z.enum(['all_days', 'monthly']), z.number().int().min(1).max(90)]).optional(),
    fields: strs('Ads insights fields (default: curated set)'),
    breakdowns: strs('Ads breakdowns, e.g. age, gender, country, publisher_platform'),
    action_breakdowns: strs('e.g. action_type, action_device'),
    attribution_windows: strs(`One of: ${ADS_ATTRIBUTION_WINDOWS.join(', ')}`),
    filtering: z.array(z.object({ field: z.string(), operator: z.enum(OPERATORS), value: z.unknown() })).optional(),
    sort: z.string().optional().describe('e.g. spend_descending'),
    platform: z.enum(['all', 'facebook', 'instagram']).optional().default('all').describe('facebook/instagram: adds publisher_platform and filters rows client-side'),
  };

  /** Validated request params shared by sync and async insights. */
  async function insightsRequest(a: InsightsArgs, usages: UsageInfo[], isAsync = false) {
    const platform = a.platform ?? 'all';
    const breakdowns = [...(a.breakdowns ?? [])];
    if (platform !== 'all' && !breakdowns.some((b) => b.trim().toLowerCase() === 'publisher_platform')) breakdowns.push('publisher_platform');
    const range = a.since && a.until ? { since: toYmd(a.since), until: toYmd(a.until) } : undefined;
    if (!!a.since !== !!a.until) fail('since and until must be given together.');
    const norm = (xs?: string[]) => xs?.map((x) => x.trim().toLowerCase());
    const actionBreakdowns = norm(a.action_breakdowns);
    const windows = norm(a.attribution_windows);
    const v = validateAdsRequest({
      fields: a.fields, breakdowns, actionBreakdowns, attributionWindows: windows,
      datePreset: range ? undefined : a.date_preset, timeRange: range,
    }, { async: isAsync });
    const object = a.object_id?.trim() ? pathId(a.object_id, 'object_id') : await accountId(a.ad_account_id, usages);
    const warnings = [...v.warnings];
    if (platform !== 'all') {
      warnings.push(isAsync
        ? `publisher_platform breakdown added; pass platform to ads_get_insights_report to filter rows to ${platform}`
        : filterNote(platform));
    }
    const params: Record<string, string | number | object | undefined> = {
      fields: v.fields.join(','),
      ...(v.breakdowns.length && { breakdowns: v.breakdowns.join(',') }),
      ...(actionBreakdowns?.length && { action_breakdowns: actionBreakdowns.join(',') }),
      ...(windows?.length && { action_attribution_windows: windows.join(',') }),
      ...(range ? { time_range: range } : { date_preset: a.date_preset?.trim().toLowerCase() || 'last_30d' }),
      ...(a.level && { level: a.level }),
      ...(a.time_increment !== undefined && { time_increment: a.time_increment }),
      ...(a.filtering?.length && { filtering: a.filtering }),
      ...(a.sort && { sort: a.sort }),
    };
    return { object, params, warnings, platform };
  }

  const rowsOf = (rows: Array<Record<string, unknown>>, normalize: boolean | undefined, platform: Platform) => {
    const kept = platform === 'all' ? rows : rows.filter((r) => r.publisher_platform === platform);
    return normalize === false ? kept : kept.map(normalizeAdsRow);
  };

  const asyncHint = (err: unknown): unknown =>
    err instanceof MetaApiError && err.code === 100 && err.subcode === 1487534
      ? new MetaApiError({ category: err.category, message: err.message, code: err.code, subcode: err.subcode, fbtraceId: err.fbtraceId,
          hint: 'The query returns too much data for a synchronous call. Use ads_create_insights_report, then ads_get_insights_report.' })
      : err;

  server.registerTool(
    'ads_get_insights',
    {
      title: 'Get ads insights',
      description: 'Paid performance (spend, impressions, actions, ROAS...) for an ad account, campaign, ad set or ad. Spend is in major currency units. Paid numbers are never added to organic ones.',
      inputSchema: {
        ...insightsShape,
        normalize: z.boolean().optional().default(true).describe('Numbers as numbers, action lists as {action_type: value}'),
        limit: z.number().int().min(1).max(500).optional().default(100),
        after: cursor,
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: InsightsArgs) => {
      const usages: UsageInfo[] = [];
      const req = await insightsRequest(a, usages);
      let res;
      try {
        res = await list<Record<string, unknown>>(`${req.object}/insights`, req.params as Record<string, string | object>, { limit: a.limit ?? 100, after: a.after }, usages);
      } catch (err) {
        throw asyncHint(err);
      }
      const warnings = [...req.warnings];
      if (res.truncated) warnings.push(`Truncated at ${res.items.length} rows; pass the cursor for more.`);
      const rows = rowsOf(res.items, a.normalize, req.platform);
      if (!rows.length) {
        warnings.push(res.items.length
          ? `no data returned: all ${res.items.length} rows were filtered out by platform=${req.platform}`
          : 'no data returned (Meta can lag; check the date range, and that the object had delivery)');
      }
      return finish(rows, usages, { warnings, next: res.nextCursor });
    }),
  );

  server.registerTool(
    'ads_create_insights_report',
    {
      title: 'Create async insights report',
      description: 'Starts an asynchronous insights report (POST /{object}/insights) for large queries, mmm, or long reach breakdowns. Returns report_run_id; poll with ads_get_insights_report. Creates a Meta report job only; no ad data is changed.',
      inputSchema: insightsShape,
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: InsightsArgs) => {
      const usages: UsageInfo[] = [];
      const req = await insightsRequest(a, usages, true);
      const body = await get<{ report_run_id?: string }>(`${req.object}/insights`, req.params, usages, 'POST');
      return finish({ report_run_id: body.report_run_id }, usages, { warnings: req.warnings });
    }),
  );

  server.registerTool(
    'ads_get_insights_report',
    {
      title: 'Get async insights report',
      description: 'Status of an async insights report; when "Job Completed" also returns its rows.',
      inputSchema: {
        report_run_id: z.string(),
        normalize: z.boolean().optional().default(true),
        platform: z.enum(['all', 'facebook', 'instagram']).optional().default('all').describe('Filter completed rows client-side (needs publisher_platform in the report breakdowns)'),
        limit: z.number().int().min(1).max(500).optional().default(100),
        after: cursor,
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (a: { report_run_id: string; normalize?: boolean; platform?: Platform; limit?: number; after?: string }) => {
      const usages: UsageInfo[] = [];
      const rid = pathId(a.report_run_id, 'report_run_id');
      const status = await get<Record<string, unknown>>(rid, { fields: REPORT_FIELDS }, usages);
      const data: Record<string, unknown> = { report_run_id: rid, ...status };
      if (status.async_status === 'Job Failed' || status.async_status === 'Job Skipped') {
        const detail = [status.error_message, status.error_user_msg].filter((x) => typeof x === 'string' && x).join(' / ');
        return finish(data, usages, { warnings: [`${status.async_status}${detail ? `: ${detail}` : ''}`] });
      }
      if (status.async_status !== 'Job Completed') return finish(data, usages);
      const res = await list<Record<string, unknown>>(`${rid}/insights`, {}, { limit: a.limit ?? 100, after: a.after }, usages);
      const platform = a.platform ?? 'all';
      const rows = rowsOf(res.items, a.normalize, platform);
      data.rows = rows;
      const warnings = res.truncated ? [`Truncated at ${res.items.length} rows; pass the cursor for more.`] : [];
      if (platform !== 'all') {
        warnings.push(filterNote(platform));
        if (!rows.length && res.items.length) warnings.push(`no data returned: all ${res.items.length} rows were filtered out by platform=${platform}`);
      }
      return finish(data, usages, { next: res.nextCursor, warnings });
    }),
  );
}
