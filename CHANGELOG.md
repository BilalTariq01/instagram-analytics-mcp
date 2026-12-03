# Changelog

All notable changes to the Social Analytics MCP Server will be documented in this file.

## [4.0.0] - 2026-12-01

Rewrite for Meta organic and paid analytics: 33 read-only tools, default Graph API `v27.0`, built on `McpServer` with zod schemas.

### Breaking Changes

- **Tools renamed** (see the table below). Arguments of renamed tools may also differ; check each tool's schema.
- **`facebook_validate_token` removed**: `meta_check_access` checks the configured tokens instead of a token passed as an argument.
- **Removed metrics are rejected** before any API call, with the replacement named (list below). Unknown organic metrics are rejected unless `allow_unknown_metrics: true`.
- **Default API version is `v27.0`** (was `v23.0` Instagram, `v22.0` Facebook).
- **Node.js 20 or newer** is required.
- **Library exports removed**: `src/index.ts` is only the stdio entry point.

### Tool renames

| v3 | v4 |
|---|---|
| `instagram_get_media_details` | `instagram_get_media` |
| `instagram_get_hashtag_search` | `instagram_search_hashtag` |
| `instagram_get_mentioned_media` | `instagram_get_tagged_media` |
| `facebook_get_page_details` | `facebook_get_page` |
| `facebook_list_posts_with_insights` | `facebook_list_posts` (`include_insights: true`) |
| `facebook_get_page_feed` | `facebook_list_posts` (`edge: "feed"`) |
| `facebook_list_known_metrics` | `meta_list_metrics` |
| `facebook_validate_token` | `meta_check_access` |

Unchanged names: `instagram_list_accounts`, `instagram_get_profile`, `instagram_get_account_insights`, `instagram_list_media`, `instagram_get_media_insights`, `instagram_get_stories`, `instagram_get_hashtag_media`, `instagram_get_content_publishing_limit`, `facebook_list_pages`, `facebook_get_page_insights`, `facebook_get_post_insights`.

### Added

- **Ads toolset** (Marketing API, `ads_read`): `ads_list_accounts`, `ads_list_campaigns`, `ads_list_adsets`, `ads_list_ads`, `ads_get_insights`, `ads_create_insights_report`, `ads_get_insights_report`
- **Shared tools**: `meta_list_assets`, `meta_get_performance_summary` (organic and paid side by side, never added)
- **Instagram**: `instagram_get_audience_demographics`, `instagram_get_comments`, `instagram_business_discovery`
- **Facebook**: `facebook_list_videos`, `facebook_get_video_insights`, `facebook_get_comments`
- **Toolsets**: `META_TOOLSETS` (`instagram`, `facebook`, `ads`, `organic`, `paid`, `all`); a toolset without a token is not registered
- **Organic vs paid**: `split_paid_organic` and `split_followers` on Page and post insights, `include_paid_totals` on media insights, `platform` filter on ads insights
- **Metric catalog** with status (current, unverified, deprecated), periods, breakdowns and replacements
- **Date handling**: `YYYY-MM-DD` or unix seconds, automatic chunking (Page 90 days, Instagram 30 days), cursors for paging, 45 s time budget and `META_MAX_ITEMS` cap with continuation
- **Page access tokens** resolved and cached automatically
- **Errors** carry a category (AUTH, PERMISSION, RATE_LIMIT, VALIDATION, NOT_FOUND, UNSUPPORTED, UPSTREAM) and a hint; throttling fails fast with `retry_after_minutes`; only 5xx and network errors are retried
- **Prompts** `analyze_ads_performance` and `compare_organic_vs_paid`
- `npm test`, `npm run typecheck`, `npm run mock` (local mock Graph API), `npm run smoke` (live read-only smoke test)

### Security

- The token is sent in the `Authorization: Bearer` header, never in a URL, and every error and log line is redacted.
- Optional `META_APP_SECRET` adds `appsecret_proof` to every request.

### Environment variables

Legacy variables keep working.

