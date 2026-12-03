import { afterEach, describe, expect, it } from 'vitest';
import { startHarness } from '../helpers/harness.js';

const TOKEN = 'TEST_USER_TOKEN_xyz';
type H = Awaited<ReturnType<typeof startHarness>>;
let h: H | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});
const insightReqs = () => h!.mock.requests.filter((r) => r.path === '/ig1/insights');
const env = { META_ACCESS_TOKEN: TOKEN, META_TOOLSETS: 'instagram' };

describe('instagram account tools', () => {
  it('registers only with the instagram toolset', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN, META_TOOLSETS: 'facebook' });
    const names = (await h.client.listTools()).tools.map((t) => t.name);
    expect(names.some((n) => n.startsWith('instagram_'))).toBe(false);
    await h.close();
    h = await startHarness(env);
    const tools = (await h.client.listTools()).tools;
    expect(tools.map((t) => t.name)).toContain('instagram_get_account_insights');
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
  });

  it('chunks a 60 day default-metric request into 30 day calls without summing unique metrics', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_get_account_insights', { since: '2026-09-01', until: '2026-10-30' });
    expect(res.isError).toBe(false);
    const reqs = insightReqs();
    expect(reqs).toHaveLength(2);
    for (const r of reqs) {
      expect(Number(r.query.until) - Number(r.query.since)).toBeLessThanOrEqual(30 * 86400);
      expect(r.query.metric_type).toBe('total_value');
      expect(r.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(r.query.access_token).toBeUndefined();
    }
    expect(res.json.data.reach.chunks).toHaveLength(2);
    expect(res.json.warnings.some((w: string) => /not summed/.test(w))).toBe(true);
    expect(res.json._meta.api_version).toBe('v27.0');
  });

  it('rejects removed metrics before any insights call', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_get_account_insights', { metrics: ['impressions'] });
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('VALIDATION');
    expect(res.json.message).toContain('views');
    expect(insightReqs()).toHaveLength(0);
  });

  it('splits a breakdown request into a breakdown call and a plain call', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_get_account_insights', { metrics: ['reach', 'replies'], breakdown: 'media_product_type' });
    expect(res.isError).toBe(false);
    const reqs = insightReqs();
    expect(reqs).toHaveLength(2);
    expect(reqs.filter((r) => r.query.breakdown === 'media_product_type')).toHaveLength(1);
    expect(reqs.filter((r) => r.query.breakdown === undefined)).toHaveLength(1);
  });

  it('returns a warning, not an error, for empty insights', async () => {
    h = await startHarness(env, [{ match: /^\/ig1\/insights$/, reply: () => ({ body: { data: [] } }) }]);
    const res = await h.call('instagram_get_account_insights', {});
    expect(res.isError).toBe(false);
    expect(res.json.warnings.some((w: string) => /no data returned/.test(w))).toBe(true);
  });

  it('rejects an invalid demographics timeframe', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_get_audience_demographics', { timeframe: 'last_30_days' });
    expect(res.isError).toBe(true);
  });

  it('requests demographics as lifetime total_value with breakdown and timeframe', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_get_audience_demographics', { audience: 'engaged', breakdown: 'age' });
    expect(res.isError).toBe(false);
    const r = insightReqs()[0];
    expect(r.query).toMatchObject({
      metric: 'engaged_audience_demographics', period: 'lifetime', metric_type: 'total_value', breakdown: 'age', timeframe: 'this_month',
    });
    expect(r.query.since).toBeUndefined();
  });

  it('asks which account when several are linked', async () => {
    const accounts = {
      data: [
        { id: 'p1', name: 'P1', access_token: 'T1', instagram_business_account: { id: 'ig1', username: 'a' } },
        { id: 'p2', name: 'P2', access_token: 'T2', instagram_business_account: { id: 'ig2', username: 'b' } },
      ],
    };
    h = await startHarness(env, [{ match: /^\/me\/accounts$/, reply: () => ({ body: accounts }) }]);
    const res = await h.call('instagram_get_profile', {});
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('VALIDATION');
    expect(res.json.message).toContain('ig1');
    expect(res.json.message).toContain('ig2');
  });

  it('lists no accounts with a warning', async () => {
    h = await startHarness(env, [{ match: /^\/me\/accounts$/, reply: () => ({ body: { data: [] } }) }]);
    const res = await h.call('instagram_list_accounts');
    expect(res.isError).toBe(false);
    expect(res.json.data).toEqual([]);
    expect(res.json.warnings?.length).toBeGreaterThan(0);
    const p = await h.call('instagram_get_profile', {});
    expect(p.isError).toBe(true);
    expect(p.json.message).toMatch(/no Instagram professional account/i);
  });

  it('gets the profile of the only linked account', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_get_profile', {});
    expect(res.json.data).toMatchObject({ id: 'ig1', username: 'one_ig' });
  });
});

