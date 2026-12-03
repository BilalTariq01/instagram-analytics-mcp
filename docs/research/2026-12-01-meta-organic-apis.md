# Meta organic analytics APIs (research 2026-12-01)

Source of truth for `src/catalog/instagram.ts` and `src/catalog/facebook.ts`. Collected from developers.facebook.com on 2026-12-01. UNVERIFIED = not confirmed on an official page; catalog status `unverified` until the live smoke test confirms it. Meta's reference tables still list many removed metrics: always trust the changelog / deprecated-metrics pages over reference tables.

## Versions (https://developers.facebook.com/docs/graph-api/changelog)
v27.0 2026-11-04 (latest) · v26.0 2026-07-29 · v25.0 2026-02-18 (until 2028-07-29) · v24.0 2025-10-08 · v23.0 2025-05-29 · v22.0 2025-01-21 · v21.0 expires 2027-01-21. Default v27.0.
- v26 (all versions since 2026-10-27): `GET /?ids=` errors (use batch), `pretty` ignored, `date_format` errors, ETag/304 removed.
- v27: `total_video_consumption_rate` (video_insights) gone on all versions from Nov 2026.
- v25: `metadata=1` no longer returns field metadata (2026-05-19).

## Instagram (Facebook Login, graph.facebook.com)
Permissions: `instagram_basic`, `instagram_manage_insights`, `pages_read_engagement` (+ `pages_show_list` to list pages; `ads_read` if user has BM role on Page). `total_*` metrics, `caption`, `media_product_type` are Facebook Login only (fine for v4).

### IG User insights `GET /{ig-user-id}/insights`
| metric | period | metric_type | breakdowns | status |
|---|---|---|---|---|
| views | day | total_value | follower_type, media_product_type | current |
| reach | day | total_value, time_series | media_product_type, follow_type | current |
| accounts_engaged | day | total_value | - | current |
| total_interactions | day | total_value | media_product_type | current |
| likes | day | total_value | media_product_type | current |
| comments | day | total_value | media_product_type | current |
| saves | day | total_value | media_product_type | current |
| shares | day | total_value | media_product_type | current |
| replies | day | total_value | - | current |
| reposts | day | total_value | - | current (2025-12-03) |
| follows_and_unfollows | day | total_value | follow_type | current |
| profile_links_taps | day | total_value | contact_button_type | current |
| follower_demographics | lifetime | total_value | age, city, country, gender | current; timeframe required |
| engaged_audience_demographics | lifetime | total_value | age, city, country, gender | current; timeframe required |
| follower_count | day | time_series | - | UNVERIFIED; 100+ followers, last 30 days excl. today |
| online_followers | lifetime | - | - | UNVERIFIED; last 30 days |
| impressions | | | | removed 2025-04-21 -> views |
| email_contacts, get_direction_clicks, phone_call_clicks, text_message_clicks, website_clicks, profile_views | | | | removed 2025-01-08 -> profile_links_taps |
| reached_audience_demographics | | | | removed (date UNVERIFIED) -> engaged_audience_demographics |

Breakdown values: media_product_type AD, POST, CAROUSEL_CONTAINER, REEL, STORY · follow_type FOLLOWER, NON_FOLLOWER, UNKNOWN · contact_button_type BOOK_NOW, CALL, DIRECTION, EMAIL, INSTANT_EXPERIENCE, TEXT, UNDEFINED.
Rules: breakdowns only with total_value. Unsupported metric/breakdown pair -> generic "unknown error" failing the whole call (group by breakdown). Demographics: timeframe only `this_week|this_month` (last_14_days/last_30_days/last_90_days/prev_month removed 2024-08-19), overrides since/until, top 45, needs 100+ followers/engagements. since/until unix inclusive; default last 24h; no documented max (chunk 30 days, UNVERIFIED limit); user metrics retained ~90 days; lag up to 48h; missing data = empty set, not 0.

