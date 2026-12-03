import type { BreakdownDef, IgMediaKind, MetricDef } from './types.js';

const MPT = ['media_product_type'];

function user(
  name: string,
  description: string,
  extra: Partial<MetricDef> = {},
): MetricDef {
  return {
    name,
    object: 'ig_user',
    description,
    status: 'current',
    periods: ['day'],
    metricTypes: ['total_value'],
    ...extra,
  };
}

function removedUser(name: string, removedOn: string, replacement: string): MetricDef {
  return {
    name,
    object: 'ig_user',
    description: `Removed IG user metric (use ${replacement}).`,
    status: 'deprecated',
    removedOn,
    replacement,
  };
}

const DEMOGRAPHIC_BREAKDOWNS = ['age', 'city', 'country', 'gender'];

export const IG_USER_METRICS: MetricDef[] = [
  user('views', 'Views of content (organic and paid).', { breakdowns: ['follower_type', ...MPT], aggregation: 'sum', paidOrganic: 'split' }),
  user('reach', 'Unique accounts that saw content.', { metricTypes: ['total_value', 'time_series'], breakdowns: [...MPT, 'follow_type'], aggregation: 'unique', paidOrganic: 'split' }),
  user('accounts_engaged', 'Unique accounts that interacted with content.', { aggregation: 'unique' }),
  user('total_interactions', 'Likes, comments, saves, shares and reposts.', { breakdowns: MPT, aggregation: 'sum', paidOrganic: 'split' }),
  user('likes', 'Likes on content.', { breakdowns: MPT, aggregation: 'sum', paidOrganic: 'split' }),
  user('comments', 'Comments on content.', { breakdowns: MPT, aggregation: 'sum', paidOrganic: 'split' }),
  user('saves', 'Saves of content.', { breakdowns: MPT, aggregation: 'sum', paidOrganic: 'split' }),
  user('shares', 'Shares of content.', { breakdowns: MPT, aggregation: 'sum', paidOrganic: 'split' }),
  user('replies', 'Story replies.', { aggregation: 'sum' }),
  user('reposts', 'Reposts of content (since 2025-12-03).', { aggregation: 'sum' }),
  user('follows_and_unfollows', 'Follows and unfollows.', { breakdowns: ['follow_type'], aggregation: 'sum' }),
  user('profile_links_taps', 'Taps on profile contact links.', { breakdowns: ['contact_button_type'], aggregation: 'sum' }),
  user('follower_demographics', 'Follower demographics (needs 100+ followers).', {
    periods: ['lifetime'], breakdowns: DEMOGRAPHIC_BREAKDOWNS, aggregation: 'snapshot', requires: { timeframe: true },
  }),
  user('engaged_audience_demographics', 'Engaged audience demographics (needs 100+ engagements).', {
    periods: ['lifetime'], breakdowns: DEMOGRAPHIC_BREAKDOWNS, aggregation: 'snapshot', requires: { timeframe: true },
  }),
  user('follower_count', 'Daily follower count change (100+ followers, last 30 days excl. today).', {
    status: 'unverified', metricTypes: ['time_series'], aggregation: 'snapshot',
  }),
  user('online_followers', 'When followers are online (last 30 days).', {
    status: 'unverified', periods: ['lifetime'], metricTypes: undefined, aggregation: 'snapshot',
  }),
  removedUser('impressions', '2025-04-21', 'views'),
  removedUser('email_contacts', '2025-01-08', 'profile_links_taps'),
  removedUser('get_direction_clicks', '2025-01-08', 'profile_links_taps'),
  removedUser('phone_call_clicks', '2025-01-08', 'profile_links_taps'),
  removedUser('text_message_clicks', '2025-01-08', 'profile_links_taps'),
  removedUser('website_clicks', '2025-01-08', 'profile_links_taps'),
  removedUser('profile_views', '2025-01-08', 'profile_links_taps'),
  // Research: removal date UNVERIFIED.
  removedUser('reached_audience_demographics', 'unknown', 'engaged_audience_demographics'),
];

const F: IgMediaKind = 'FEED';
const R: IgMediaKind = 'REELS';
const S: IgMediaKind = 'STORY';