describe('instagram media tools', () => {
  it('batches insights for listed media with kind-specific metrics and per-item errors', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_list_media', { include_insights: true });
    expect(res.isError).toBe(false);
    const batches = h.mock.requests.filter((r) => r.method === 'POST');
    expect(batches).toHaveLength(1);
    expect(batches[0].body).not.toContain(TOKEN);
    const items = JSON.parse(new URLSearchParams(batches[0].body).get('batch')!) as Array<{ relative_url: string }>;
    expect(items.map((i) => i.relative_url.split('/')[0])).toEqual(['m_feed', 'm_reel', 'm_story']);
    expect(items[1].relative_url).toContain('ig_reels_avg_watch_time');
    expect(items[0].relative_url).not.toContain('ig_reels_avg_watch_time');
    expect(res.json.data).toHaveLength(3);
    expect(res.json.data[0].insights.reach.total).toBe(7);
  });

  it('marks only the failing item with insights_error', async () => {
    h = await startHarness(env, [
      {
        method: 'POST',
        match: /^\/$/,
        reply: () => ({
          body: [
            { code: 200, body: JSON.stringify({ data: [{ name: 'reach', period: 'lifetime', total_value: { value: 1 } }] }) },
            { code: 400, body: JSON.stringify({ error: { code: 100, message: 'bad metric' } }) },
            { code: 200, body: JSON.stringify({ data: [] }) },
          ],
        }),
      },
    ]);
    const res = await h.call('instagram_list_media', { include_insights: true });
    const [a, b, c] = res.json.data;
    expect(a.insights_error).toBeUndefined();
    expect(b.insights_error).toContain('bad metric');
    expect(c.insights_error).toBeUndefined();
  });

  it('filters by media_product_type client side and skips insights by default', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_list_media', { media_product_type: 'REELS' });
    expect(res.json.data.map((m: { id: string }) => m.id)).toEqual(['m_reel']);
    expect(h.mock.requests.some((r) => r.method === 'POST')).toBe(false);
  });

  it('rejects navigation for a REELS media id', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_get_media_insights', { media_id: 'm_reel', metrics: ['navigation'] });
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('VALIDATION');
    expect(res.json.message).toMatch(/not available for REELS/);
  });

  it('uses reels defaults for a reel and adds paid totals on request', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_get_media_insights', { media_id: 'm_reel', include_paid_totals: true });
    expect(res.isError).toBe(false);
    const r = h.mock.requests.find((q) => q.path === '/m_reel/insights')!;
    expect(r.query.metric).toContain('ig_reels_avg_watch_time');
    expect(r.query.metric).toContain('total_views');
    expect(r.query.metric).toContain('total_likes');
  });

  it('flags stories with too few viewers', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_get_stories', {});
    expect(res.isError).toBe(false);
    const [a, b] = res.json.data;
    expect(a.insights_error).toBeUndefined();
    expect(b.insights_error).toBe('fewer than 5 viewers or expired');
  });

  it('fetches comments, tags and publishing limit', async () => {
    h = await startHarness(env);
    expect((await h.call('instagram_get_comments', { media_id: 'm_feed' })).json.data).toHaveLength(1);
    expect((await h.call('instagram_get_comments', { media_id: 'm_feed', include_replies: false })).isError).toBe(false);
    const noReplies = h.mock.requests.filter((r) => r.path === '/m_feed/comments')[1];
    expect(noReplies.query.fields).not.toContain('replies');
    expect((await h.call('instagram_get_tagged_media', {})).json.data).toHaveLength(1);
    expect((await h.call('instagram_get_content_publishing_limit', {})).json.data.quota_usage).toBe(3);
    expect((await h.call('instagram_get_media', { media_id: 'm_feed' })).isError).toBe(false);
  });
});

describe('instagram discovery tools', () => {
  it('searches hashtags with a rate-limit warning and fetches hashtag media', async () => {
    h = await startHarness(env);
    const s = await h.call('instagram_search_hashtag', { hashtag: '#summer' });
    expect(s.json.data).toEqual([{ id: 'h1' }]);
    expect(s.json.warnings.some((w: string) => /30 hashtags/.test(w))).toBe(true);
    const q = h.mock.requests.find((r) => r.path === '/ig_hashtag_search')!;
    expect(q.query).toMatchObject({ q: 'summer', user_id: 'ig1' });
    const m = await h.call('instagram_get_hashtag_media', { hashtag_id: 'h1', type: 'top_media' });
    expect(m.json.data).toEqual([{ id: 'hm1' }]);
  });

  it('computes engagement for business discovery and strips @', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_business_discovery', { username: '@nike' });
    expect(res.isError).toBe(false);
    const r = h.mock.requests.find((q) => q.query.fields?.includes('business_discovery'))!;
    expect(r.query.fields).toContain('business_discovery.username(nike)');
    expect(res.json.data.avg_likes).toBe(75);
    expect(res.json.data.avg_comments).toBe(15);
    expect(res.json.data.engagement_rate).toBe(0.09);
  });

  it('rejects a malformed business discovery username', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_business_discovery', { username: 'a){id' });
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('VALIDATION');
  });
});

