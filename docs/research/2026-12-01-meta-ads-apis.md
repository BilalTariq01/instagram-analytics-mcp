# Meta Marketing API (Ads Insights) research 2026-12-01

Source of truth for `src/catalog/ads.ts`. Docs are migrating to developers.facebook.com/documentation/ads-commerce/ (index: .../ads-commerce/llms.txt). UNVERIFIED = confirm in live smoke test.

## Versions
Supported: v25.0 (until 2027-02-23), v26.0, v27.0 (2026-11-04, current, no insights changes). v24 expired. Default v27.0.
v25: failed async report runs return error_code/error_message/error_subcode/error_user_title/error_user_msg.

## Discovery
- `GET /me/adaccounts` (fields: id, account_id, name, account_status, disable_reason, currency, timezone_name, timezone_offset_hours_utc, amount_spent, balance, spend_cap, business{id,name}).
- `GET /{business-id}/owned_ad_accounts`, `/{business-id}/client_ad_accounts` (needs business_management, UNVERIFIED).
- account_status: 1 ACTIVE, 2 DISABLED, 3 UNSETTLED, 7 PENDING_RISK_REVIEW, 8 PENDING_SETTLEMENT, 9 IN_GRACE_PERIOD, 100 PENDING_CLOSURE, 101 CLOSED, 201 ANY_ACTIVE, 202 ANY_CLOSED.
- amount_spent, balance, spend_cap, daily_budget, lifetime_budget, budget_remaining, bid_amount: numeric strings, likely minor units (docs conflict) - always return currency + note.
- Campaigns `GET /act_{id}/campaigns`: fields id, name, status, configured_status, effective_status, objective (OUTCOME_APP_PROMOTION|AWARENESS|ENGAGEMENT|LEADS|SALES|TRAFFIC), daily_budget, lifetime_budget, budget_remaining, bid_strategy, buying_type, special_ad_categories, start_time, stop_time, created_time, updated_time. Param effective_status=[...]: ACTIVE, PAUSED, DELETED, PENDING_REVIEW, DISAPPROVED, PREAPPROVED, PENDING_BILLING_INFO, CAMPAIGN_PAUSED, ARCHIVED, ADSET_PAUSED, IN_PROCESS, WITH_ISSUES. No filter = excludes ARCHIVED and DELETED.
- Ad sets `GET /act_{id}/adsets` or `/{campaign-id}/adsets`: + campaign_id, optimization_goal, billing_event, bid_amount, destination_type, start_time, end_time, targeting, learning_stage_info.
- Ads `GET /act_{id}/ads` (or /{adset-id}/ads): + adset_id, campaign_id, creative{id,name,object_story_id,effective_object_story_id,effective_instagram_media_id,instagram_permalink_url,source_instagram_media_id,thumbnail_url,body,title,call_to_action_type,object_type,status}, issues_info, preview_shareable_link.

## Insights `GET /{act_id|campaign|adset|ad}/insights`
Params: level (ad|adset|campaign|account); date_preset (today, yesterday, this_month, last_month, this_quarter, maximum, data_maximum, last_3d, last_7d, last_14d, last_28d, last_30d (default), last_90d, last_week_mon_sun, last_week_sun_sat, last_quarter, last_year, this_week_mon_today, this_week_sun_today, this_year); time_range {since,until YYYY-MM-DD} (overrides preset; >37 months back -> 3018); time_ranges; time_increment (all_days | monthly | 1-90); breakdowns; action_breakdowns (default action_type; action_type, action_device, action_destination, action_target_id, action_reaction, action_video_sound, action_video_type, action_carousel_card_id, action_carousel_card_name, conversion_destination); action_attribution_windows; filtering [{field,operator,value}] (operators EQUAL, NOT_EQUAL, GREATER_THAN, GREATER_THAN_OR_EQUAL, LESS_THAN, LESS_THAN_OR_EQUAL, IN_RANGE, NOT_IN_RANGE, CONTAIN, NOT_CONTAIN, IN, NOT_IN, STARTS_WITH, ENDS_WITH, ANY, ALL, NONE, AFTER, BEFORE, ON_OR_AFTER, ON_OR_BEFORE); sort (single, e.g. spend_descending); default_summary; fields; limit.
Ignored since 2025-06-10: use_unified_attribution_setting, action_report_time (results follow ad set attribution setting).