function media(
  name: string,
  description: string,
  mediaKinds: IgMediaKind[],
  extra: Partial<MetricDef> = {},
): MetricDef {
  return { name, object: 'ig_media', description, status: 'current', mediaKinds, periods: ['lifetime'], ...extra };
}

function removedMedia(name: string, removedOn: string): MetricDef {
  return {
    name,
    object: 'ig_media',
    description: 'Removed IG media metric (use views).',
    status: 'deprecated',
    removedOn,
    replacement: 'views',
  };
}

export const IG_MEDIA_METRICS: MetricDef[] = [
  media('views', 'Views (organic only).', [F, R, S], { paidOrganic: 'organic' }),
  media('reach', 'Unique accounts reached.', [F, R, S]),
  media('total_interactions', 'Interactions (organic).', [F, R, S], { paidOrganic: 'organic' }),
  media('likes', 'Likes (organic).', [F, R], { paidOrganic: 'organic' }),
  media('comments', 'Comments (organic).', [F, R], { paidOrganic: 'organic' }),
  media('saved', 'Saves (user level metric is `saves`).', [F, R]),
  media('shares', 'Shares.', [F, R, S]),
  media('reposts', 'Reposts (since 2025-12-03).', [F, R, S]),
  media('follows', 'Follows from this media.', [F, S]),
  media('profile_visits', 'Profile visits from this media.', [F, S]),
  media('profile_activity', 'Profile actions taken after viewing.', [F, S], { breakdowns: ['action_type'] }),
  media('navigation', 'Story navigation actions.', [S], { breakdowns: ['story_navigation_action_type'] }),
  media('replies', 'Story replies (0 in EU/Japan).', [S]),
  media('link_clicks', 'Story link clicks (since 2026-06-22).', [S]),
  media('ig_reels_avg_watch_time', 'Average Reel watch time.', [R]),
  media('ig_reels_video_view_total_time', 'Total Reel watch time.', [R]),
  media('reels_skip_rate', 'Reel skip rate (since 2025-12-03).', [R]),
  media('crossposted_views', 'Views of the crossposted copy; errors if not shared to Facebook.', [R], { requires: { sharedToFacebook: true } }),
  media('facebook_views', 'Facebook views; errors if not shared to Facebook.', [F, R, S], { requires: { sharedToFacebook: true } }),
  media('total_views', 'Views, organic plus ads.', [F, R, S], { paidOrganic: 'total' }),
  media('total_likes', 'Likes, organic plus ads.', [F, R], { paidOrganic: 'total' }),
  media('total_comments', 'Comments, organic plus ads.', [F, R], { paidOrganic: 'total' }),
  removedMedia('impressions', '2025-04-21'),
  removedMedia('plays', '2025-04-21'),
  removedMedia('clips_replays_count', '2025-04-21'),
  removedMedia('ig_reels_aggregated_all_plays_count', '2025-04-21'),
  removedMedia('video_views', '2025-01-08'),
];

export const IG_BREAKDOWNS: BreakdownDef[] = [
  { name: 'media_product_type', object: 'ig_user', values: ['AD', 'POST', 'CAROUSEL_CONTAINER', 'REEL', 'STORY'], status: 'current' },
  { name: 'follow_type', object: 'ig_user', values: ['FOLLOWER', 'NON_FOLLOWER', 'UNKNOWN'], status: 'current' },
  { name: 'follower_type', object: 'ig_user', status: 'current' },
  { name: 'contact_button_type', object: 'ig_user', values: ['BOOK_NOW', 'CALL', 'DIRECTION', 'EMAIL', 'INSTANT_EXPERIENCE', 'TEXT', 'UNDEFINED'], status: 'current' },
  { name: 'age', object: 'ig_user', status: 'current' },
  { name: 'city', object: 'ig_user', status: 'current' },
  { name: 'country', object: 'ig_user', status: 'current' },
  { name: 'gender', object: 'ig_user', status: 'current' },
  { name: 'action_type', object: 'ig_media', values: ['BIO_LINK_CLICKED', 'CALL', 'DIRECTION', 'EMAIL', 'OTHER', 'TEXT'], status: 'current' },
  { name: 'story_navigation_action_type', object: 'ig_media', values: ['SWIPE_FORWARD', 'TAP_BACK', 'TAP_EXIT', 'TAP_FORWARD'], status: 'current' },
];
