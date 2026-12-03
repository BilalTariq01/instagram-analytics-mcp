import { afterEach, describe, expect, it } from 'vitest';
import { validateMetrics } from '../../src/catalog/validate.js';
import { PAGE_TOKENS } from '../mock-graph/fixtures.js';
import { startHarness } from '../helpers/harness.js';

const TOKEN = 'TEST_USER_TOKEN_xyz';
type H = Awaited<ReturnType<typeof startHarness>>;
let h: H | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});
const env = { META_ACCESS_TOKEN: TOKEN, META_TOOLSETS: 'facebook' };
const insightReqs = () => h!.mock.requests.filter((r) => r.path === '/p1/insights');

describe('facebook registration and discovery', () => {
  it('registers only with the facebook toolset, all read-only', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN, META_TOOLSETS: 'instagram' });
    expect((await h.client.listTools()).tools.some((t) => t.name.startsWith('facebook_'))).toBe(false);
    await h.close();
    h = await startHarness(env);
    const tools = (await h.client.listTools()).tools.filter((t) => t.name.startsWith('facebook_'));
    expect(tools).toHaveLength(8);
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
  });

  it('lists pages without tokens', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_list_pages');
    expect(res.json.data.map((p: any) => p.id)).toEqual(['p1', 'p2']);
    expect(JSON.stringify(res.json)).not.toContain(PAGE_TOKENS.p1);
  });

  it('asks which page when several exist and no default is set', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_get_page', {});
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('VALIDATION');
    expect(res.json.message).toContain('p1');
    expect(res.json.message).toContain('p2');
  });

  it('gets a page with the page token and configured api version', async () => {
    h = await startHarness({ ...env, FACEBOOK_PAGE_ID: 'p1' });
    const res = await h.call('facebook_get_page', {});
    expect(res.json.data.id).toBe('p1');
    expect(res.json._meta.api_version).toBe('v27.0');
    const r = h.mock.requests.find((x) => x.path === '/p1')!;
    expect(r.query.fields).toContain('fan_count');
    expect(r.headers.authorization).toBe(`Bearer ${PAGE_TOKENS.p1}`);
    expect(r.query._version).toBe('v27.0');
  });

  it('rejects an invalid page id', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_get_page', { page_id: '../me' });
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('VALIDATION');
  });
});

