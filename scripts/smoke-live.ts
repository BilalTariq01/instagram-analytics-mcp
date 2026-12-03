// Live smoke test (read-only). Usage: npm run smoke  (needs META_ACCESS_TOKEN etc. in .env)
// Never prints tokens: every line goes through redact() with the configured secrets.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import dotenv from 'dotenv';
import { allMetrics } from '../src/catalog/validate.js';
import type { MetricObject } from '../src/catalog/types.js';
import { loadConfig, secretsOf } from '../src/config.js';
import { redact } from '../src/core/errors.js';
import { createServer } from '../src/server.js';

dotenv.config();

const config = loadConfig(process.env);
const secrets = secretsOf(config);
const out = (line = ''): void => console.log(redact(line, secrets));

type Json = any;
interface Result { isError: boolean; json: Json; ms: number }

const server = createServer(config);
const client = new Client({ name: 'smoke-live', version: '0.0.0' });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await server.connect(serverTransport);
await client.connect(clientTransport);

async function call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
  const t0 = Date.now();
  try {
    const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 60000 });
    const text = (res.content as Array<{ type: string; text?: string }>).find((c) => c.type === 'text')?.text ?? '';
    let json: Json = text;
    try { json = JSON.parse(text); } catch { /* keep text */ }
    return { isError: res.isError === true, json, ms: Date.now() - t0 };
  } catch (err) {
    return { isError: true, json: { category: 'UPSTREAM', message: err instanceof Error ? err.message : String(err) }, ms: Date.now() - t0 };
  }
}

const category = (r: Result): string => (r.isError ? String(r.json?.category ?? 'UNKNOWN') : '-');
const firstId = (r: Result): string | undefined => {
  const d = r.json?.data;
  const item = Array.isArray(d) ? d[0] : undefined;
  return typeof item?.id === 'string' ? item.id : undefined;
};
/** True when the payload holds at least one non-null leaf value. */
function hasData(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (Array.isArray(v)) return v.some(hasData);
  if (typeof v === 'object') return Object.values(v as object).some(hasData);
  return true;
}

const rows: Array<{ tool: string; status: 'PASS' | 'FAIL' | 'SKIP'; cat: string; ms: number | string }> = [];
let failures = 0;

async function run(tool: string, args: Record<string, unknown> | undefined, note?: string): Promise<Result | undefined> {
  if (!args) {
    rows.push({ tool, status: 'SKIP', cat: note ?? 'no id available', ms: '-' });
    return undefined;
  }
  const r = await call(tool, args);
  const cat = category(r);
  if (r.isError && cat !== 'PERMISSION') failures++;
  rows.push({ tool, status: r.isError ? 'FAIL' : 'PASS', cat, ms: r.ms });
  if (r.isError) out(`  ${tool}: ${String(r.json?.message ?? r.json).slice(0, 200)}`);
  return r;
}

const registered = new Set((await client.listTools()).tools.map((t) => t.name));
out(`Toolsets: ${config.toolsets.join(', ') || '(none)'}; ${registered.size} tools registered; API ${config.apiVersion}`);
if (registered.size === 0) {
  out('No tools registered: set META_ACCESS_TOKEN (or per-toolset tokens) in .env.');
  process.exit(1);
}
const has = (t: string): boolean => registered.has(t);

// 1. Access and discovery
await run('meta_check_access', {});
const assets = await run('meta_list_assets', {});
const pageId = config.defaults.pageId ?? assets?.json?.data?.pages?.[0]?.id;
const igId = config.defaults.igAccountId ?? assets?.json?.data?.instagram?.[0]?.id;
const adId = config.defaults.adAccountId ?? assets?.json?.data?.ad_accounts?.[0]?.id;
out(`Discovered: page=${pageId ?? 'none'} instagram=${igId ?? 'none'} ad_account=${adId ?? 'none'}`);

const ids: Record<string, string | undefined> = {};
const page = pageId ? { page_id: pageId } : undefined;
const ig = igId ? { account_id: igId } : undefined;
const ad = adId ? { ad_account_id: adId } : undefined;

