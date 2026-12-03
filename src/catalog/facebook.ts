import type { BreakdownDef, MetricDef, MetricObject, RemovedPattern } from './types.js';

const DWM = ['day', 'week', 'days_28'];
const REACTIONS = ['like', 'love', 'wow', 'haha', 'sorry', 'anger'];

function paidOrganicOf(name: string): MetricDef['paidOrganic'] {
  if (/_paid(_unique)?$/.test(name)) return 'paid';
  if (/_organic(_unique)?$/.test(name)) return 'organic';
  if (/by_paid_non_paid/.test(name)) return 'split';
  return undefined;
}

function def(object: MetricObject, name: string, extra: Partial<MetricDef> = {}): MetricDef {
  const paidOrganic = paidOrganicOf(name);
  return {
    name,
    object,
    description: `${object} metric ${name}.`,
    status: 'current',
    ...(paidOrganic ? { paidOrganic } : {}),
    ...extra,
  };
}

function many(object: MetricObject, names: string[], extra: Partial<MetricDef> = {}): MetricDef[] {
  return names.map((n) => def(object, n, extra));
}

function removed(object: MetricObject, names: string[], removedOn: string, replacement?: string): MetricDef[] {
  return names.map((name) => ({
    name,
    object,
    description: `Removed ${object} metric${replacement ? ` (use ${replacement})` : ''}.`,
    status: 'deprecated' as const,
    removedOn,
    ...(replacement ? { replacement } : {}),
  }));
}

const sum = { aggregation: 'sum' } as const;
const uniq = { aggregation: 'unique' } as const;

// Page metrics

export const PAGE_METRICS: MetricDef[] = [
  def('page', 'page_media_view', { periods: DWM, breakdowns: ['is_from_ads', 'is_from_followers'], paidOrganic: 'split', ...sum, description: 'Media views (replaces page_impressions); split by is_from_ads.' }),
  def('page', 'page_total_media_view_unique', { periods: DWM, ...uniq, description: 'Unique viewers of page media.' }),
  def('page', 'page_post_engagements', { periods: DWM, ...sum }),
  def('page', 'page_total_actions', { periods: DWM, ...sum }),
  def('page', 'page_follows', { periods: ['day'], aggregation: 'snapshot', description: 'Page follows (replaces page_fans).' }),
  def('page', 'page_daily_follows', { status: 'unverified', periods: ['day'], ...sum }),
  def('page', 'page_daily_follows_unique', { periods: DWM, ...sum }),
  def('page', 'page_daily_unfollows_unique', { periods: DWM, ...sum }),
  def('page', 'page_lifetime_engaged_followers_unique', { status: 'unverified', ...uniq }),
  def('page', 'page_fan_adds_by_paid_non_paid_unique', { status: 'unverified', periods: ['day'], ...uniq }),
  def('page', 'page_follows_city', { status: 'unverified', aggregation: 'snapshot' }),
  def('page', 'page_follows_country', { status: 'unverified', aggregation: 'snapshot' }),
  def('page', 'page_views_total', { periods: DWM, ...sum }),
  ...REACTIONS.map((r) => def('page', `page_actions_post_reactions_${r}_total`, { periods: DWM, ...sum })),
  def('page', 'page_actions_post_reactions_total', { periods: ['day'], ...sum }),
  ...[
    'page_video_views', 'page_video_views_paid', 'page_video_views_organic', 'page_video_views_by_paid_non_paid',
    'page_video_views_autoplayed', 'page_video_views_click_to_play', 'page_video_views_by_uploaded_hosted', 'page_video_repeat_views',
  ].map((n) => def('page', n, { periods: DWM, ...sum })),
  ...[
    'page_video_complete_views_30s', 'page_video_complete_views_30s_paid', 'page_video_complete_views_30s_organic',
    'page_video_complete_views_30s_autoplayed', 'page_video_complete_views_30s_click_to_play',
    'page_video_complete_views_30s_repeat_views',
  ].map((n) => def('page', n, { periods: DWM, ...sum })),
  def('page', 'page_video_complete_views_30s_unique', { periods: DWM, ...uniq }),
  def('page', 'page_video_view_time', { periods: ['day'], ...sum }),
  def('page', 'page_tab_views_login_top', { periods: ['day', 'week'], ...sum }),
  def('page', 'page_tab_views_login_top_unique', { periods: ['day', 'week'], ...uniq }),
  def('page', 'page_tab_views_logout_top', { periods: ['day'], ...sum }),
  def('page', 'content_monetization_earnings', { status: 'unverified' }),
  def('page', 'monetization_approximate_earnings', { status: 'unverified' }),
  // 2024-03-14 batch (named rows only; wildcard families are in REMOVED_PATTERNS)
  ...removed('page', ['page_engaged_users', 'page_fans_gender_age'], '2024-03-14'),
  // 2025-11-15 batch
  ...removed('page', ['page_fans', 'page_fans_city', 'page_fans_country'], '2025-11-15', 'page_follows'),
  ...removed('page', ['page_fans_locale'], '2025-11-15', 'page_follows'),
  ...removed('page', ['page_fan_adds', 'page_fan_adds_unique'], '2025-11-15', 'page_daily_follows_unique'),
  ...removed('page', ['page_fan_removes', 'page_fan_removes_unique'], '2025-11-15', 'page_daily_unfollows_unique'),
  ...removed('page', ['page_impressions', 'page_impressions_paid', 'page_impressions_viral', 'page_impressions_nonviral'], '2025-11-15', 'page_media_view'),
  // v25.0 / 2026-06-15 batch
  ...removed(
    'page',
    [
      'page_impressions_unique', 'page_impressions_paid_unique', 'page_impressions_viral_unique',
      'page_impressions_nonviral_unique', 'page_posts_served_impressions_organic_unique', 'page_video_views_unique',
    ],
    '2026-06-15',
    'page_total_media_view_unique',
  ),
];