describe('facebook page insights', () => {
  it('sends the page token, not the user token', async () => {
    h = await startHarness({ ...env, FACEBOOK_PAGE_ID: 'p1' });
    const res = await h.call('facebook_get_page_insights', {});
    expect(res.isError).toBe(false);
    const reqs = insightReqs();
    expect(reqs.length).toBeGreaterThan(0);
    for (const r of reqs) {
      expect(r.headers.authorization).toBe(`Bearer ${PAGE_TOKENS.p1}`);
      expect(r.query.access_token).toBeUndefined();
    }
    expect(res.json._meta.api_version).toBe('v27.0');
    expect(JSON.stringify(res.json)).not.toContain(PAGE_TOKENS.p1);
  });

  it('chunks a 200 day range into 3 calls of at most 90 days and concatenates the series', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_get_page_insights', {
      page_id: 'p1', metrics: ['page_media_view'], since: '2026-01-01', until: '2026-07-20',
    });
    expect(res.isError).toBe(false);
    const reqs = insightReqs();
    expect(reqs).toHaveLength(3);
    for (const r of reqs) expect(Number(r.query.until) - Number(r.query.since)).toBeLessThanOrEqual(90 * 86400);
    for (let i = 0; i + 1 < reqs.length; i++) expect(Number(reqs[i + 1].query.since)).toBe(Number(reqs[i].query.until) + 1);
    const series = res.json.data.page_media_view.series as Array<{ date: string }>;
    expect(series.length).toBeGreaterThanOrEqual(200);
    expect(new Set(series.map((s) => s.date)).size).toBe(series.length);
  });

  it('splits paid/organic: breakdown for page_media_view, page_follows fetched separately with a warning', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_get_page_insights', {
      page_id: 'p1', metrics: ['page_media_view', 'page_follows'], split_paid_organic: true,
    });
    expect(res.isError).toBe(false);
    const reqs = insightReqs();
    const withB = reqs.filter((r) => r.query.breakdown === 'is_from_ads');
    expect(withB).toHaveLength(1);
    expect(withB[0].query.metric).toBe('page_media_view');
    const plain = reqs.filter((r) => r.query.breakdown === undefined);
    expect(plain).toHaveLength(1);
    expect(plain[0].query.metric).toBe('page_follows');
    expect(res.json.warnings.some((w: string) => w.includes('page_follows'))).toBe(true);
  });

  it('requests is_from_ads and is_from_followers in separate calls', async () => {
    h = await startHarness(env);
    await h.call('facebook_get_page_insights', {
      page_id: 'p1', metrics: ['page_media_view'], split_paid_organic: true, split_followers: true,
    });
    const bs = insightReqs().map((r) => r.query.breakdown).sort();
    expect(bs).toEqual(['is_from_ads', 'is_from_followers']);
  });

  it('rejects removed page_fans naming page_follows, with no insights request', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_get_page_insights', { page_id: 'p1', metrics: ['page_fans'] });
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('VALIDATION');
    expect(res.json.message).toContain('page_follows');
    expect(insightReqs()).toHaveLength(0);
  });

  it('trims and lower-cases metric names', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_get_page_insights', { page_id: 'p1', metrics: ['PAGE_MEDIA_VIEW '] });
    expect(res.isError).toBe(false);
    expect(insightReqs()[0].query.metric).toBe('page_media_view');
  });

  it('drops default metrics that do not support the period, with a warning', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_get_page_insights', { page_id: 'p1', period: 'week' });
    expect(res.isError).toBe(false);
    const reqs = insightReqs();
    expect(reqs.length).toBeGreaterThan(0);
    for (const r of reqs) {
      expect(r.query.period).toBe('week');
      expect(r.query.metric.split(',')).not.toContain('page_follows');
    }
    expect(res.json.warnings.some((w: string) => w.includes('page_follows'))).toBe(true);
  });

  it('still rejects an explicit metric that does not support the period', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_get_page_insights', { page_id: 'p1', metrics: ['page_follows'], period: 'week' });
    expect(res.json.category).toBe('VALIDATION');
  });

  it('warns once per unsplittable metric when both splits are on', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_get_page_insights', {
      page_id: 'p1', metrics: ['page_media_view', 'page_follows'], split_paid_organic: true, split_followers: true,
    });
    const w = res.json.warnings.filter((x: string) => x.includes('page_follows'));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('is_from_ads');
    expect(w[0]).toContain('is_from_followers');
  });

  it('rejects since after until', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_get_page_insights', { page_id: 'p1', since: '2026-05-02', until: '2026-05-01' });
    expect(res.json.category).toBe('VALIDATION');
    expect(res.json.message).toContain('2026-05-02');
  });

  it('warns, not errors, on empty insights', async () => {
    h = await startHarness(env, [{ match: /^\/p1\/insights$/, reply: () => ({ body: { data: [] } }) }]);
    const res = await h.call('facebook_get_page_insights', { page_id: 'p1', metrics: ['page_media_view'] });
    expect(res.isError).toBe(false);
    expect(res.json.warnings.some((w: string) => /no data returned/.test(w))).toBe(true);
  });
});

