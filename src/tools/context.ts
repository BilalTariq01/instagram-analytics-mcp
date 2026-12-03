import type { AppConfig } from '../config.js';
import { createBudget, type Budget } from '../core/budget.js';
import { MetaApiError, redact, toToolError } from '../core/errors.js';
import type { GraphClient } from '../core/graph-client.js';
import type { UsageInfo } from '../core/rate-limit.js';
import { PageTokenResolver } from '../core/tokens.js';

export interface ToolContext {
  config: AppConfig;
  graph: GraphClient;
  secrets: string[];
  /** Built from tokens.facebook ?? tokens.instagram; absent when neither exists. */
  pages?: PageTokenResolver;
  /** Instagram account discovery: built from tokens.instagram (the same resolver as `pages` when the tokens match). */
  igPages?: PageTokenResolver;
  /** A fresh time/item budget for one tool call. */
  budget(): Budget;
}

export interface ToolEnvelope {
  data: unknown;
  paging?: { next_cursor?: string; continuation?: { since: string } };
  warnings?: string[];
  money_unit_note?: string;
  _meta: { api_version: string; usage_pct?: number };
}

type TextResult = { content: [{ type: 'text'; text: string }] };
export type OkResult = TextResult & { structuredContent?: undefined };
export type FailResult = TextResult & { isError: true };

const USAGE_WARN_PCT = 80;

export function ok(
  ctx: ToolContext,
  data: unknown,
  extra: Partial<Omit<ToolEnvelope, 'data'>> = {},
  usage?: UsageInfo,
): OkResult {
  const warnings = [...(extra.warnings ?? [])];
  if (usage && usage.maxPct >= USAGE_WARN_PCT) warnings.push(`Meta API usage at ${usage.maxPct}%`);
  const meta: ToolEnvelope['_meta'] = { api_version: ctx.config.apiVersion, ...extra._meta };
  if (usage && Object.keys(usage.headers).length > 0) meta.usage_pct = usage.maxPct;
  const envelope: ToolEnvelope = {
    data,
    ...(extra.paging && { paging: extra.paging }),
    ...(extra.money_unit_note && { money_unit_note: extra.money_unit_note }),
    ...(warnings.length > 0 && { warnings }),
    _meta: meta,
  };
  return { content: [{ type: 'text', text: redact(JSON.stringify(envelope, null, 2), ctx.secrets) }] };
}

export function fail(ctx: ToolContext, err: unknown): FailResult {
  const text = JSON.stringify(toToolError(err, ctx.secrets));
  return { content: [{ type: 'text', text: redact(text, ctx.secrets) }], isError: true };
}

export function tool<A>(
  ctx: ToolContext,
  fn: (args: A) => Promise<OkResult>,
): (args: A) => Promise<OkResult | FailResult> {
  return async (args: A) => {
    try {
      return await fn(args);
    } catch (err) {
      return fail(ctx, err);
    }
  };
}

export function requireId(value: string | undefined, fallback: string | undefined, name: string): string {
  const id = value?.trim() || fallback?.trim();
  if (!id) {
    throw new MetaApiError({
      category: 'VALIDATION',
      message: `${name} is required.`,
      hint: `Pass ${name} or set its default env var; meta_list_assets lists the available ids.`,
    });
  }
  return id;
}

export function createContext(config: AppConfig, graph: GraphClient, secrets: string[]): ToolContext {
  const pageToken = config.tokens.facebook ?? config.tokens.instagram;
  const pageVersion = config.tokens.facebook ? config.apiVersionFor.facebook : config.apiVersionFor.instagram;
  const pages = pageToken ? new PageTokenResolver(graph, pageToken, pageVersion, secrets) : undefined;
  const igToken = config.tokens.instagram;
  const igPages =
    igToken && igToken !== pageToken
      ? new PageTokenResolver(graph, igToken, config.apiVersionFor.instagram, secrets)
      : igToken
        ? pages
        : undefined;
  return {
    config,
    graph,
    secrets,
    pages,
    igPages,
    budget: () => createBudget(config.timeBudgetMs, config.maxItems),
  };
}


/** Annotations every tool is registered with. */
export const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;