describe('instagram fix round 1', () => {
  it('splits media insights by breakdown support', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_get_media_insights', { media_id: 'm_feed', breakdown: 'action_type', metrics: ['profile_activity', 'reach'] });
    expect(res.isError).toBe(false);
    const reqs = h.mock.requests.filter((r) => r.path === '/m_feed/insights');
    expect(reqs).toHaveLength(2);
    const withB = reqs.find((r) => r.query.breakdown === 'action_type')!;
    expect(withB.query.metric).toBe('profile_activity');
    const without = reqs.find((r) => r.query.breakdown === undefined)!;
    expect(without.query.metric).toBe('reach');
    expect(res.json.warnings.some((w: string) => w.includes('reach'))).toBe(true);
  });

  it('rejects a breakdown no requested media metric supports', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_get_media_insights', { media_id: 'm_feed', breakdown: 'action_type', metrics: ['reach'] });
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('VALIDATION');
    expect(h.mock.requests.filter((r) => r.path === '/m_feed/insights')).toHaveLength(0);
  });

  it('rejects malformed path ids', async () => {
    h = await startHarness(env);
    for (const [name, args] of [
      ['instagram_get_media', { media_id: 'x/../me' }],
      ['instagram_get_hashtag_media', { hashtag_id: 'h1?x=1', type: 'top_media' }],
      ['instagram_get_profile', { account_id: 'ig1/insights' }],
    ] as const) {
      const res = await h.call(name, args);
      expect(res.isError, name).toBe(true);
      expect(res.json.category, name).toBe('VALIDATION');
    }
  });

  it('sends no metric_type for online_followers', async () => {
    h = await startHarness(env);
    const res = await h.call('instagram_get_account_insights', { metrics: ['online_followers'] });
    expect(res.isError).toBe(false);
    const r = insightReqs()[0];
    expect(r.query.metric).toBe('online_followers');
    expect(r.query.metric_type).toBeUndefined();
  });

  it('uses INSTAGRAM_ACCESS_TOKEN for instagram requests', async () => {
    h = await startHarness({ INSTAGRAM_ACCESS_TOKEN: 'igtok', META_ACCESS_TOKEN: 'mtok', META_TOOLSETS: 'instagram' });
    const res = await h.call('instagram_get_account_insights', { account_id: 'ig1', metrics: ['reach'] });
    expect(res.isError).toBe(false);
    expect(insightReqs()[0].headers.authorization).toBe('Bearer igtok');
  });
});

describe('instagram fix wave', () => {
  it('discovers the account with the Instagram token, not the Facebook token', async () => {
    h = await startHarness({ INSTAGRAM_ACCESS_TOKEN: 'igtok', FACEBOOK_ACCESS_TOKEN: 'fbtok', META_TOOLSETS: 'instagram,facebook' });
    const res = await h.call('instagram_get_profile');
    expect(res.isError).toBe(false);
    const disc = h.mock.requests.filter((r) => r.path === '/me/accounts');
    expect(disc).toHaveLength(1);
    expect(disc[0].headers.authorization).toBe('Bearer igtok');
    const list = await h.call('instagram_list_accounts');
    expect(list.json.data[0].id).toBe('ig1');
    const fb = await h.call('facebook_list_pages');
    expect(fb.isError).toBe(false);
    const all = h.mock.requests.filter((r) => r.path === '/me/accounts').map((r) => r.headers.authorization);
    expect(all).toEqual(['Bearer igtok', 'Bearer fbtok']);
  });

  it('averages likes only over media that report like_count', async () => {
    h = await startHarness(env, [
      {
        match: /^\/ig1$/,
        reply: () => ({ body: { id: 'ig1', business_discovery: { username: 'nike', followers_count: 1000, media: { data: [
          { id: 'b1', like_count: 100, comments_count: 10 },
          { id: 'b2', comments_count: 20 },
        ] } } } }),
      },
    ]);
    const res = await h.call('instagram_business_discovery', { username: 'nike' });
    expect(res.json.data.avg_likes).toBe(100);
    expect(res.json.data.avg_comments).toBe(15);
    expect(res.json.data.engagement_rate).toBe(0.115);
  });

  it('accepts unix seconds and returns a continuation when the time budget runs out', async () => {
    h = await startHarness({ ...env, META_TIME_BUDGET_MS: '1' });
    const since = Date.parse('2026-09-01T00:00:00Z') / 1000;
    const res = await h.call('instagram_get_account_insights', { account_id: 'ig1', metrics: ['reach'], since, until: '2026-10-30' });
    expect(res.isError).toBe(false);
    expect(insightReqs()).toHaveLength(1);
    expect(insightReqs()[0].query.since).toBe(String(since));
    expect(res.json.warnings).toContain('time budget reached; results are partial');
    expect(res.json.paging).toEqual({ continuation: { since: '2026-10-01' } });
  });
});
