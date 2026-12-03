import { afterEach, describe, expect, it } from 'vitest';
import { startHarness } from '../helpers/harness.js';
import type { Route } from '../mock-graph/server.js';

type H = Awaited<ReturnType<typeof startHarness>>;
let h: H | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const env = {
  META_ACCESS_TOKEN: 'T_x',
  FACEBOOK_PAGE_ID: 'p1',
  INSTAGRAM_ACCOUNT_ID: 'ig1',
  META_AD_ACCOUNT_ID: '111',
};
const range = { since: '2026-11-01', until: '2026-11-28' };
const NOTE = 'Organic views on Facebook/Instagram already include views driven by ads; paid and organic are shown side by side, never added.';

// Overrides: FB is_from_ads split, IG views by media_product_type with an AD share.
const splitRoutes: Route[] = [
  {
    match: /^\/p1\/insights$/,
    reply: (r) => ({
      body: {
        data: r.query.breakdown === 'is_from_ads'
          ? [{ name: 'page_media_view', period: 'day', values: [
              { value: { true: 2, false: 3 }, end_time: '2026-11-02T08:00:00+0000' },
              { value: { true: 1, false: 4 }, end_time: '2026-11-03T08:00:00+0000' },
            ] }]
          : r.query.metric.split(',').map((name) => ({ name, period: 'day', values: [
              { value: 5, end_time: '2026-11-02T08:00:00+0000' },
              { value: 6, end_time: '2026-11-03T08:00:00+0000' },
            ] })),
      },
    }),
  },
  {
    match: /^\/ig1\/insights$/,
    reply: (r) => ({
      body: {
        data: r.query.breakdown === 'media_product_type'
          ? [{ name: 'views', period: 'day', total_value: { value: 100, breakdowns: [{ dimension_keys: ['media_product_type'], results: [
              { dimension_values: ['AD'], value: 30 }, { dimension_values: ['REELS'], value: 70 },
            ] }] } }]
          : r.query.metric.split(',').map((name) => ({ name, period: 'day', total_value: { value: 100 } })),
      },
    }),
  },
];

describe('meta_get_performance_summary', () => {
  it('returns all sections side by side with the notes line and never adds organic and paid', async () => {
    h = await startHarness(env, splitRoutes);
    const res = await h.call('meta_get_performance_summary', range);
    expect(res.isError).toBe(false);
    const d = res.json.data;
    expect(d.range).toEqual(range);
    expect(d.notes).toEqual([NOTE]);
    expect(d.organic.facebook.page_media_view).toBe(11);
    expect(d.organic.facebook.page_media_view_split).toEqual({ paid: 3, organic: 7 });
    expect(d.organic.facebook.page_post_engagements).toBe(11);
    expect(d.organic.instagram.views).toBe(100);
    expect(d.organic.instagram.views_from_ads).toBe(30);
    expect(d.organic.instagram.views_total).toBe(100);
    expect(d.organic.instagram.reach).toBe(100);
    expect(d.paid.ad_account_id).toBe('act_111');
    expect(d.paid.currency).toBe('GBP');
    expect(d.paid.total.impressions).toBe(1000);
    expect(d.paid.total.spend).toBe(12.5);
    expect(Object.keys(d.paid.by_platform)).toEqual(['facebook', 'instagram']);
    expect(d.paid.by_platform.facebook.impressions).toBe(1000);
    // never combined: no field equals organic + paid
    expect(JSON.stringify(d)).not.toContain('"1011"');
    const adsReq = h.mock.requests.filter((r) => r.path === '/act_111/insights');
    expect(adsReq).toHaveLength(2);
    // ads time_range is inclusive, so it stops the day before `until` like the organic sections
    expect(JSON.parse(adsReq[0].query.time_range)).toEqual({ since: '2026-11-01', until: '2026-11-27' });
    expect(adsReq[0].query.fields).toBe('spend,impressions,reach,clicks,inline_link_clicks,actions,purchase_roas,account_currency');
  });

  it("source 'organic' makes no act_ requests; 'paid' makes no page/IG insights requests", async () => {
    h = await startHarness(env);
    const o = await h.call('meta_get_performance_summary', { ...range, source: 'organic' });
    expect(o.json.data.paid).toBeUndefined();
    expect(o.json.data.organic.facebook).toBeDefined();
    expect(h.mock.requests.some((r) => r.path.includes('act_'))).toBe(false);
    h.mock.requests.length = 0;
    const p = await h.call('meta_get_performance_summary', { ...range, source: 'paid' });
    expect(p.json.data.organic).toBeUndefined();
    expect(p.json.data.paid.total).toBeDefined();
    expect(h.mock.requests.some((r) => /^\/(p1|ig1)\/insights$/.test(r.path))).toBe(false);
  });

  it('a failing IG section becomes an error object, not a failed tool', async () => {
    const igFail: Route = {
      match: /^\/ig1\/insights$/,
      reply: () => ({ status: 400, body: { error: { code: 10, message: 'Application does not have permission', type: 'OAuthException' } } }),
    };
    h = await startHarness(env, [igFail]);
    const res = await h.call('meta_get_performance_summary', range);
    expect(res.isError).toBe(false);
    expect(res.json.data.organic.instagram.error.category).toBe('PERMISSION');
    expect(res.json.data.organic.facebook.page_media_view).toBeDefined();
    expect(res.json.data.paid.total).toBeDefined();
  });

  it('reports not configured without ad account default and never calls me/adaccounts', async () => {
    h = await startHarness({ ...env, META_AD_ACCOUNT_ID: '' });
    const res = await h.call('meta_get_performance_summary', range);
    expect(res.json.data.paid).toEqual({ status: 'not configured' });
    expect(h.mock.requests.some((r) => r.path === '/me/adaccounts')).toBe(false);
  });

  it('reports not configured for page and IG without defaults, without discovery', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: 'T_x', META_AD_ACCOUNT_ID: '111' });
    const res = await h.call('meta_get_performance_summary', range);
    expect(res.json.data.organic).toEqual({ facebook: { status: 'not configured' }, instagram: { status: 'not configured' } });
    expect(h.mock.requests.some((r) => r.path === '/me/accounts' || r.path === '/me/adaccounts')).toBe(false);
  });

  it('omits sections whose toolset is disabled', async () => {
    h = await startHarness({ ...env, META_TOOLSETS: 'facebook' });
    const res = await h.call('meta_get_performance_summary', range);
    expect(res.json.data.organic.facebook).toBeDefined();
    expect(res.json.data.organic.instagram).toBeUndefined();
    expect(res.json.data.paid).toBeUndefined();
  });

  it('rejects ranges over 90 days with VALIDATION', async () => {
    h = await startHarness(env);
    const res = await h.call('meta_get_performance_summary', { since: '2026-01-01', until: '2026-11-01' });
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('VALIDATION');
  });

  it('IG reach over 30 days is listed per chunk with a warning, not summed', async () => {
    h = await startHarness(env);
    const res = await h.call('meta_get_performance_summary', { since: '2026-09-01', until: '2026-11-01' });
    expect(res.json.data.organic.instagram.reach.chunks.length).toBeGreaterThan(1);
    expect(res.json.warnings.join(' ')).toContain('reach');
  });
});


