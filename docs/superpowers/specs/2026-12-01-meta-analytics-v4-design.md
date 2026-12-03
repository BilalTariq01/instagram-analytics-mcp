# Social Analytics MCP v4: full Meta organic + paid analytics

Status: draft for review, 2026-12-01
Approach chosen by owner: **C (named tools on a shared metric catalog)**

## 1. Intent

Turn `social-analytics-mcp` into a read-only MCP server that covers all Facebook and Instagram analytics Meta exposes: organic (Pages, posts, videos/reels, IG account, media, stories, audience, comments, competitors) **and** paid (Marketing API ads insights), with the ability to use organic and paid separately or together.

Why: v3 is already partly broken. It suggests metrics Meta removed on all API versions (`impressions`, `plays`, `page_impressions*`, `post_impressions*`, `page_engaged_users`, `page_fans`), calls Page insights with a user token instead of a Page token, never paginates, and has no ads support. The root cause is metric lists hardcoded in several places. v4 fixes the current breakage and makes the next Meta deprecation a one-file change.

Primary user: the owner, using Claude (or another MCP client) to analyse their own / their clients' Meta accounts. Real token testing comes later; for now everything must be testable against a local fake Graph API.

## 2. Goals

1. Every documented, currently-live organic insights metric for IG User, IG Media (feed/reels/story), FB Page, FB Post and FB Video/Reel is reachable.
2. Read-only Ads Insights at account / campaign / ad set / ad level with date presets, ranges, time increments, breakdowns, action breakdowns, attribution windows, filtering, sorting, and async reports.
3. Organic and paid can be used separately:
   - **Tool level:** `META_TOOLSETS` env picks which tool groups are exposed (`instagram`, `facebook`, `ads`; aliases `organic` = instagram+facebook, `paid` = ads; default all).
   - **Data level:** a `source` / `split` option where Meta provides the split (FB `is_from_ads` breakdown, IG `media_product_type=AD` breakdown, IG `total_*` vs organic media metrics, ads `publisher_platform` facebook vs instagram).
   - **Summary level:** one cross-platform summary tool with `source: organic | paid | all`.
4. One metric catalog drives tool descriptions, input validation, defaults, and a `meta_list_metrics` tool. Removed metrics fail fast **before** calling Meta with the replacement named.
5. Correct tokens: Page insights use a Page token derived automatically from the user/system-user token.
6. Pagination, date-range chunking (FB Page 90 days, IG user 30 days), and rate-limit awareness on every call.
7. Tested: unit tests plus end-to-end tests of the real MCP server talking to a local mock Graph API. A read-only live smoke script for later use with the owner's real token.

## 3. Non-goals (v4)

- Any writes: publishing, replying to comments, editing ads/budgets, `ads_management` actions.
- Instagram API with Instagram Login (`graph.instagram.com`). v4 targets Facebook Login / system-user tokens on `graph.facebook.com`. The HTTP layer takes a base URL so this can be added later.
- Webhooks (`story_insights` capture), OAuth flows / token minting, token storage. The user supplies a token.
- Threads, WhatsApp, Messenger inbox analytics, Commerce/catalog, Audience Network publisher reporting.
- Remote (HTTP/SSE) transport. Stays stdio.
- Post-level join of an organic post to the ads that promoted it (ad `creative.effective_object_story_id` / IG `boost_ads_list`). Listed as phase 2; v4 exposes the IDs so a client can join manually.

## 4. Anti-goals (would be a failure even if it "works")

- Returning empty or zero data silently when the request used a removed metric, removed attribution window (`7d_view`, `28d_view`) or removed breakdown (`dma`). Must warn or reject.
- Leaking the access token in errors, logs, or tool output.
- Unbounded responses that blow the MCP client's context (must cap and paginate).
- Hammering Meta into a longer rate-limit block by retrying on throttle errors.
- Breaking existing users silently: old env vars keep working.

## 5. Constraints and Meta facts the design depends on

(Research done 2026-12-01 against developers.facebook.com; items marked UNVERIFIED must be confirmed in live testing.)

