import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { allMetrics } from '../catalog/validate.js';
import type { Toolset } from '../config.js';
import { MetaApiError, toToolError } from '../core/errors.js';
import { paginate } from '../core/paginate.js';
import type { UsageInfo } from '../core/rate-limit.js';
import { ok, READ_ONLY, tool, type ToolContext } from './context.js';

const REQUIRED_PERMISSIONS: Record<Toolset, string[]> = {
  instagram: ['instagram_basic', 'instagram_manage_insights', 'pages_show_list', 'pages_read_engagement'],
  facebook: ['pages_show_list', 'pages_read_engagement', 'read_insights'],
  ads: ['ads_read'],
};

// docs/research/2026-12-01-meta-ads-apis.md
export const MONEY_UNIT_NOTE =
  "budgets/spend_cap/amount_spent are in the account currency's minor units (e.g. cents) per Meta; insights spend is in major units";

const ACCOUNT_STATUS: Record<number, string> = {
  1: 'ACTIVE',
  2: 'DISABLED',
  3: 'UNSETTLED',
  7: 'PENDING_RISK_REVIEW',
  8: 'PENDING_SETTLEMENT',
  9: 'IN_GRACE_PERIOD',
  100: 'PENDING_CLOSURE',
  101: 'CLOSED',
  201: 'ANY_ACTIVE',
  202: 'ANY_CLOSED',
};

export const AD_ACCOUNT_FIELDS =
  'id,account_id,name,account_status,disable_reason,currency,timezone_name,timezone_offset_hours_utc,amount_spent,balance,spend_cap,business{id,name}';

export function decodeAccountStatus<T extends Record<string, unknown>>(a: T): T {
  const code = a.account_status;
  return typeof code === 'number' ? { ...a, account_status: ACCOUNT_STATUS[code] ?? `UNKNOWN_${code}` } : a;
}

const maxUsage = (usages: UsageInfo[]): UsageInfo | undefined =>
  usages.reduce<UsageInfo | undefined>((a, u) => (!a || u.maxPct > a.maxPct ? u : a), undefined);