### IG Media insights `GET /{ig-media-id}/insights` (period forced to lifetime; retained 2 years)
| metric | FEED | REELS | STORY | notes |
|---|---|---|---|---|
| views | y | y | y | organic only |
| reach | y | y | y | |
| total_interactions | y | y | y | organic |
| likes | y | y | | organic |
| comments | y | y | | organic |
| saved | y | y | | NB `saved` (user level is `saves`) |
| shares | y | y | y | |
| reposts | y | y | y | 2025-12-03 |
| follows | y | | y | |
| profile_visits | y | | y | |
| profile_activity | y | | y | breakdown action_type: BIO_LINK_CLICKED, CALL, DIRECTION, EMAIL, OTHER, TEXT |
| navigation | | | y | breakdown story_navigation_action_type: SWIPE_FORWARD, TAP_BACK, TAP_EXIT, TAP_FORWARD |
| replies | | | y | 0 in EU/Japan |
| link_clicks | | | y | 2026-06-22 |
| ig_reels_avg_watch_time | | y | | |
| ig_reels_video_view_total_time | | y | | |
| reels_skip_rate | | y | | 2025-12-03 |
| crossposted_views | | y | | errors if not shared to FB (requires.sharedToFacebook) |
| facebook_views | y | y | y | errors if not shared to FB |
| total_views | y | y | y | organic + ads (paid-inclusive) |
| total_likes | y | y | | organic + ads |
| total_comments | y | y | | organic + ads |
| impressions, plays, clips_replays_count, ig_reels_aggregated_all_plays_count | | | | removed 2025-04-21 -> views |
| video_views | | | | removed 2025-01-08 -> views |
CAROUSEL_ALBUM: children have no insights; parent queried as FEED is UNVERIFIED. Stories: insights only 24h, <5 viewers -> error 10.

### Other IG reads
- IG User fields: id, username, name, biography, website, followers_count, follows_count, media_count, profile_picture_url, has_profile_pic. Edges: media, stories, tags, mentioned_media, live_media, content_publishing_limit, business_discovery, recently_searched_hashtags, insights.
- IG Media fields: id, media_type, media_product_type (AD/FEED/STORY/REELS), timestamp, permalink, shortcode, caption, like_count, comments_count, media_url, thumbnail_url, is_shared_to_feed; Facebook Login: total_like_count, total_comments_count, total_views_count, reposts_count, shares_count, saved_count. Edges: children, comments, insights, collaborators, boost_ads_list.
- Hashtags: `ig_hashtag_search?user_id=&q=` then `/{hashtag-id}/top_media|recent_media?user_id=`; 30 unique hashtags / account / rolling 7 days; top_media max 200 from 2027-02-16.
- Business discovery: `GET /{ig-user-id}?fields=business_discovery.username(x){username,name,followers_count,follows_count,media_count,biography,media.limit(n){id,caption,media_type,media_product_type,timestamp,permalink,like_count,comments_count,view_count}}`. Platform rate limits.
- content_publishing_limit fields config, quota_usage.

## Facebook Pages
Page access token required (user with ANALYZE task), `read_insights` + `pages_read_engagement`; `pages_show_list` for /me/accounts; `business_management` for BM-owned pages (UNVERIFIED). Max 90 days per request, 2 years retention, Page needs 100+ likes, demographics 100+ people, first end_time = since + 1 day, Reels interactions not in page insights.

### Page insights `GET /{page-id}/insights` (current)
| metric | periods | notes |
|---|---|---|
| page_media_view | day, week, days_28 | breakdowns is_from_ads, is_from_followers (paid/organic split) |
| page_total_media_view_unique | day, week, days_28 | |
| page_post_engagements | day, week, days_28 | |
| page_total_actions | day, week, days_28 | |
| page_follows | day | replaces page_fans |
| page_daily_follows | day | UNVERIFIED |
| page_daily_follows_unique, page_daily_unfollows_unique | day, week, days_28 | |
| page_lifetime_engaged_followers_unique | lifetime? | UNVERIFIED period |
| page_fan_adds_by_paid_non_paid_unique | day | UNVERIFIED |
| page_follows_city, page_follows_country | ? | UNVERIFIED |
| page_views_total | day, week, days_28 | |
| page_actions_post_reactions_{like,love,wow,haha,sorry,anger}_total | day, week, days_28 | |
| page_actions_post_reactions_total | day | |
| page_video_views, page_video_views_paid, page_video_views_organic, page_video_views_by_paid_non_paid, page_video_views_autoplayed, page_video_views_click_to_play, page_video_views_by_uploaded_hosted, page_video_repeat_views | day, week, days_28 | |
| page_video_complete_views_30s (+ _paid, _organic, _autoplayed, _click_to_play, _unique, _repeat_views) | day, week, days_28 | |
| page_video_view_time | day | |
| page_tab_views_login_top, page_tab_views_login_top_unique | day, week | |
| page_tab_views_logout_top | day | |
| content_monetization_earnings, monetization_approximate_earnings | | monetization only, UNVERIFIED periods |