### Fields (curated catalog; others pass through with warning)
Identity: account_id, account_name, account_currency, campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name, objective, optimization_goal, buying_type (campaign only), attribution_setting, date_start, date_stop.
Delivery/cost: spend, impressions, reach, frequency, clicks, cpc, cpm, cpp, ctr, social_spend, full_view_impressions, unique_impressions (REMOVED: #100 invalid field on v27, live 2026-12-03; use reach).
Clicks: inline_link_clicks, inline_link_click_ctr, cost_per_inline_link_click, inline_post_engagement, outbound_clicks, website_ctr, cost_per_unique_click, unique_clicks, unique_inline_link_clicks (live-verified 2026-12-03).
Actions/conversions: actions, action_values, cost_per_action_type, unique_actions, cost_per_unique_action_type, conversions, conversion_values, cost_per_conversion, results, cost_per_result, dda_results, purchase_roas, website_purchase_roas, mobile_app_purchase_roas, instagram_profile_visits (2025-10-29).
Video: video_play_actions, video_p25_watched_actions, video_p50_watched_actions, video_p75_watched_actions, video_p95_watched_actions, video_p100_watched_actions, video_30_sec_watched_actions, video_avg_time_watched_actions, video_thruplay_watched_actions, cost_per_thruplay, canvas_avg_view_time.
Ranking (ad level, accepted on v27 live 2026-12-03): quality_ranking, engagement_rate_ranking, conversion_rate_ranking.
Never with breakdowns: app_store_clicks, newsfeed_avg_position, newsfeed_clicks, newsfeed_impressions, relevance_score (legacy, reject).
Default field set: spend, impressions, reach, frequency, clicks, ctr, cpc, cpm, inline_link_clicks, actions, action_values, cost_per_action_type, purchase_roas, results, cost_per_result, account_currency, attribution_setting.

### Breakdowns
Allowed: age, gender, country, region, comscore_market, publisher_platform, platform_position, device_platform, impression_device, hourly_stats_aggregated_by_advertiser_time_zone, hourly_stats_aggregated_by_audience_time_zone, frequency_value, product_id, place_page_id, app_id, image_asset, video_asset, body_asset, title_asset, description_asset, call_to_action_asset, link_url_asset, ad_format_asset, instagram_ads_follow_type, instagram_ads_instagram_media_product_type, instagram_ads_time_since_creation_bucket, pa_creator_ig_handle, mmm (async only).
Removed: dma (2026-06-22 -> comscore_market).
Combination rules:
- age+gender ok (either alone ok).
- publisher_platform with platform_position and/or impression_device; device_platform with publisher_platform/platform_position.
- impression_device never alone (needs publisher_platform or action_device).
- country, region, comscore_market, product_id, hourly_* , frequency_value, pa_creator_ig_handle: single only.
- hourly: no reach/frequency/unique_*/video_* (warn), 13 months history.
- frequency_value: only reach, 6 months.
- region: not with video_p* or video_avg_time_watched_actions.
- asset breakdowns: only impressions, clicks, spend, reach, actions, action_values.
- From 2026-08-06 impression_device, audience-tz hourly, frequency_value need per-account opt-in in Ads Manager, else empty (warn).
- Facebook vs Instagram: publisher_platform values facebook, instagram, audience_network, messenger, threads(UNVERIFIED). Filtering on publisher_platform: UNVERIFIED -> implement platform shortcut as breakdown + client-side filter.

### Attribution windows
Valid: 1d_click, 7d_click, 28d_click, 1d_view, 1d_ev, dda, default. 7d_view and 28d_view return no data since 2026-01-12 (reject). Unique fields and hourly: 13 months; totals 37 months.

## Async
POST /{object}/insights (same params) -> {report_run_id} (expires 30 days). Poll GET /{report_run_id} fields async_status ("Job Not Started|Job Started|Job Running|Job Completed|Job Failed|Job Skipped"), async_percent_completion, + error_* (v25+). Results: GET /{report_run_id}/insights (paged). Use when sync gives 100/1487534, mmm, reach breakdowns >13 months. Reach-breakdown async capped 10 per account per day. Data refreshes ~15 min, final after 28 days.

## Rate limits
ads_insights BUC per account/hour: (190000 Full | 600 Limited) + 400*active ads. Headers: X-Business-Use-Case-Usage (type ads_insights|ads_management, estimated_time_to_regain_access MINUTES, ads_api_access_tier), X-Ad-Account-Usage (acc_id_util_pct, reset_time_duration), X-FB-Ads-Insights-Throttle (app_id_util_pct, acc_id_util_pct), X-App-Usage.
Codes: 80000/2446079 insights BUC · 80004 management BUC · 80003 custom audience · 17/2446079 user limit (300s Limited, 60s Full) · 613/1487742 too many calls from account · 613 abuse · 4 (subcodes 1504022, 1504039) app/global insights throttle · 100/1487534 too much data -> async · 3018 >37 months · 2635 deprecated version · 190 token · 200/10 permission.

## Permissions / tokens
ads_read sufficient. business_management for business edges. Long-lived user tokens ~60 days; system user tokens may be non-expiring. App may require appsecret_proof (HMAC-SHA256 of token with app secret) when "Require App Secret" is on.

## Organic <-> paid linkage (phase 2)
Ad creative effective_object_story_id = FB post id; effective_instagram_media_id = IG media id. IG media boost_ads_list lists active ads. IG organic metrics vs total_* include ads. FB post_media_view / page_media_view breakdown is_from_ads.