- **API version:** latest Graph/Marketing v27.0 (2026-11-04). Ads supports v25-v27 only. Default `v27.0`, configurable. Metric removals apply to all versions on fixed dates, so version pinning never revives a metric.
- **v26 platform changes (all versions since 2026-10-27):** `GET /?ids=` errors; use `POST /?batch=` (max 50, each still counts against limits). ETag/304 removed.
- **IG User insights:** metrics `views, reach, accounts_engaged, total_interactions, likes, comments, saves, shares, replies, reposts, follows_and_unfollows, profile_links_taps`, `period=day`, mostly `metric_type=total_value`; breakdowns only with total_value; an unsupported metric/breakdown pair fails the whole call with "unknown error". Demographics (`follower_demographics`, `engaged_audience_demographics`) need `period=lifetime`, `timeframe` in `this_week|this_month` only, breakdown `age|city|country|gender`, top 45, 100+ followers. `follower_count`, `online_followers` UNVERIFIED. Retention ~90 days; chunk at 30 days.
- **IG Media insights:** per type FEED / REELS / STORY / (CAROUSEL parent UNVERIFIED; children have none). Name differences (`saved` on media vs `saves` on user). `total_views/total_likes/total_comments` = organic+ads (Facebook Login only). `crossposted_views`, `facebook_views` error if not shared to FB. Stories: 24h only, <5 viewers -> error 10. Removed: `impressions, plays, clips_replays_count, ig_reels_aggregated_all_plays_count, video_views`, old profile click metrics.
- **FB Page insights:** Page token required (ANALYZE task), `read_insights` + `pages_read_engagement`. Max 90 days per request, 2 years retention, Page needs 100+ likes. Current core: `page_media_view` (breakdowns `is_from_ads`, `is_from_followers`), `page_total_media_view_unique`, `page_post_engagements`, `page_total_actions`, `page_follows`, `page_daily_follows_unique`, `page_daily_unfollows_unique`, `page_views_total`, reactions totals, `page_video_*` family (with `_paid`/`_organic`). Removed 2024-03-14, 2025-11-15 and v25/2026-06-15 batches (see catalog).
- **FB Post insights:** `post_media_view` (`is_from_ads`, `is_from_followers`), `post_total_media_view_unique`, `post_clicks*`, reactions, `post_video_*` incl. paid/organic. **Video/Reels** via `/{video-id}/video_insights` (`blue_reels_play_count`, `fb_reels_total_plays`, `total_video_*`); reference page is stale.
- **Ads:** `ads_read` is enough. Insights fields/params as researched; `7d_view`/`28d_view` return nothing since 2026-01-12; `dma` removed 2026-06-22 (use `comscore_market`); `impression_device` only with `publisher_platform`/`action_device`; hourly breakdowns zero reach; 37-month max history (error 3018), unique/hourly 13 months, `frequency_value` 6 months; data-too-large error 100/1487534 -> async. All numbers come back as strings; actions as `[{action_type, value}]`. Budgets probably in minor units (doc conflict). `quality_ranking` family and `unique_clicks` UNVERIFIED on v27.
- **Rate limits:** headers `X-App-Usage`, `X-Business-Use-Case-Usage` (with `estimated_time_to_regain_access` minutes), `X-Ad-Account-Usage`, `X-FB-Ads-Insights-Throttle`. Throttle codes 4, 17, 32, 613, 80000-80004 (incl. 80001 pages, 80002 instagram). Retrying a throttled call extends the block.

## 6. Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | Patch v3 in place, add `ads_*` tools | Smallest change; metric lists stay scattered so the next Meta deprecation breaks it again | Rejected |
| B | Metric catalog + a few generic tools (`get_insights(object, ...)`) | Easiest to maintain; harder for the model to discover what to call, weaker per-tool guidance | Rejected |
| **C** | **Named tools per platform/area, all backed by one catalog, one HTTP layer, one pagination/token/rate-limit core** | More work than A; best discoverability and maintainability | **Chosen by owner** |

## 7. Design

### 7.1 Layout