### Post insights `GET /{post-id}/insights` (lifetime unless noted)
post_media_view (is_from_ads, is_from_followers) · post_total_media_view_unique · post_clicks, post_clicks_by_type · post_reactions_{like,love,wow,haha,sorry,anger}_total, post_reactions_by_type_total · post_video_views, post_video_views_organic, post_video_views_paid (lifetime, day) · post_video_views_autoplayed, post_video_views_clicked_to_play, post_video_views_sound_on, post_video_views_15s · post_video_views_60s_excludes_shorter · post_video_complete_views_organic, post_video_complete_views_paid (+ _unique) · post_video_complete_views_30s_autoplayed, _clicked_to_play, _organic, _paid, _unique · post_video_avg_time_watched, post_video_length · post_video_view_time, post_video_view_time_organic · post_video_view_time_by_age_bucket_and_gender, _by_region_id, _by_country_id, _by_distribution_type, post_video_views_by_distribution_type · post_video_retention_graph (+ _clicked_to_play, _autoplayed) · post_video_social_actions_count_unique · post_activity_by_action_type, post_activity_by_action_type_unique.

### Video / Reels `GET /{video-id}/video_insights` (lifetime)
Reels: blue_reels_play_count, fb_reels_total_plays, fb_reels_replay_count, post_video_avg_time_watched, post_video_followers, post_video_likes_by_reaction_type, post_video_retention_graph, post_video_social_actions, post_video_view_time.
Video: total_video_views, total_video_views_organic, total_video_views_paid, total_video_views_autoplayed, total_video_views_clicked_to_play, total_video_views_sound_on, total_video_complete_views (+ _organic, _paid, _auto_played, _clicked_to_play), total_video_10s_views, total_video_15s_views, total_video_30s_views, total_video_60s_excludes_shorter_views, total_video_avg_time_watched, total_video_view_total_time (+ _organic, _paid), total_video_retention_graph (+ variants), total_video_reactions_by_type_total, total_video_stories_by_action_type.
Removed: total_video_impressions*, total_video_views_unique (+ organic/paid unique), total_video_consumption_rate, post_impressions_unique (Reels, UNVERIFIED).

### Removal batches (all versions)
- 2024-03-14: ~90 metrics incl. page_engaged_users, page_consumptions*, page_positive_feedback*, page_negative_feedback*, page_views_logged_in_*, page_fans_gender_age, page_content_activity*, post_activity, post_activity_unique, post_engaged_users, post_impressions_fan_paid*, page_video_views_10s* (dropped after v18).
- 2025-11-15: page_fans, page_fans_locale, page_fans_city, page_fans_country, page_fan_adds, page_fan_adds_unique, page_fan_removes, page_fan_removes_unique, page_impressions, page_impressions_paid, page_impressions_viral, page_impressions_nonviral, post_impressions, post_impressions_paid, post_impressions_fan, post_impressions_organic, post_impressions_viral, post_impressions_nonviral. Replacements: page_follows, page_daily_follows_unique, page_daily_unfollows_unique, page_media_view (+ is_from_ads), post_media_view.
- v25.0 / all versions by 2026-06-15: page_impressions_unique (+ _paid_unique, _viral_unique, _nonviral_unique), page_posts_impressions* (all), page_posts_served_impressions_organic_unique, page_video_views_unique, post_impressions_unique, post_impressions_paid_unique, post_impressions_fan_unique, post_impressions_organic_unique, post_impressions_viral_unique, post_impressions_nonviral_unique, post_video_views_unique, post_video_views_organic_unique, post_video_views_paid_unique, total_video_impressions*, total_video_views_unique (+ organic/paid). Replacements: page_total_media_view_unique, post_total_media_view_unique.

## Rate limits (https://developers.facebook.com/docs/graph-api/overview/rate-limiting)
Headers: X-App-Usage {call_count,total_time,total_cputime} %; X-Business-Use-Case-Usage {"<id>":[{type,call_count,total_cputime,total_time,estimated_time_to_regain_access (MINUTES)}]}; X-Page-Usage UNVERIFIED. 100 = throttled. Codes: 4 app, 17 user, 32 pages-user-token, 613 custom (subcode 1996), 80001 pages BUC, 80002 instagram BUC. Retrying extends the block.

## Batch
`POST /` with `batch=[{method,relative_url}]`, max 50, each counts against limits, results in order, per-item errors, `include_headers=false`.