describe('facebook posts, videos, comments', () => {
  it('lists posts with insights in fields', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_list_posts', { page_id: 'p1', include_insights: true });
    expect(res.isError).toBe(false);
    const r = h.mock.requests.find((x) => x.path === '/p1/posts')!;
    expect(r.query.fields).toContain('insights.metric(post_media_view,');
    expect(r.headers.authorization).toBe(`Bearer ${PAGE_TOKENS.p1}`);
    expect(res.json.data).toHaveLength(2);
  });

  it('rejects list_posts with since after until', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_list_posts', { page_id: 'p1', since: '2026-05-02', until: '2026-05-01' });
    expect(res.json.category).toBe('VALIDATION');
    expect(h.mock.requests.some((r) => r.path === '/p1/posts')).toBe(false);
  });

  it('uses the requested edge and omits insights by default', async () => {
    h = await startHarness(env);
    await h.call('facebook_list_posts', { page_id: 'p1', edge: 'feed' });
    const r = h.mock.requests.find((x) => x.path === '/p1/feed')!;
    expect(r.query.fields).not.toContain('insights');
  });

  it('gets post insights with the page token derived from the post id', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_get_post_insights', { post_id: 'p1_99' });
    expect(res.isError).toBe(false);
    const r = h.mock.requests.find((x) => x.path === '/p1_99/insights')!;
    expect(r.headers.authorization).toBe(`Bearer ${PAGE_TOKENS.p1}`);
    expect(r.query.metric).toContain('post_media_view');
  });

  it('splits post insights by is_from_ads', async () => {
    h = await startHarness(env);
    await h.call('facebook_get_post_insights', { post_id: 'p1_99', metrics: ['post_media_view'], split_paid_organic: true });
    const r = h.mock.requests.find((x) => x.path === '/p1_99/insights')!;
    expect(r.query.breakdown).toBe('is_from_ads');
  });

  it('rejects a bad post id and a post id without page', async () => {
    h = await startHarness(env);
    const a = await h.call('facebook_get_post_insights', { post_id: 'p1_99/../x' });
    expect(a.json.category).toBe('VALIDATION');
    const b = await h.call('facebook_get_post_insights', { post_id: '99' });
    expect(b.json.category).toBe('VALIDATION');
  });

  it('lists videos and reels from the right edge', async () => {
    h = await startHarness(env);
    await h.call('facebook_list_videos', { page_id: 'p1' });
    await h.call('facebook_list_videos', { page_id: 'p1', type: 'reels' });
    expect(h.mock.requests.some((r) => r.path === '/p1/videos')).toBe(true);
    expect(h.mock.requests.some((r) => r.path === '/p1/video_reels')).toBe(true);
  });

  it('video insights default to the reels or video set, using page_id', async () => {
    h = await startHarness(env);
    await h.call('facebook_get_video_insights', { video_id: 'v1', page_id: 'p1', is_reel: true });
    await h.call('facebook_get_video_insights', { video_id: 'v1', page_id: 'p1' });
    const reqs = h.mock.requests.filter((r) => r.path === '/v1/video_insights');
    expect(reqs[0].query.metric).toContain('blue_reels_play_count');
    expect(reqs[1].query.metric).toContain('total_video_views');
    expect(reqs[1].headers.authorization).toBe(`Bearer ${PAGE_TOKENS.p1}`);
  });

  it('default video metric sets are valid in the catalog', async () => {
    const { FB_REEL_METRICS, FB_VIDEO_METRICS } = await import('../../src/tools/facebook.js');
    expect(() => validateMetrics('video', FB_REEL_METRICS)).not.toThrow();
    expect(() => validateMetrics('video', FB_VIDEO_METRICS)).not.toThrow();
  });

  it('gets comments with the page token', async () => {
    h = await startHarness(env);
    const res = await h.call('facebook_get_comments', { object_id: 'p1_99' });
    expect(res.isError).toBe(false);
    const r = h.mock.requests.find((x) => x.path === '/p1_99/comments')!;
    expect(r.query.filter).toBe('stream');
    expect(r.headers.authorization).toBe(`Bearer ${PAGE_TOKENS.p1}`);
  });

  it('comments on a video need a page id', async () => {
    h = await startHarness(env);
    const bad = await h.call('facebook_get_comments', { object_id: 'v1' });
    expect(bad.json.category).toBe('VALIDATION');
    const good = await h.call('facebook_get_comments', { object_id: 'v1', page_id: 'p1' });
    expect(good.isError).toBe(false);
  });
});

describe('facebook page token errors (fix wave)', () => {
  it('190 on me/accounts returns AUTH after exactly one request', async () => {
    h = await startHarness(env, [
      { match: /^\/me\/accounts$/, reply: () => ({ status: 400, body: { error: { code: 190, message: 'Invalid OAuth access token', type: 'OAuthException' } } }) },
    ]);
    const res = await h.call('facebook_get_page', { page_id: 'p1' });
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('AUTH');
    expect(h.mock.requests).toHaveLength(1);
  });

  it('80001 throttle on me/accounts returns RATE_LIMIT after exactly one request', async () => {
    h = await startHarness(env, [
      { match: /^\/me\/accounts$/, reply: () => ({ status: 400, body: { error: { code: 80001, message: 'There have been too many calls to this Page account' } } }) },
    ]);
    const res = await h.call('facebook_get_page', { page_id: 'p1' });
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('RATE_LIMIT');
    expect(h.mock.requests).toHaveLength(1);
  });

  it('accepts unix seconds for since/until and returns a continuation when the time budget runs out', async () => {
    h = await startHarness({ ...env, META_TIME_BUDGET_MS: '1' });
    const since = Date.parse('2026-06-01T00:00:00Z') / 1000;
    const until = Date.parse('2026-10-29T00:00:00Z') / 1000;
    const res = await h.call('facebook_get_page_insights', { page_id: 'p1', metrics: ['page_media_view'], since, until });
    expect(res.isError).toBe(false);
    expect(insightReqs()).toHaveLength(1);
    expect(insightReqs()[0].query.since).toBe(String(since));
    expect(res.json.warnings).toContain('time budget reached; results are partial');
    expect(res.json.paging).toEqual({ continuation: { since: '2026-08-30' } });
  });
});