```
src/
  index.ts               # entry: load config, build server, stdio transport
  server.ts              # createServer(config, deps): registers enabled toolsets + prompts
  config.ts              # env parsing (new + legacy vars), toolset selection
  core/
    graph-client.ts      # single HTTP client: GET/POST, batch, base URL, auth header, retry, usage headers
    tokens.ts            # user/system token + Page token resolver with cache
    paginate.ts          # cursor pagination with max_items / max_pages
    chunk.ts             # date-range chunking + merging of insights series
    errors.ts            # MetaApiError + classification + hints, token redaction
    rate-limit.ts        # parse usage headers, decide wait / fail-fast
    normalize.ts         # insights -> compact shape; ads strings->numbers, actions->maps
  catalog/
    types.ts             # MetricDef, BreakdownRule
    instagram.ts         # IG user + media metrics
    facebook.ts          # page, post, video metrics
    ads.ts               # ads fields, breakdowns, combination rules, attribution windows, date presets
    validate.ts          # validateMetrics(), validateBreakdowns(), defaultsFor()
  tools/
    meta.ts              # shared tools
    instagram.ts
    facebook.ts
    ads.ts
    summary.ts
  prompts.ts
test/
  unit/...
  e2e/...                # MCP client <-> server <-> mock Graph API
  mock-graph/            # tiny node:http server + JSON fixtures
scripts/
  smoke-live.ts          # read-only checks with a real token (run by owner)
```

The old `src/platforms/*` clients and `handlers.ts` are replaced.

### 7.2 MCP SDK

Move from the low-level `Server` + hand-written JSON schemas to `McpServer.registerTool` with zod input schemas (SDK already a dependency; upgrade to latest 1.x). Gives typed, validated args and lets each toolset register itself. Tools carry `annotations: { readOnlyHint: true, openWorldHint: true }`.

### 7.3 Configuration

| Var | Meaning |
|---|---|
| `META_ACCESS_TOKEN` | Preferred single token (user long-lived or system user) |
| `INSTAGRAM_ACCESS_TOKEN`, `FACEBOOK_ACCESS_TOKEN` | Legacy, still honoured (per-platform override) |
| `META_ADS_ACCESS_TOKEN` | Optional separate token for ads; falls back to `META_ACCESS_TOKEN` |
| `META_API_VERSION` | Default `v27.0`; legacy `INSTAGRAM_API_VERSION` / `FACEBOOK_API_VERSION` override per platform |
| `INSTAGRAM_ACCOUNT_ID`, `FACEBOOK_PAGE_ID`, `META_AD_ACCOUNT_ID` | Optional defaults |
| `META_TOOLSETS` | `instagram,facebook,ads` / `organic` / `paid` / `all` (default `all`) |
| `META_GRAPH_BASE_URL` | Default `https://graph.facebook.com`; tests point it at the mock |
| `META_MAX_ITEMS` | Hard cap on items returned per tool call (default 500) |
| `DEBUG` | unchanged |

A toolset is registered only if selected **and** a token exists for it; otherwise its tools are absent (not present-but-erroring). `meta_*` shared tools are always on when any token exists.

### 7.4 Core behaviour