describe('meta_get_performance_summary edge cases', () => {
  it('paid.total stays empty (with a warning) when only platform rows come back', async () => {
    const platformOnly: Route = {
      match: /^\/act_111\/insights$/,
      reply: (r) => ({
        body: { data: r.query.breakdowns ? [{ publisher_platform: 'facebook', impressions: '10', account_currency: 'GBP' }] : [] },
      }),
    };
    h = await startHarness(env, [platformOnly]);
    const res = await h.call('meta_get_performance_summary', { ...range, source: 'paid' });
    expect(res.json.data.paid.total).toEqual({});
    expect(res.json.data.paid.currency).toBe('GBP');
    expect(res.json.data.paid.by_platform.facebook.impressions).toBe(10);
    expect(res.json.warnings.join(' ')).toContain('no paid total');
  });

  it('warns when the is_from_ads split is not true/false shaped', async () => {
    h = await startHarness(env); // default fixture returns plain numbers for the breakdown call
    const res = await h.call('meta_get_performance_summary', { ...range, source: 'organic' });
    expect(res.json.data.organic.facebook.page_media_view_split).toBeUndefined();
    expect(res.json.warnings.join(' ')).toContain('paid/organic split unavailable');
  });
});

describe('prompts', () => {
  it('lists 7 prompts and none mentions removed metrics', async () => {
    h = await startHarness(env);
    const { prompts } = await h.client.listPrompts();
    expect(prompts).toHaveLength(7);
    expect(prompts.map((p) => p.name)).toEqual(expect.arrayContaining(['analyze_ads_performance', 'compare_organic_vs_paid']));
    const texts: Record<string, string> = {};
    for (const p of prompts) {
      const platforms = p.name === 'compare_post_performance' ? ['instagram', 'facebook'] : ['instagram'];
      for (const platform of platforms) {
        const args = Object.fromEntries((p.arguments ?? []).map((a) => [a.name, a.name === 'platform' ? platform : 'x1']));
        const got = await h.client.getPrompt({ name: p.name, arguments: args });
        texts[`${p.name}:${platform}`] = JSON.stringify(got.messages) + (p.description ?? '');
      }
    }
    expect(Object.keys(texts).filter((k) => k.startsWith('compare_post_performance'))).toHaveLength(2);
    const all = Object.values(texts).join('\n');
    for (const bad of ['page_impressions', 'post_impressions', 'page_fans', 'page_engaged_users', 'plays']) {
      expect(all, bad).not.toMatch(new RegExp(`\\b${bad}\\b`));
    }
    for (const [k, t] of Object.entries(texts)) {
      if (!k.startsWith('analyze_ads_performance')) expect(t, k).not.toMatch(/\bimpressions\b/);
    }
    expect(texts['analyze_ads_performance:instagram']).toMatch(/\bimpressions\b/);
    expect(all).toContain('meta_get_performance_summary');
  });

  it('never renders a literal default id', async () => {
    h = await startHarness(env);
    for (const platform of ['instagram', 'facebook']) {
      const got = await h.client.getPrompt({ name: 'compare_post_performance', arguments: { platform } });
      const text = JSON.stringify(got.messages);
      expect(text).not.toMatch(/_id: default/);
      expect(text).toContain('omit');
    }
  });
});

describe('summary description (fix wave)', () => {
  it('no longer says ads include the until day', async () => {
    h = await startHarness(env);
    const t = (await h.client.listTools()).tools.find((x) => x.name === 'meta_get_performance_summary')!;
    expect(t.description).not.toMatch(/include the `until` day/);
  });
});