// 2. One call per enabled tool, limit 3, default metrics
await run('meta_list_metrics', { object: 'page' });
if (has('instagram_list_accounts')) await run('instagram_list_accounts', {});
if (has('instagram_get_profile')) await run('instagram_get_profile', ig ?? {});
if (has('instagram_get_account_insights')) await run('instagram_get_account_insights', ig ?? {});
if (has('instagram_get_audience_demographics')) await run('instagram_get_audience_demographics', ig ?? {});
if (has('instagram_list_media')) {
  const r = await run('instagram_list_media', { ...ig, limit: 3, include_insights: true });
  ids.media = r ? firstId(r) : undefined;
}
if (has('instagram_get_media')) await run('instagram_get_media', ids.media ? { media_id: ids.media } : undefined, 'no media');
if (has('instagram_get_media_insights')) await run('instagram_get_media_insights', ids.media ? { media_id: ids.media } : undefined, 'no media');
if (has('instagram_get_stories')) await run('instagram_get_stories', { ...ig, limit: 3 });
if (has('instagram_get_comments')) await run('instagram_get_comments', ids.media ? { media_id: ids.media, limit: 3 } : undefined, 'no media');
if (has('instagram_get_tagged_media')) await run('instagram_get_tagged_media', { ...ig, limit: 3 });
if (has('instagram_search_hashtag')) {
  const tag = process.env.SMOKE_HASHTAG?.trim();
  const r = await run('instagram_search_hashtag', tag ? { ...ig, hashtag: tag } : undefined, 'uses hashtag quota (30/7 days); set SMOKE_HASHTAG to run');
  ids.hashtag = r ? firstId(r) : undefined;
}
if (has('instagram_get_hashtag_media')) {
  await run('instagram_get_hashtag_media', ids.hashtag ? { ...ig, hashtag_id: ids.hashtag, type: 'recent_media', limit: 3 } : undefined, 'no hashtag id');
}
if (has('instagram_business_discovery')) await run('instagram_business_discovery', { ...ig, username: 'instagram', media_limit: 3 });
if (has('instagram_get_content_publishing_limit')) await run('instagram_get_content_publishing_limit', ig ?? {});

if (has('facebook_list_pages')) await run('facebook_list_pages', {});
if (has('facebook_get_page')) await run('facebook_get_page', page ?? {});
if (has('facebook_get_page_insights')) await run('facebook_get_page_insights', page ?? {});
if (has('facebook_list_posts')) {
  const r = await run('facebook_list_posts', { ...page, limit: 3 });
  ids.post = r ? firstId(r) : undefined;
}
if (has('facebook_get_post_insights')) await run('facebook_get_post_insights', ids.post ? { ...page, post_id: ids.post } : undefined, 'no post');
if (has('facebook_get_comments')) await run('facebook_get_comments', ids.post ? { ...page, object_id: ids.post, limit: 3 } : undefined, 'no post');
if (has('facebook_list_videos')) {
  const r = await run('facebook_list_videos', { ...page, limit: 3 });
  ids.video = r ? firstId(r) : undefined;
}
if (has('facebook_get_video_insights')) await run('facebook_get_video_insights', ids.video ? { ...page, video_id: ids.video } : undefined, 'no video');

if (has('ads_list_accounts')) await run('ads_list_accounts', {});
if (has('ads_list_campaigns')) await run('ads_list_campaigns', { ...ad, limit: 3 });
if (has('ads_list_adsets')) await run('ads_list_adsets', { ...ad, limit: 3 });
if (has('ads_list_ads')) await run('ads_list_ads', { ...ad, limit: 3 });
if (has('ads_get_insights')) await run('ads_get_insights', { ...ad, date_preset: 'last_7d', limit: 3 });
if (has('ads_create_insights_report')) {
  const r = await run('ads_create_insights_report', { ...ad, date_preset: 'last_7d' });
  ids.report = r?.json?.data?.report_run_id;
}
if (has('ads_get_insights_report')) await run('ads_get_insights_report', ids.report ? { report_run_id: ids.report, limit: 3 } : undefined, 'no report id');