- **Auth:** token sent as `Authorization: Bearer` header, never in the URL, so it cannot appear in axios error URLs. Errors and logs pass through a redactor that strips anything token-shaped.
- **Page tokens:** `tokens.getPageToken(pageId)` uses `/me/accounts?fields=id,name,access_token,tasks` (paginated), caches per page for the process lifetime, falls back to `/{page-id}?fields=access_token`. If the supplied token already is a Page token, `/me` returns the page and it is used directly.
- **IG account discovery:** `/me/accounts?fields=instagram_business_account{id,username,name}` in one call (field expansion, no N+1).
- **Pagination:** `paginate(request, { maxItems, maxPages })` follows `paging.next`; tools expose `limit` (items) and return `next_cursor` when truncated so the model can continue.
- **Chunking:** for ranges longer than the object's max (FB page 90d, IG user 30d), split, fetch sequentially, merge series by `end_time`, de-duplicate.
- **Batching:** `graph.batch([...])` for fan-out such as "insights for the last N media" (50 per batch). Per-item errors are returned per item, not thrown.
- **Retry / rate limit:** retry 5xx and network errors (2 retries, jittered backoff). On throttle codes do **not** retry or wait: fail fast with a `RATE_LIMIT` error carrying `retry_after_minutes` from `estimated_time_to_regain_access` (see 7.11 #5). Every tool result includes a small `_meta.usage` block (max pct of the parsed usage headers) when headers are present.
- **Errors:** one `MetaApiError { category: AUTH | PERMISSION | RATE_LIMIT | VALIDATION | NOT_FOUND | UNSUPPORTED | UPSTREAM, code, subcode, message, fbtrace_id, hint }`. Hints map common codes to actions (190 -> token expired, 10/200 -> missing permission named, 100 on insights -> check metric/breakdown with `meta_list_metrics`, IG story error 10 -> under 5 viewers, ads 3018 -> > 37 months).

### 7.5 Metric catalog

```ts
interface MetricDef {
  name: string;
  object: 'ig_user' | 'ig_media' | 'page' | 'post' | 'video' | 'ads';
  mediaTypes?: ('FEED'|'REELS'|'STORY'|'CAROUSEL_ALBUM')[];   // ig_media only
  periods?: string[];             // e.g. ['day','week','days_28'] / ['lifetime']
  metricTypes?: ('time_series'|'total_value')[];
  breakdowns?: string[];          // allowed with this metric
  requires?: { timeframe?: boolean; facebookLogin?: boolean; sharedToFacebook?: boolean };
  status: 'current' | 'unverified' | 'deprecated';
  removedOn?: string; replacement?: string;
  paidOrganic?: 'organic' | 'paid' | 'total' | 'split';   // drives source filtering
  description: string;
}
```

Validation rules:
- `deprecated` -> reject before the API call: `"page_impressions was removed by Meta on 2025-11-15; use page_media_view"`.
- `unverified` -> allowed, result carries a warning.
- Unknown name -> rejected by default; `allow_unknown_metrics: true` passes it through with a warning (so new Meta metrics work without a release).
- IG user: metrics grouped by compatible breakdown and requested in separate calls automatically, so one bad pair cannot sink the whole request.
- IG media: if `metrics` omitted, defaults chosen from the media's `media_product_type` (looked up first).
- Ads breakdowns: combination rules enforced (`impression_device` needs `publisher_platform`/`action_device`; `country`, `region`, hourly, `product_id` single; `age`+`gender` ok; `dma` rejected -> `comscore_market`); attribution windows restricted to `1d_click, 7d_click, 28d_click, 1d_view, 1d_ev, default` (and `dda`); hourly + reach warns.

### 7.6 Tools

Organic and paid separation: tool groups are toggled by `META_TOOLSETS`; within tools a `source` / `split_paid_organic` arg applies where Meta supports it.

**Shared (`meta_*`)**
| Tool | Does |
|---|---|
| `meta_check_access` | `/me`, `/me/permissions`; lists granted vs missing permissions per toolset; token type (user/page/system). Replaces `facebook_validate_token`. |
| `meta_list_assets` | Pages, linked IG accounts, ad accounts in one view (each part only if its toolset is on). |
| `meta_list_metrics` | Catalog lookup by `object`, `media_type`, `include_deprecated`; returns periods, breakdowns, status, replacement, paid/organic class. |
| `meta_get_performance_summary` | Date range + `source: organic|paid|all`; returns per-platform headline numbers (FB page views/engagement/follows, IG views/reach/interactions/follows, ads spend/impressions/reach/clicks/results split facebook vs instagram). Only queries enabled toolsets. |

**Instagram (`instagram_*`)**
| Tool | Notes |
|---|---|
| `instagram_list_accounts` | single call field expansion |
| `instagram_get_profile` | fields incl. `has_profile_pic` |
| `instagram_get_account_insights` | catalog-validated, auto grouping, 30-day chunking, `breakdown` incl. `media_product_type` (gives AD vs organic split), `follow_type`, `contact_button_type` |
| `instagram_get_audience_demographics` | follower / engaged; `breakdown` age, gender, city, country; `timeframe` this_week/this_month |
| `instagram_list_media` | paginated, `since/until`, `media_product_type` filter, optional `include_insights` (batched, default metrics per type) |
| `instagram_get_media` | details + children for carousels |
| `instagram_get_media_insights` | per-type defaults, `profile_activity`/`navigation` breakdowns, `include_paid_totals` adds `total_*` metrics |
| `instagram_get_stories` | live stories with insights inline |
| `instagram_get_comments` | comments + replies for a media, paginated |
| `instagram_get_tagged_media` | `/tags` (renamed from mentioned_media) |
| `instagram_search_hashtag`, `instagram_get_hashtag_media` | warns about 30 hashtags / 7 days |
| `instagram_business_discovery` | competitor public profile + recent media stats by username |
| `instagram_get_content_publishing_limit` | unchanged |

**Facebook (`facebook_*`)**
| Tool | Notes |
|---|---|
| `facebook_list_pages` | paginated; does not return page tokens to the model |
| `facebook_get_page` | details |
| `facebook_get_page_insights` | catalog-validated, Page token, 90-day chunking, `split_paid_organic` -> `breakdown=is_from_ads`, `split_followers` -> `is_from_followers` |
| `facebook_list_posts` | `edge: posts|feed|published_posts`, since/until, pagination, reactions/comments/shares summaries, optional inline insights |
| `facebook_get_post_insights` | same split options |
| `facebook_get_video_insights` | `/{video-id}/video_insights` for videos and Reels; lists page videos/reels via `facebook_list_videos` |
| `facebook_list_videos` | `/{page}/videos` and `/{page}/video_reels` |
| `facebook_get_comments` | post comments, paginated |

**Ads (`ads_*`)**
| Tool | Notes |
|---|---|
| `ads_list_accounts` | `/me/adaccounts` (+ business owned/client if `business_id` given); status decoded, currency, timezone |
| `ads_list_campaigns`, `ads_list_adsets`, `ads_list_ads` | `effective_status` filter (default excludes archived/deleted, as Meta does, stated in description), budgets returned with currency and a unit note; ads include creative ids incl. `effective_object_story_id`, `effective_instagram_media_id` |
| `ads_get_insights` | object id (act_/campaign/adset/ad), `level`, `date_preset` or `time_range`, `time_increment`, `fields` (catalog-validated, sensible default set), `breakdowns` (rule-checked), `action_breakdowns`, `action_attribution_windows`, `filtering`, `sort`, `platform: all|facebook|instagram` shortcut (adds `publisher_platform` filter), `normalize` (default true: numbers parsed, `actions` -> `{type: value}`, ROAS flattened). On error 100/1487534 suggests async. |
| `ads_create_insights_report` | async POST, returns `report_run_id` |
| `ads_get_insights_report` | status, and results when complete (paginated) |

Total ~33 tools. With `META_TOOLSETS=organic` the model sees ~24, with `paid` ~9.

### 7.7 Output shape

Default compact/normalized:
```json
{ "data": ..., "paging": { "next_cursor": "..." }, "warnings": [...], "_meta": { "api_version": "v27.0", "usage_pct": 12 } }
```
Insights normalized to `{ metric: { total?: n, series?: [{date, value}], breakdown?: {...} } }`. Every tool also accepts `raw: true` to return Meta's response untouched.

### 7.8 Prompts

Keep and update the 5 prompts to the new tool names; add `analyze_ads_performance` and `compare_organic_vs_paid`.

### 7.9 Testing

- **Unit (vitest):** catalog validation (deprecated/unknown/unverified/combos), ads breakdown rules, date chunking/merge, pagination caps, error classification + redaction, usage-header parsing and wait/fail decision, normalizers, config parsing incl. legacy env and toolset selection.
- **E2E:** start `test/mock-graph` (node:http) on a random port serving fixtures for every endpoint used, including error fixtures (190, 10, 100 unknown-error, 80002 with usage header, 1487534, paging with `next`). Start the real MCP server in-process with `META_GRAPH_BASE_URL` pointing at it and a dummy token, connect an SDK `Client` over in-memory transport, call every tool. Assert: correct URL/params/headers reached the mock (incl. Page token used for page insights, Bearer header not query), output shape, toolset filtering.
- **Manual dummy run:** `npm run mock` + MCP Inspector / Claude config pointing at the mock so the owner can click around.
- **Live smoke (later, owner's token):** `npm run smoke` - read-only, calls `meta_check_access`, then one representative call per enabled tool with tiny limits; prints pass/fail, never the token. Also confirms every `unverified` catalog entry and flips its status.
- `npm run build` (tsc strict) must pass with zero errors.

### 7.10 Versioning and migration

Bump to 4.0.0. CHANGELOG gets a rename table (old tool -> new tool) and the env var mapping. Legacy env vars keep working. README rewritten: setup per toolset, permission table, organic vs paid usage examples.

### 7.11 Resolutions from the builder review

1. **Metric lists:** the exact lists live in `docs/research/2026-12-01-meta-organic-apis.md` and `docs/research/2026-12-01-meta-ads-apis.md`. The catalog is built from those. Organic catalog: every metric listed there (current, unverified, and removed with replacement). Ads catalog: the curated field list in the ads research file. Because Meta adds ads fields often, **unknown ads fields pass through with a warning**. Unknown organic metrics are rejected unless `allow_unknown_metrics: true` is set. Removed ones are always rejected.
2. **Unique / reach numbers are never summed.** Chunked `time_series` daily values are concatenated. For `total_value` or unique metrics (catalog flag `aggregation: 'sum' | 'unique'`), a range longer than one chunk returns per-chunk totals, labelled with their dates, plus a warning. They are not added together. The summary tool shows organic and paid **side by side** and never adds them together. It notes that FB `page_media_view` and IG `views` already include ad-driven views. The `is_from_ads` / `AD` breakdowns are the paid share of organic surfaces.
3. **Summary scope:** it takes explicit `page_id`, `ig_account_id` and `ad_account_id`, falling back to the env defaults. It **never fans out** to every asset the token can see. If an ID is missing, that section says "not configured". Ads come back per ad account, in that account's currency, split by `publisher_platform` (facebook vs instagram). There's no attempt to pair ad accounts with Pages.
4. **appsecret_proof:** add an optional `META_APP_SECRET`. When set, every request (including Page-token and batch calls) carries `appsecret_proof` = HMAC-SHA256(token, secret). The secret is redacted like tokens.
5. **Time budget per tool call:** at most 45 s of work. Chunked and paginated fetches stop when the budget or `META_MAX_ITEMS` is reached, and return partial data plus a `continuation` (next cursor or the next `since`). **Throttling fails fast:** on a throttle code or usage at 100%, no in-process waiting; return `RATE_LIMIT` with `retry_after_minutes` taken from `estimated_time_to_regain_access` (minutes). Only 5xx and network errors are retried (2 retries, under 2 s each). Above 80% usage the result carries a warning.
6. **Token precedence per toolset:**
   - instagram: `INSTAGRAM_ACCESS_TOKEN` > `META_ACCESS_TOKEN`
   - facebook: `FACEBOOK_ACCESS_TOKEN` > `META_ACCESS_TOKEN`
   - ads: `META_ADS_ACCESS_TOKEN` > `META_ACCESS_TOKEN` > `FACEBOOK_ACCESS_TOKEN`

   Each shared tool reports each toolset using that toolset's own token. `meta_check_access` checks each distinct token once and labels which toolsets use it.
7. **Smoke script** is read-only and only prints a report, including a list of unverified catalog entries that came back fine. A person updates the catalog by hand.
8. **Tool renames:** the package is not on npm and the repo belongs to the owner. So this is a clean rename with no aliases, plus a mapping table in CHANGELOG and README.
9. **Build layout:** `tsconfig.json` builds `src/` only. Tests run through vitest (TypeScript handled by vitest itself), and `scripts/smoke-live.ts` runs through `tsx`. Upgrade `@modelcontextprotocol/sdk` to 1.32.x and add `zod` ^3.25 (supported by that SDK). The e2e tests set the SDK client `timeout` explicitly.
10. **v26/v27 claims** (`/?ids=` removal, ETag) don't affect the design: v4 never uses `?ids=` or ETags.

## 8. Decided vs left to the builder

**Decided by owner:** approach C; organic + paid; ability to filter organic and paid separately.

**My calls (owner may override):** read-only only; Facebook Login host only; stdio only; default API v27.0; single `META_ACCESS_TOKEN` with legacy fallbacks; toolset env var names; tool names above; Bearer header; normalized output by default with `raw` escape hatch; reject-deprecated / warn-unverified / opt-in unknown metrics; vitest + node:http mock; post-to-ad join deferred to phase 2; work happens on branch `feat/v4-meta-analytics`, not committed or pushed unless the owner asks.

**Left to the builder:** exact zod schemas and descriptions, fixture content, file split inside `tools/`, default field sets per tool, wording of hints, axios vs native fetch (prefer keeping axios to limit churn).
