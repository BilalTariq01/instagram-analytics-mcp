import type { BreakdownDef, MetricDef } from './types.js';

function f(name: string, status: MetricDef['status'] = 'current', extra: Partial<MetricDef> = {}): MetricDef {
  return { name, object: 'ads', description: `Ads insights field ${name}.`, status, ...extra };
}
const cur = (names: string[]): MetricDef[] => names.map((n) => f(n));

export const ADS_FIELDS: MetricDef[] = [
  ...cur(['account_id', 'account_name', 'account_currency', 'campaign_id', 'campaign_name', 'adset_id', 'adset_name', 'ad_id', 'ad_name',
    'objective', 'optimization_goal', 'buying_type', 'attribution_setting', 'date_start', 'date_stop']),
  ...cur(['spend', 'impressions', 'reach', 'frequency', 'clicks', 'cpc', 'cpm', 'cpp', 'ctr', 'social_spend', 'full_view_impressions']),
  f('unique_impressions', 'deprecated', { replacement: 'reach', description: 'Not a valid ads insights field on v27 (Meta #100). Use reach.' }),
  ...cur(['inline_link_clicks', 'inline_link_click_ctr', 'cost_per_inline_link_click', 'inline_post_engagement', 'outbound_clicks', 'website_ctr', 'cost_per_unique_click']),
  ...cur(['unique_clicks', 'unique_inline_link_clicks']),
  ...cur(['actions', 'action_values', 'cost_per_action_type']),
  ...cur(['unique_actions']),
  ...cur(['cost_per_unique_action_type', 'conversions', 'conversion_values', 'cost_per_conversion', 'results', 'cost_per_result', 'dda_results',
    'purchase_roas', 'website_purchase_roas', 'mobile_app_purchase_roas', 'instagram_profile_visits']),
  ...cur(['video_play_actions', 'video_p25_watched_actions', 'video_p50_watched_actions', 'video_p75_watched_actions', 'video_p95_watched_actions',
    'video_p100_watched_actions', 'video_30_sec_watched_actions', 'video_avg_time_watched_actions', 'video_thruplay_watched_actions',
    'cost_per_thruplay', 'canvas_avg_view_time']),
  ...cur(['quality_ranking', 'engagement_rate_ranking', 'conversion_rate_ranking']),
  ...['app_store_clicks', 'newsfeed_avg_position', 'newsfeed_clicks', 'newsfeed_impressions', 'relevance_score'].map((n) =>
    f(n, 'deprecated', { description: `Legacy ads field ${n}; never available with breakdowns.` })),
];

export const ADS_DEFAULT_FIELDS: string[] = [
  'spend', 'impressions', 'reach', 'frequency', 'clicks', 'ctr', 'cpc', 'cpm', 'inline_link_clicks', 'actions', 'action_values',
  'cost_per_action_type', 'purchase_roas', 'results', 'cost_per_result', 'account_currency', 'attribution_setting',
];

const bd = (name: string, extra: Partial<BreakdownDef> = {}): BreakdownDef => ({ name, object: 'ads', status: 'current', ...extra });

export const ADS_BREAKDOWNS: BreakdownDef[] = [
  ...['age', 'gender', 'country', 'region', 'comscore_market', 'publisher_platform', 'platform_position', 'device_platform', 'impression_device',
    'hourly_stats_aggregated_by_advertiser_time_zone', 'hourly_stats_aggregated_by_audience_time_zone', 'frequency_value', 'product_id',
    'place_page_id', 'app_id', 'image_asset', 'video_asset', 'body_asset', 'title_asset', 'description_asset', 'call_to_action_asset',
    'link_url_asset', 'ad_format_asset', 'instagram_ads_follow_type', 'instagram_ads_instagram_media_product_type',
    'instagram_ads_time_since_creation_bucket', 'pa_creator_ig_handle', 'mmm'].map((n) => bd(n)),
  bd('dma', { status: 'deprecated', replacement: 'comscore_market', removedOn: '2026-06-22' }),
];

export const ADS_ATTRIBUTION_WINDOWS: string[] = ['1d_click', '7d_click', '28d_click', '1d_view', '1d_ev', 'dda', 'default'];

export const ADS_DATE_PRESETS: string[] = [
  'today', 'yesterday', 'this_month', 'last_month', 'this_quarter', 'maximum', 'data_maximum', 'last_3d', 'last_7d', 'last_14d', 'last_28d',
  'last_30d', 'last_90d', 'last_week_mon_sun', 'last_week_sun_sat', 'last_quarter', 'last_year', 'this_week_mon_today', 'this_week_sun_today', 'this_year',
];

export interface AdsInsightsInput {
  fields?: string[];
  breakdowns?: string[];
  actionBreakdowns?: string[];
  attributionWindows?: string[];
  datePreset?: string;
  timeRange?: { since: string; until: string };
}