| v3 | v4 |
|---|---|
| `INSTAGRAM_ACCESS_TOKEN` | still honoured for Instagram; `META_ACCESS_TOKEN` is the preferred single token |
| `FACEBOOK_ACCESS_TOKEN` | still honoured for Facebook (and ads as a last fallback); or `META_ACCESS_TOKEN` |
| `INSTAGRAM_API_VERSION`, `FACEBOOK_API_VERSION` | still honoured per platform, with a startup warning when they differ from `META_API_VERSION` (default `v27.0`) |
| `INSTAGRAM_ACCOUNT_ID`, `FACEBOOK_PAGE_ID` | unchanged; ids are no longer auto-detected by most tools, use `meta_list_assets` |
| `DEBUG` | unchanged |
| new | `META_ADS_ACCESS_TOKEN` (falls back to `META_ACCESS_TOKEN`, then `FACEBOOK_ACCESS_TOKEN`), `META_AD_ACCOUNT_ID`, `META_TOOLSETS`, `META_GRAPH_BASE_URL`, `META_MAX_ITEMS`, `META_TIME_BUDGET_MS`, `META_APP_SECRET` |

Migration: Remove INSTAGRAM_API_VERSION / FACEBOOK_API_VERSION from a v3 .env (they pin old versions); v4 defaults to v27.0.

### Removed metrics

Rejected with the replacement named where Meta gave one.

- **Instagram user**: `impressions` (use `views`, 2025-04-21); `email_contacts`, `get_direction_clicks`, `phone_call_clicks`, `text_message_clicks`, `website_clicks`, `profile_views` (use `profile_links_taps`, 2025-01-08); `reached_audience_demographics` (use `engaged_audience_demographics`)
- **Instagram media**: `impressions`, `plays`, `clips_replays_count`, `ig_reels_aggregated_all_plays_count` (use `views`, 2025-04-21); `video_views` (use `views`, 2025-01-08)
- **Instagram demographics timeframes**: `last_14_days`, `last_30_days`, `last_90_days`, `prev_month` (use `this_week` or `this_month`)
- **Facebook Page, 2024-03-14 batch**: `page_engaged_users`, `page_consumptions*`, `page_positive_feedback*`, `page_negative_feedback*`, `page_views_logged_in_*`, `page_fans_gender_age`, `page_content_activity*`, `page_video_views_10s*`
- **Facebook Page, 2025-11-15**: `page_fans`, `page_fans_locale`, `page_fans_city`, `page_fans_country` (use `page_follows`); `page_fan_adds*` (use `page_daily_follows_unique`); `page_fan_removes*` (use `page_daily_unfollows_unique`); `page_impressions`, `page_impressions_paid`, `page_impressions_viral`, `page_impressions_nonviral` (use `page_media_view`)
- **Facebook Page, 2026-06-15**: `page_impressions_unique` and its `_paid`, `_viral`, `_nonviral` variants, `page_posts_impressions*`, `page_posts_served_impressions_organic_unique`, `page_video_views_unique`
- **Facebook posts**: `post_activity`, `post_activity_unique`, `post_engaged_users`, `post_impressions_fan_paid*` (2024-03-14); `post_impressions`, `post_impressions_paid`, `post_impressions_fan`, `post_impressions_organic`, `post_impressions_viral`, `post_impressions_nonviral` (2025-11-15, use `post_media_view`); `post_impressions_unique` and its variants, `post_video_views_unique` and its organic/paid variants (2026-06-15, use `post_total_media_view_unique`)
- **Facebook videos**: `total_video_impressions*`, `total_video_views_unique` (and organic/paid unique), `total_video_consumption_rate`
- **Ads**: `7d_view` and `28d_view` attribution windows (return nothing since 2026-01-12); breakdown `dma` (use `comscore_market`, 2026-06-22)

The authoritative list lives in `src/catalog/` and `docs/research/`.

## [3.0.0] - 2026-02-09

### Breaking Changes

- **Restructured project**: All source code now lives under `src/` (including platform clients)
- **Removed root `index.ts`**: The entry point is now `src/index.ts` → `dist/index.js`
- **Removed standalone servers**: `platforms/instagram/server.ts` and `platforms/facebook/server.ts` are deleted
- **Bumped to v3.0.0**: Package version, server version, and types are now in sync

### Added

