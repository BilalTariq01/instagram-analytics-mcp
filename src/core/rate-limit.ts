export interface UsageInfo {
  maxPct: number;
  regainMinutes?: number;
  headers: Record<string, unknown>;
}

const USAGE_HEADERS = [
  'x-app-usage',
  'x-business-use-case-usage',
  'x-ad-account-usage',
  'x-fb-ads-insights-throttle',
];

const PCT_FIELDS = new Set([
  'call_count',
  'total_cputime',
  'total_time',
  'acc_id_util_pct',
  'app_id_util_pct',
  'ads_api_access_tier_util_pct',
]);

function walk(node: unknown, acc: { maxPct: number; regain?: number }): void {
  if (Array.isArray(node)) {
    node.forEach((n) => walk(n, acc));
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node)) {
    if (typeof v === 'number') {
      if (k === 'estimated_time_to_regain_access') {
        acc.regain = Math.max(acc.regain ?? 0, v);
      } else if (PCT_FIELDS.has(k)) {
        acc.maxPct = Math.max(acc.maxPct, v);
      }
    } else {
      walk(v, acc);
    }
  }
}

export function parseUsageHeaders(h: Record<string, string | undefined>): UsageInfo {
  const lower: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(h)) lower[k.toLowerCase()] = v;
  const acc: { maxPct: number; regain?: number } = { maxPct: 0 };
  const headers: Record<string, unknown> = {};
  for (const name of USAGE_HEADERS) {
    const raw = lower[name];
    if (!raw) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      headers[name] = parsed;
      walk(parsed, acc);
    } catch {
      // malformed usage header: ignore
    }
  }
  return {
    maxPct: acc.maxPct,
    ...(acc.regain !== undefined && acc.regain > 0 && { regainMinutes: acc.regain }),
    headers,
  };
}