// Post metrics

const LT = ['lifetime'];

export const POST_METRICS: MetricDef[] = [
  def('post', 'post_media_view', { periods: LT, breakdowns: ['is_from_ads', 'is_from_followers'], paidOrganic: 'split', description: 'Media views (replaces post_impressions); split by is_from_ads.' }),
  def('post', 'post_total_media_view_unique', { periods: LT }),
  def('post', 'post_clicks', { periods: LT }),
  def('post', 'post_clicks_by_type', { periods: LT }),
  ...REACTIONS.map((r) => def('post', `post_reactions_${r}_total`, { periods: LT })),
  def('post', 'post_reactions_by_type_total', { periods: LT }),
  ...['post_video_views', 'post_video_views_organic', 'post_video_views_paid'].map((n) => def('post', n, { periods: ['lifetime', 'day'] })),
  ...[
    'post_video_views_autoplayed', 'post_video_views_clicked_to_play', 'post_video_views_sound_on', 'post_video_views_15s',
    'post_video_views_60s_excludes_shorter',
    'post_video_complete_views_organic', 'post_video_complete_views_paid',
    'post_video_complete_views_organic_unique', 'post_video_complete_views_paid_unique',
    'post_video_complete_views_30s_autoplayed', 'post_video_complete_views_30s_clicked_to_play',
    'post_video_complete_views_30s_organic', 'post_video_complete_views_30s_paid', 'post_video_complete_views_30s_unique',
    'post_video_avg_time_watched', 'post_video_length', 'post_video_view_time', 'post_video_view_time_organic',
    'post_video_view_time_by_age_bucket_and_gender', 'post_video_view_time_by_region_id', 'post_video_view_time_by_country_id',
    'post_video_view_time_by_distribution_type', 'post_video_views_by_distribution_type',
    'post_video_retention_graph', 'post_video_retention_graph_clicked_to_play', 'post_video_retention_graph_autoplayed',
    'post_video_social_actions_count_unique', 'post_activity_by_action_type', 'post_activity_by_action_type_unique',
  ].map((n) => def('post', n, { periods: LT })),
  // 2024-03-14 batch
  ...removed('post', ['post_activity', 'post_activity_unique', 'post_engaged_users'], '2024-03-14'),
  // 2025-11-15 batch
  ...removed(
    'post',
    ['post_impressions', 'post_impressions_paid', 'post_impressions_fan', 'post_impressions_organic', 'post_impressions_viral', 'post_impressions_nonviral'],
    '2025-11-15',
    'post_media_view',
  ),
  // v25.0 / 2026-06-15 batch
  ...removed(
    'post',
    [
      'post_impressions_unique', 'post_impressions_paid_unique', 'post_impressions_fan_unique', 'post_impressions_organic_unique',
      'post_impressions_viral_unique', 'post_impressions_nonviral_unique', 'post_video_views_unique',
      'post_video_views_organic_unique', 'post_video_views_paid_unique',
    ],
    '2026-06-15',
    'post_total_media_view_unique',
  ),
];