- **New Instagram tools**:
  - `instagram_get_stories` — Retrieve recent Instagram Stories
  - `instagram_get_hashtag_search` — Search for hashtag IDs
  - `instagram_get_hashtag_media` — Get top/recent media for a hashtag
  - `instagram_get_content_publishing_limit` — Check publishing rate limits
  - `instagram_get_mentioned_media` — Get media where account is tagged

- **New Facebook tools**:
  - `facebook_get_page_details` — Get page profile info (name, category, followers, about)
  - `facebook_get_page_feed` — Get page feed with reactions/comments/shares
  - `facebook_list_known_metrics` — Expose supported metrics reference
  - `facebook_validate_token` — Validate access tokens

- **Shared retry utility** (`src/utils/retry.ts`): Exponential backoff with jitter, respects `Retry-After` header. Used by both Instagram and Facebook clients.

- **Unified error handling** (`src/utils/errors.ts`): `SocialAnalyticsError` base class, `InstagramApiError` (new), `FacebookApiError` (moved)

- **Structured logger** (`src/utils/logger.ts`): Writes to stderr (MCP-safe), debug mode via `DEBUG=social-analytics-mcp`

- **`createServer()` export**: For programmatic MCP server creation

- **`CONTRIBUTING.md`**: Development setup and contribution guidelines

### Fixed

- **API version mismatch**: Instagram client was hardcoded to `v20.0` but documented as `v23.0`. Now defaults to `v23.0` and is configurable via `INSTAGRAM_API_VERSION` env var.
- **Server version mismatch**: Server reported `1.0.0` but `package.json` said `2.0.0`. Now kept in sync at `3.0.0`.
- **`account_id` required vs optional**: Tool schemas marked `account_id` as required despite descriptions saying "optional if set in environment". Removed from `required` arrays — the client handles auto-detection.
- **`page_id` required vs optional**: Same fix for Facebook `page_id`.
- **Instagram client missing retry logic**: Now uses shared retry utility matching Facebook client behavior.
- **Media insights documentation**: Tool description now explains which metrics work for which media types (images vs videos vs reels vs stories).

### Changed

- **File structure**: Platform clients moved from `platforms/` to `src/platforms/`
- **`tsconfig.json`**: `rootDir` changed to `./src`, removed old `platforms/**/*` include
- **`.gitignore`**: Added patterns for compiled JS in source directories
- **`package.json`**: Added `files`, `types`, `exports`, `engines`, `clean`, and `prepublishOnly` fields for npm publishing readiness

### Removed

- `src/instagram-client.ts` (duplicate of platform client)
- `src/types.ts` (duplicate of platform types)
- `platforms/instagram/server.ts` (deprecated standalone server)
- `platforms/facebook/server.ts` (deprecated standalone server)
- All compiled `.js`/`.d.ts`/`.map` files from `platforms/`
- `PROJECT_STRUCTURE.md`, `INDEX.md`, `QUICKSTART.md` (consolidated into README)
- `docs/` directory (consolidated into README and CONTRIBUTING)
- `examples/` directory (examples in README)

### Migration from v2.x

Update your MCP client configuration to point to the new output path:

```json
{
  "mcpServers": {
    "social-analytics": {
      "command": "node",
      "args": ["/path/to/social-analytics-mcp/dist/index.js"],
      "env": {
        "INSTAGRAM_ACCESS_TOKEN": "...",
        "FACEBOOK_ACCESS_TOKEN": "..."
      }
    }
  }
}
```

Tool names are unchanged. New tools are additions only — no existing tools were renamed or removed.

---

## [2.0.0] - 2025-01-11

### Major Refactor: Unified Server Architecture

#### Breaking Changes

- **Unified Server**: Merged Instagram and Facebook into single MCP server
- **Configuration Changes**: `FACEBOOK_PAGE_ACCESS_TOKEN` → `FACEBOOK_ACCESS_TOKEN`; Account/Page IDs now optional

#### Added

- Unified MCP server, rich prompts system, modular tool definitions, centralized handlers, discovery tools

#### Changed

- Tool naming convention: all tools prefixed with `instagram_` or `facebook_`
- Package name: `mcp-instagram-analytics` → `social-analytics-mcp`

---

## [1.0.0] - 2024-12-XX

### Initial Release

- Instagram Business Account analytics
- Facebook Page analytics
- Separate servers per platform
- Basic MCP protocol implementation