await run('meta_get_performance_summary', { source: 'all' });

out();
out(`${'tool'.padEnd(40)} ${'result'.padEnd(6)} ${'category'.padEnd(16)} ms`);
for (const r of rows) out(`${r.tool.padEnd(40)} ${r.status.padEnd(6)} ${r.cat.padEnd(16)} ${r.ms}`);

// 3. Unverified catalog metrics, one at a time
out();
out('Unverified catalog metrics (checked singly)');
const unverifiedTool: Record<MetricObject, { tool: string; args: (name: string, periods?: string[]) => Record<string, unknown> | undefined }> = {
  ig_user: { tool: 'instagram_get_account_insights', args: (m) => ({ ...ig, metrics: [m] }) },
  ig_media: { tool: 'instagram_get_media_insights', args: (m) => (ids.media ? { media_id: ids.media, metrics: [m] } : undefined) },
  page: { tool: 'facebook_get_page_insights', args: (m, p) => ({ ...page, metrics: [m], period: p?.find((x) => ['day', 'week', 'days_28'].includes(x)) ?? 'day' }) },
  post: { tool: 'facebook_get_post_insights', args: (m) => (ids.post ? { ...page, post_id: ids.post, metrics: [m] } : undefined) },
  video: { tool: 'facebook_get_video_insights', args: (m) => (ids.video ? { ...page, video_id: ids.video, metrics: [m] } : undefined) },
  ads: { tool: 'ads_get_insights', args: (m) => ({ ...ad, date_preset: 'last_7d', fields: [m], limit: 3 }) },
};
const withData: string[] = [];
for (const object of Object.keys(unverifiedTool) as MetricObject[]) {
  const { tool, args } = unverifiedTool[object];
  for (const def of allMetrics(object).filter((m) => m.status === 'unverified')) {
    const a = has(tool) ? args(def.name, def.periods) : undefined;
    let verdict: string;
    if (!a) verdict = has(tool) ? 'skipped (no id)' : 'skipped (toolset off)';
    else {
      const r = await call(tool, a);
      if (r.isError) verdict = `error ${category(r)}`;
      else if (hasData(r.json?.data)) { verdict = 'DATA'; withData.push(`${object}:${def.name}`); }
      else verdict = 'empty';
    }
    out(`  ${object.padEnd(9)} ${def.name.padEnd(42)} ${verdict}`);
  }
}
out(`Returned data: ${withData.length ? withData.join(', ') : '(none)'}`);

// 4. Chunk boundary check: page_media_view daily over 100 days (2 chunks)
out();
if (has('facebook_get_page_insights') && pageId) {
  const DAY = 86400000;
  const ymd = (t: number): string => new Date(t).toISOString().slice(0, 10);
  const until = Date.now() - 3 * DAY;
  const since = until - 100 * DAY;
  const r = await call('facebook_get_page_insights', { page_id: pageId, metrics: ['page_media_view'], period: 'day', since: ymd(since), until: ymd(until) });
  const series: Array<{ date: string }> | undefined = r.json?.data?.page_media_view?.series;
  if (r.isError || !series) out(`Chunk boundary check: no series returned (${r.isError ? category(r) : 'empty'})`);
  else {
    const have = new Set(series.map((s) => s.date));
    const dates = [...have].sort();
    const missing: string[] = [];
    for (let t = Date.parse(dates[0]); t <= Date.parse(dates[dates.length - 1]); t += DAY) if (!have.has(ymd(t))) missing.push(ymd(t));
    out(`Chunk boundary check: requested ${ymd(since)}..${ymd(until)}, got ${dates.length} days ${dates[0]}..${dates[dates.length - 1]}`);
    out(missing.length ? `  MISSING calendar days inside the range: ${missing.join(', ')}` : '  no missing calendar day between first and last returned day');
  }
} else out('Chunk boundary check: skipped (no Facebook toolset or Page id)');

out();
out(failures ? `FAILED: ${failures} tool call(s) failed with a non-PERMISSION error` : 'OK: no non-PERMISSION failures');
await client.close();
await server.close();
process.exit(failures ? 1 : 0);
