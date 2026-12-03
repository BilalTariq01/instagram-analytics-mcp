import type { Route } from './server.js';

// Fake tokens used by the e2e tests. Page tokens must never reach tool output.
export const PAGE_TOKENS = { p1: 'PAGE_TOKEN_ONE_secret', p2: 'PAGE_TOKEN_TWO_secret' };

// ---------------------------------------------------------------------------
// meta (shared): me, me/permissions, me/accounts, me/adaccounts
// ---------------------------------------------------------------------------

export const ALL_PERMISSIONS = [
  'instagram_basic',
  'instagram_manage_insights',
  'pages_show_list',
  'pages_read_engagement',
  'read_insights',
  'ads_read',
];

export function permissionsBody(granted: string[], declined: string[] = []) {
  return {
    data: [
      ...granted.map((permission) => ({ permission, status: 'granted' })),
      ...declined.map((permission) => ({ permission, status: 'declined' })),
    ],
  };
}

function metaRoutes(): Route[] {
  return [
    { match: /^\/me$/, reply: () => ({ body: { id: 'u1', name: 'Test User' } }) },
    { match: /^\/me\/permissions$/, reply: () => ({ body: permissionsBody(ALL_PERMISSIONS) }) },
    {
      match: /^\/me\/accounts$/,
      reply: () => ({
        body: {
          data: [
            {
              id: 'p1',
              name: 'Page One',
              category: 'Shop',
              tasks: ['ANALYZE'],
              access_token: PAGE_TOKENS.p1,
              instagram_business_account: { id: 'ig1', username: 'one_ig', name: 'One IG' },
            },
            { id: 'p2', name: 'Page Two', category: 'Blog', tasks: ['ANALYZE'], access_token: PAGE_TOKENS.p2 },
          ],
        },
      }),
    },
    {
      match: /^\/me\/adaccounts$/,
      reply: () => ({
        body: {
          data: [
            {
              id: 'act_111',
              account_id: '111',
              name: 'Main Ads',
              account_status: 1,
              currency: 'GBP',
              timezone_name: 'Europe/London',
              amount_spent: '12345',
            },
          ],
        },
      }),
    },
  ];
}

// ---------------------------------------------------------------------------
// instagram (Task 9), facebook (Task 10), ads (Task 11): append sections below
// ---------------------------------------------------------------------------

export const IG_MEDIA_ITEMS = [
  { id: 'm_feed', media_type: 'IMAGE', media_product_type: 'FEED', timestamp: '2026-11-20T10:00:00+0000', like_count: 10, comments_count: 2 },
  { id: 'm_reel', media_type: 'VIDEO', media_product_type: 'REELS', timestamp: '2026-11-21T10:00:00+0000', like_count: 30, comments_count: 4 },
  { id: 'm_story', media_type: 'IMAGE', media_product_type: 'STORY', timestamp: '2026-11-22T10:00:00+0000', like_count: 0, comments_count: 0 },
];

const insightBody = (q: Record<string, string>) => ({
  data: (q.metric ?? '').split(',').filter(Boolean).map((name) =>
    q.metric_type === 'time_series'
      ? { name, period: 'day', values: [{ value: 5, end_time: '2026-11-02T08:00:00+0000' }] }
      : q.breakdown
        ? {
            name,
            period: q.period ?? 'day',
            total_value: {
              value: 7,
              breakdowns: [{ dimension_keys: [q.breakdown], results: [{ dimension_values: ['x'], value: 7 }] }],
            },
          }
        : { name, period: q.period ?? 'day', total_value: { value: 7 } },
  ),
});

