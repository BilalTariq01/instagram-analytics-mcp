export type Toolset = 'instagram' | 'facebook' | 'ads';

export interface AppConfig {
  apiVersion: string;
  apiVersionFor: Record<Toolset, string>;
  baseUrl: string;
  appSecret?: string;
  maxItems: number;
  timeBudgetMs: number;
  tokens: Partial<Record<Toolset, string>>;
  toolsets: Toolset[];
  defaults: { igAccountId?: string; pageId?: string; adAccountId?: string };
}

const ALL: Toolset[] = ['instagram', 'facebook', 'ads'];

function clean(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t ? t : undefined;
}

function parseToolsets(raw: string | undefined): Toolset[] {
  const value = clean(raw);
  if (!value) return [...ALL];
  const picked = new Set<Toolset>();
  for (const part of value.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean)) {
    if (part === 'all') ALL.forEach((t) => picked.add(t));
    else if (part === 'organic') (['instagram', 'facebook'] as Toolset[]).forEach((t) => picked.add(t));
    else if (part === 'paid') picked.add('ads');
    else if (part === 'instagram' || part === 'facebook' || part === 'ads') picked.add(part);
    else throw new Error(`Unknown toolset: ${part}`);
  }
  return ALL.filter((t) => picked.has(t));
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const apiVersion = clean(env.META_API_VERSION) ?? 'v27.0';
  const tokens: Partial<Record<Toolset, string>> = {};
  const instagram = clean(env.INSTAGRAM_ACCESS_TOKEN) ?? clean(env.META_ACCESS_TOKEN);
  const facebook = clean(env.FACEBOOK_ACCESS_TOKEN) ?? clean(env.META_ACCESS_TOKEN);
  const ads =
    clean(env.META_ADS_ACCESS_TOKEN) ?? clean(env.META_ACCESS_TOKEN) ?? clean(env.FACEBOOK_ACCESS_TOKEN);
  if (instagram) tokens.instagram = instagram;
  if (facebook) tokens.facebook = facebook;
  if (ads) tokens.ads = ads;

  const maxItemsRaw = Number(env.META_MAX_ITEMS);
  const maxItems = Number.isFinite(maxItemsRaw) && maxItemsRaw > 0 ? Math.floor(maxItemsRaw) : 500;
  const budgetRaw = Number(env.META_TIME_BUDGET_MS);
  const timeBudgetMs = Number.isFinite(budgetRaw) && budgetRaw > 0 ? Math.floor(budgetRaw) : 45000;

  return {
    apiVersion,
    apiVersionFor: {
      instagram: clean(env.INSTAGRAM_API_VERSION) ?? apiVersion,
      facebook: clean(env.FACEBOOK_API_VERSION) ?? apiVersion,
      ads: apiVersion,
    },
    baseUrl: (clean(env.META_GRAPH_BASE_URL) ?? 'https://graph.facebook.com').replace(/\/+$/, ''),
    appSecret: clean(env.META_APP_SECRET),
    maxItems,
    timeBudgetMs,
    tokens,
    toolsets: parseToolsets(env.META_TOOLSETS).filter((t) => tokens[t]),
    defaults: {
      igAccountId: clean(env.INSTAGRAM_ACCOUNT_ID),
      pageId: clean(env.FACEBOOK_PAGE_ID),
      adAccountId: clean(env.META_AD_ACCOUNT_ID),
    },
  };
}

export function secretsOf(config: AppConfig): string[] {
  const out = new Set<string>(Object.values(config.tokens).filter((v): v is string => !!v));
  if (config.appSecret) out.add(config.appSecret);
  return [...out];
}

const VERSION_VARS: Array<[Toolset, string]> = [
  ['instagram', 'INSTAGRAM_API_VERSION'],
  ['facebook', 'FACEBOOK_API_VERSION'],
];

/** Startup warnings for legacy per-platform version pins (often left over from a v3 .env) that differ from META_API_VERSION. */
export function apiVersionPinWarnings(config: AppConfig): string[] {
  return VERSION_VARS.filter(([t]) => config.apiVersionFor[t] !== config.apiVersion).map(
    ([t, name]) =>
      `${name} pins ${t} to ${config.apiVersionFor[t]} while META_API_VERSION is ${config.apiVersion}; remove ${name} from .env unless you need the old version.`,
  );
}