export function registerMetaTools(server: McpServer, ctx: ToolContext): void {
  const { config } = ctx;

  server.registerTool(
    'meta_check_access',
    {
      title: 'Check Meta access',
      description:
        'Checks each configured token: who it belongs to (/me), granted and declined permissions, and which permissions are missing for each enabled toolset (instagram, facebook, ads). Tokens are never shown; tokens are grouped by the toolsets that use them.',
      annotations: READ_ONLY,
    },
    tool(ctx, async () => {
      const groups = new Map<string, Toolset[]>();
      for (const t of config.toolsets) {
        const token = config.tokens[t];
        if (token) groups.set(token, [...(groups.get(token) ?? []), t]);
      }
      const usages: UsageInfo[] = [];
      const errors: unknown[] = [];
      const rows = await Promise.all([...groups].map(async ([token, toolsets]) => {
        const apiVersion = config.apiVersionFor[toolsets[0]];
        const api_version = Object.fromEntries(toolsets.map((t) => [t, config.apiVersionFor[t]]));
        const [me, perms] = await Promise.allSettled([
          ctx.graph.request<{ id?: string; name?: string; category?: string }>({ path: 'me', token, params: { fields: 'id,name' }, apiVersion }),
          ctx.graph.request<{ data?: Array<{ permission: string; status: string }> }>({ path: 'me/permissions', token, apiVersion }),
        ]);
        if (me.status === 'fulfilled') usages.push(me.value.usage);
        if (perms.status === 'fulfilled') usages.push(perms.value.usage);
        if (me.status === 'rejected') {
          errors.push(me.reason);
          return { toolsets, api_version, error: toToolError(me.reason, ctx.secrets) };
        }
        const subject = { id: me.value.body.id, name: me.value.body.name };
        if (perms.status === 'rejected') {
          const e = perms.reason;
          const pageLike =
            me.value.body.category !== undefined || (e instanceof MetaApiError && (e.code === 100 || e.code === 200));
          if (!pageLike) {
            errors.push(e);
            return { toolsets, api_version, subject, error: toToolError(e, ctx.secrets) };
          }
          return {
            toolsets, api_version, subject, token_type: 'page', granted: [], declined: [],
            note: 'This looks like a Page token: Page tokens have no /me/permissions. Permissions come from the user token that issued it.',
          };
        }
        const list = perms.value.body.data ?? [];
        const granted = list.filter((p) => p.status === 'granted').map((p) => p.permission);
        const declined = list.filter((p) => p.status !== 'granted').map((p) => p.permission);
        const missing_for: Partial<Record<Toolset, string[]>> = {};
        for (const t of toolsets) missing_for[t] = REQUIRED_PERMISSIONS[t].filter((p) => !granted.includes(p));
        return { toolsets, api_version, subject, token_type: 'user', granted, declined, missing_for };
      }));
      // Only a whole failure is an error; otherwise each failing group carries its own error.
      if (rows.length > 0 && errors.length === rows.length) throw errors[0];
      return ok(ctx, rows, {}, maxUsage(usages));
    }),
  );

  server.registerTool(
    'meta_list_assets',
    {
      title: 'List Meta assets',
      description:
        'Lists the Facebook Pages, linked Instagram professional accounts and ad accounts the configured tokens can see, in one view. Parts for disabled toolsets are omitted. A part that fails carries its own error while the others are still returned. Page access tokens are never returned.',
      inputSchema: {
        include: z
          .array(z.enum(['pages', 'instagram', 'ad_accounts']))
          .optional()
          .describe('Parts to return (default: all enabled)'),
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async ({ include }: { include?: Array<'pages' | 'instagram' | 'ad_accounts'> }) => {
      type Part = 'pages' | 'instagram' | 'ad_accounts';
      const want = (part: Part) => !include || include.includes(part);
      const on = (t: Toolset) => config.toolsets.includes(t);
      const data: Record<string, unknown> = {};
      const warnings: string[] = [];
      const usages: UsageInfo[] = [];
      const enabled: Record<Part, boolean> = {
        pages: on('facebook') || on('instagram'),
        instagram: on('instagram'),
        ad_accounts: on('ads'),
      };
      for (const part of include ?? []) {
        if (!enabled[part]) warnings.push(`${part} skipped: its toolset is disabled (check META_TOOLSETS and the access tokens).`);
      }

      const tasks: Array<[Part, Promise<void>]> = [];
      if (want('pages') && enabled.pages && ctx.pages) {
        const resolver = ctx.pages;
        tasks.push(['pages', (async () => {
          const pages = await resolver.listPages();
          data.pages = pages;
          if (!pages.length) warnings.push('No Facebook Pages found for this token (needs pages_show_list and a role on the Page).');
        })()]);
      }
      if (want('instagram') && enabled.instagram && ctx.igPages) {
        const resolver = ctx.igPages;
        tasks.push(['instagram', (async () => {
          const linked = (await resolver.listPages())
            .filter((p) => p.instagram)
            .map((p) => ({ ...p.instagram, page_id: p.id, page_name: p.name }));
          data.instagram = linked;
          if (!linked.length) warnings.push('No Instagram professional accounts linked to the Pages this token can see.');
        })()]);
      }
      const adsToken = config.tokens.ads;
      if (want('ad_accounts') && enabled.ad_accounts && adsToken) {
        tasks.push(['ad_accounts', (async () => {
          const res = await paginate<Record<string, unknown>>(
            ctx.graph,
            { path: 'me/adaccounts', token: adsToken, params: { fields: AD_ACCOUNT_FIELDS }, apiVersion: config.apiVersionFor.ads },
            { limit: config.maxItems, budget: ctx.budget() },
          );
          usages.push(res.usage);
          data.ad_accounts = res.items.map(decodeAccountStatus);
          if (!res.items.length) warnings.push('No ad accounts found for the ads token (needs ads_read and access to an ad account).');
          if (res.truncated) warnings.push(`Ad accounts truncated at ${res.items.length}.`);
        })()]);
      }

      const settled = await Promise.allSettled(tasks.map(([, p]) => p));
      const failures = settled.flatMap((r, i) => (r.status === 'rejected' ? [[tasks[i][0], r.reason] as const] : []));
      for (const [part, err] of failures) data[part] = { error: toToolError(err, ctx.secrets) };
      if (tasks.length > 0 && failures.length === tasks.length) throw failures[0][1];

      // Keep a stable part order in the output.
      const ordered = Object.fromEntries((['pages', 'instagram', 'ad_accounts'] as const).filter((k) => k in data).map((k) => [k, data[k]]));
      return ok(ctx, ordered, { warnings, ...(Array.isArray(data.ad_accounts) && { money_unit_note: MONEY_UNIT_NOTE }) }, maxUsage(usages));
    }),
  );

  server.registerTool(
    'meta_list_metrics',
    {
      title: 'List metric catalog',
      description:
        'Looks up the built-in metric catalog for an object (ig_user, ig_media, page, post, video, ads): status, periods, breakdowns, paid/organic class, and the replacement for removed metrics. Makes no API calls.',
      inputSchema: {
        object: z.enum(['ig_user', 'ig_media', 'page', 'post', 'video', 'ads']),
        media_kind: z
          .enum(['FEED', 'REELS', 'STORY', 'CAROUSEL_ALBUM'])
          .optional()
          .describe('ig_media only: keep metrics available for this media kind'),
        include_deprecated: z.boolean().optional().default(false).describe('Include metrics Meta has removed'),
        status: z.enum(['current', 'unverified', 'deprecated']).optional(),
      },
      annotations: READ_ONLY,
    },
    tool(ctx, async (args: {
      object: 'ig_user' | 'ig_media' | 'page' | 'post' | 'video' | 'ads';
      media_kind?: 'FEED' | 'REELS' | 'STORY' | 'CAROUSEL_ALBUM';
      include_deprecated?: boolean;
      status?: 'current' | 'unverified' | 'deprecated';
    }) => {
      const kind = args.media_kind === 'CAROUSEL_ALBUM' ? 'FEED' : args.media_kind;
      const rows = allMetrics(args.object)
        .filter((m) => (args.status ? m.status === args.status : args.include_deprecated || m.status !== 'deprecated'))
        .filter((m) => !kind || !m.mediaKinds || m.mediaKinds.includes(kind))
        .map((m) => ({
          name: m.name,
          status: m.status,
          periods: m.periods,
          breakdowns: m.breakdowns,
          paid_organic: m.paidOrganic,
          replacement: m.replacement,
          removed_on: m.removedOn,
          description: m.description,
        }));
      return ok(ctx, rows);
    }),
  );
}