function instagramRoutes(): Route[] {
  return [
    {
      match: /^\/ig1$/,
      reply: (r) =>
        r.query.fields?.includes('business_discovery')
          ? {
              body: {
                business_discovery: {
                  username: 'nike',
                  followers_count: 1000,
                  media: {
                    data: [
                      { id: 'b1', like_count: 100, comments_count: 10 },
                      { id: 'b2', like_count: 50, comments_count: 20 },
                    ],
                  },
                },
                id: 'ig1',
              },
            }
          : { body: { id: 'ig1', username: 'one_ig', followers_count: 1000, media_count: 3 } },
    },
    { match: /^\/ig1\/insights$/, reply: (r) => ({ body: insightBody(r.query) }) },
    { match: /^\/ig1\/media$/, reply: () => ({ body: { data: IG_MEDIA_ITEMS } }) },
    { match: /^\/ig1\/stories$/, reply: () => ({ body: { data: [IG_MEDIA_ITEMS[2], { ...IG_MEDIA_ITEMS[2], id: 'm_story2' }] } }) },
    { match: /^\/ig1\/tags$/, reply: () => ({ body: { data: [{ id: 't1' }] } }) },
    { match: /^\/ig1\/content_publishing_limit$/, reply: () => ({ body: { data: [{ config: { quota_total: 100 }, quota_usage: 3 }] } }) },
    { match: /^\/ig_hashtag_search$/, reply: () => ({ body: { data: [{ id: 'h1' }] } }) },
    { match: /^\/h1\/(top_media|recent_media)$/, reply: () => ({ body: { data: [{ id: 'hm1' }] } }) },
    { match: /^\/(m_[a-z0-9]+)$/, reply: (r) => ({ body: { id: r.path.slice(1), media_type: r.path === '/m_reel' ? 'VIDEO' : 'IMAGE', media_product_type: r.path === '/m_reel' ? 'REELS' : 'FEED' } }) },
    { match: /^\/m_[a-z0-9]+\/insights$/, reply: (r) => ({ body: insightBody(r.query) }) },
    { match: /^\/m_[a-z0-9]+\/comments$/, reply: () => ({ body: { data: [{ id: 'c1', text: 'hi', replies: { data: [] } }] } }) },
    {
      method: 'POST',
      match: /^\/$/,
      reply: (r) => {
        const items = JSON.parse(new URLSearchParams(r.body).get('batch') ?? '[]') as Array<{ relative_url: string }>;
        return {
          body: items.map((it) => {
            const [path, qs] = it.relative_url.split('?');
            const q = Object.fromEntries(new URLSearchParams(qs));
            return path.startsWith('m_story2')
              ? { code: 400, body: JSON.stringify({ error: { code: 10, message: 'fewer than 5 viewers' } }) }
              : { code: 200, body: JSON.stringify(insightBody(q)) };
          }),
        };
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// facebook (Task 10)
// ---------------------------------------------------------------------------

export const FB_POSTS = [
  { id: 'p1_99', message: 'hello', created_time: '2026-11-20T10:00:00+0000', status_type: 'added_photos' },
  { id: 'p1_100', message: 'again', created_time: '2026-11-21T10:00:00+0000', status_type: 'mobile_status_update' },
];

/** Daily series for since..until (inclusive), one point per day, for time-series metrics. */
const fbInsightBody = (q: Record<string, string>) => ({
  data: (q.metric ?? '').split(',').filter(Boolean).map((name) => {
    const since = Number(q.since);
    const until = Number(q.until);
    if (Number.isFinite(since) && Number.isFinite(until)) {
      const values: Array<{ value: number; end_time: string }> = [];
      for (let t = since; t <= until; t += 86400) {
        values.push({ value: 1, end_time: new Date((t + 8 * 3600) * 1000).toISOString().replace('.000Z', '+0000') });
      }
      return { name, period: q.period ?? 'day', values };
    }
    return { name, period: 'lifetime', values: [{ value: 4 }] };
  }),
});

function facebookRoutes(): Route[] {
  return [
    { match: /^\/p1$/, reply: () => ({ body: { id: 'p1', name: 'Page One', fan_count: 10, followers_count: 12 } }) },
    { match: /^\/p1\/insights$/, reply: (r) => ({ body: fbInsightBody(r.query) }) },
    { match: /^\/p1\/(posts|feed|published_posts)$/, reply: () => ({ body: { data: FB_POSTS } }) },
    { match: /^\/p1\/(videos|video_reels)$/, reply: () => ({ body: { data: [{ id: 'v1', title: 'vid' }] } }) },
    { match: /^\/p1_[0-9]+\/insights$/, reply: (r) => ({ body: fbInsightBody({ metric: r.query.metric }) }) },
    { match: /^\/(p1_[0-9]+|v1)\/comments$/, reply: () => ({ body: { data: [{ id: 'c1', message: 'nice', like_count: 1 }] } }) },
    { match: /^\/v1\/video_insights$/, reply: (r) => ({ body: fbInsightBody({ metric: r.query.metric }) }) },
  ];
}

// ---------------------------------------------------------------------------
// ads (Task 11)
// ---------------------------------------------------------------------------

export const ADS_INSIGHT_ROW = {
  account_currency: 'GBP',
  date_start: '2026-11-01',
  date_stop: '2026-11-30',
  spend: '12.50',
  impressions: '1000',
  actions: [{ action_type: 'link_click', value: '40' }],
};

/** One row per publisher_platform when that breakdown is requested, else a single row. */
export const adsInsightRows = (q: Record<string, string>) =>
  (q.breakdowns ?? '').split(',').includes('publisher_platform')
    ? ['facebook', 'instagram'].map((p) => ({ ...ADS_INSIGHT_ROW, publisher_platform: p }))
    : [ADS_INSIGHT_ROW];

function adsRoutes(): Route[] {
  return [
    { method: 'GET', match: /^\/(act_111|c1|as1|ad1)\/insights$/, reply: (r) => ({ body: { data: adsInsightRows(r.query) } }) },
    { method: 'POST', match: /^\/act_111\/insights$/, reply: () => ({ body: { report_run_id: 'r1' } }) },
    { match: /^\/r1$/, reply: () => ({ body: { id: 'r1', async_status: 'Job Completed', async_percent_completion: 100 } }) },
    { match: /^\/r1\/insights$/, reply: () => ({ body: { data: [ADS_INSIGHT_ROW] } }) },
    { match: /^\/act_111\/campaigns$/, reply: () => ({ body: { data: [{ id: 'c1', name: 'Camp', effective_status: 'ACTIVE', daily_budget: '5000' }] } }) },
    { match: /^\/(act_111|c1)\/adsets$/, reply: () => ({ body: { data: [{ id: 'as1', name: 'Set', daily_budget: '2500' }] } }) },
    { match: /^\/(act_111|as1)\/ads$/, reply: () => ({ body: { data: [{ id: 'ad1', name: 'Ad', creative: { id: 'cr1', effective_object_story_id: 'p1_99' } }] } }) },
  ];
}

export function defaultRoutes(): Route[] {
  return [...metaRoutes(), ...instagramRoutes(), ...facebookRoutes(), ...adsRoutes()];
}