// Video / Reels metrics (video_insights)

export const VIDEO_METRICS: MetricDef[] = [
  ...many('video', [
    'blue_reels_play_count', 'fb_reels_total_plays', 'fb_reels_replay_count', 'post_video_avg_time_watched', 'post_video_followers',
    'post_video_likes_by_reaction_type', 'post_video_retention_graph', 'post_video_social_actions', 'post_video_view_time',
    'total_video_views', 'total_video_views_organic', 'total_video_views_paid', 'total_video_views_autoplayed',
    'total_video_views_clicked_to_play', 'total_video_views_sound_on', 'total_video_complete_views',
    'total_video_complete_views_organic', 'total_video_complete_views_paid', 'total_video_complete_views_auto_played',
    'total_video_complete_views_clicked_to_play', 'total_video_10s_views', 'total_video_15s_views', 'total_video_30s_views',
    'total_video_60s_excludes_shorter_views', 'total_video_avg_time_watched', 'total_video_view_total_time',
    'total_video_view_total_time_organic', 'total_video_view_total_time_paid', 'total_video_retention_graph',
    'total_video_reactions_by_type_total', 'total_video_stories_by_action_type',
  ], { periods: LT }),
  ...removed('video', ['total_video_views_unique', 'total_video_views_organic_unique', 'total_video_views_paid_unique'], '2026-06-15', 'post_total_media_view_unique'),
  // removedOn inferred from the v27.0 release (2026-11-04): research says "gone on all versions from Nov 2026".
  ...removed('video', ['total_video_consumption_rate'], '2026-11-04'),
  // Research: "post_impressions_unique (Reels, UNVERIFIED)"; removal date taken from the post batch.
  ...removed('video', ['post_impressions_unique'], '2026-06-15', 'post_total_media_view_unique'),
];

/** Wildcard families from the removal batches (`name*`), rejected before any API call. */
export const REMOVED_PATTERNS: RemovedPattern[] = [
  { object: 'page', pattern: /^page_(consumptions|positive_feedback|negative_feedback|views_logged_in_|content_activity)/, removedOn: '2024-03-14' },
  { object: 'page', pattern: /^page_video_views_10s/, removedOn: '2024-03-14' },
  { object: 'post', pattern: /^post_impressions_fan_paid/, removedOn: '2024-03-14' },
  { object: 'page', pattern: /^page_posts_impressions/, removedOn: '2026-06-15', replacement: 'page_total_media_view_unique' },
  { object: 'video', pattern: /^total_video_impressions/, removedOn: '2026-06-15' },
];

export const FB_BREAKDOWNS: BreakdownDef[] = [
  { name: 'is_from_ads', object: 'page', status: 'current' },
  { name: 'is_from_followers', object: 'page', status: 'current' },
  { name: 'is_from_ads', object: 'post', status: 'current' },
  { name: 'is_from_followers', object: 'post', status: 'current' },
];
