# Social Analytics MCP v4 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild `social-analytics-mcp` as a read-only MCP server covering all current Meta organic (Instagram + Facebook Pages) and paid (Marketing API ads insights) analytics, with organic and paid usable separately.

**Architecture:** Named tools per area (`meta_*`, `instagram_*`, `facebook_*`, `ads_*`) registered on `McpServer` with zod schemas. All tools sit on one core: a single `GraphClient` (auth header, appsecret_proof, retry, usage headers, batch), a Page-token resolver, pagination/chunking with a time budget, and one metric catalog that validates every metric/field/breakdown before calling Meta.

**Tech Stack:** Node >= 18 (dev on 22), TypeScript 5 strict, ESM (Node16 modules), `@modelcontextprotocol/sdk` ^1.32, `zod` ^3.25, `axios` (kept), `vitest`, `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-01-meta-analytics-v4-design.md`. Metric/field data: `docs/research/2026-12-01-meta-organic-apis.md`, `docs/research/2026-12-01-meta-ads-apis.md`. Executors read all three.

## Global Constraints

- Repo: `/home/ubuntu/instagram-analytics-mcp`, branch `feat/v4-meta-analytics` (create from `main`). **Do not commit or push**: the owner commits. "Checkpoint" steps mean: run `git status --short` and confirm only the task's files changed. Never `git add -A`. No AI co-author trailers if the owner later asks for a commit.
- Read-only: no tool may issue a write to Meta (only `GET`, plus `POST` for `?batch=` of GETs and async insights report creation `POST /{object}/insights`).
- Default API version `v27.0`; default base URL `https://graph.facebook.com`.
- Token always sent as `Authorization: Bearer <token>` header, never in query string. Batch items carry no token in `relative_url`.
- Never output, log, or put in error text any token or `META_APP_SECRET` value. All errors pass through `redact()`.
- Tool time budget 45 000 ms; `META_MAX_ITEMS` default 500.
- Throttle codes (4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004) fail fast; only HTTP 5xx / network errors are retried (max 2 retries, each delay < 2 s).
- Removed metrics/fields/breakdowns/windows are rejected before any API call, with the replacement named.
- Never sum unique/`total_value` metrics across chunks, and never add organic and paid numbers together.
- `tsconfig.json` compiles `src/` only; tests via vitest, scripts via tsx. `npm run build` must finish with 0 errors.
- Every tool is registered with `annotations: { readOnlyHint: true, openWorldHint: true }`.
- Package version `4.0.0`; server reports the same.

## Review Focus

1. **Token with no Pages / no linked IG / no ad accounts:** discovery tools return an empty list plus a clear warning, not a crash or a misleading permission error. Tested in Tasks 4, 9, 12.
2. **Metric names with different case or whitespace (`" Views"`, `"PAGE_MEDIA_VIEW"`):** trimmed and lower-cased before catalog lookup. Tested in Task 5.
3. **Dates as `YYYY-MM-DD` strings or unix seconds, or `since > until`:** both formats accepted; `since > until` -> VALIDATION error naming both values. Tested in Task 3.
4. **Meta returns an empty `data: []` for insights (lag, <100 followers):** tool returns empty result plus warning "no data returned (Meta can lag up to 48h; insights need 100+ followers/likes)", not an error. Tested in Task 9.
5. **Upstream returns non-JSON (HTML 502) or times out:** `UPSTREAM` error, retried twice, message contains no token. Tested in Task 2.

---

## File structure

```
src/
  index.ts                 # entry (bin): loadConfig(process.env) -> createServer -> stdio
  server.ts                # createServer(config, deps?) : McpServer
  config.ts                # AppConfig, loadConfig
  core/errors.ts           # MetaApiError, classifyGraphError, redact, toToolError
  core/rate-limit.ts       # UsageInfo, parseUsageHeaders
  core/graph-client.ts     # GraphClient
  core/budget.ts           # Budget, createBudget
  core/paginate.ts         # paginate
  core/dates.ts            # toUnix, splitRange
  core/tokens.ts           # PageTokenResolver
  core/normalize.ts        # normalizeInsights, normalizeAdsRow
  catalog/types.ts
  catalog/instagram.ts
  catalog/facebook.ts
  catalog/ads.ts
  catalog/validate.ts
  tools/context.ts         # ToolContext, ok(), fail()
  tools/meta.ts
  tools/instagram.ts
  tools/facebook.ts
  tools/ads.ts
  tools/summary.ts
  prompts.ts
test/
  mock-graph/server.ts     # startMockGraph
  mock-graph/fixtures.ts   # defaultRoutes()
  helpers/harness.ts       # startHarness (MCP client <-> server <-> mock)
  unit/*.test.ts
  e2e/*.test.ts
scripts/
  mock.ts                  # npm run mock: start mock-graph on :8787 with default fixtures
  smoke-live.ts            # npm run smoke
vitest.config.ts
```

Deleted at Task 8: `src/handlers.ts`, `src/tools.ts`, `src/platforms/**`, `src/utils/**` (logger moves to `src/core/logger.ts` unchanged).

---

### Task 1: Tooling, config, errors

**Files:**
- Modify: `package.json`, `tsconfig.json` (no change expected; verify `include: ["src/**/*"]`), `.gitignore` (add `coverage/`)
- Create: `vitest.config.ts`, `src/config.ts`, `src/core/errors.ts`, `src/core/logger.ts` (moved from `src/utils/logger.ts`, same content)
- Test: `test/unit/config.test.ts`, `test/unit/errors.test.ts`

**Interfaces — Produces:**
```ts
// config.ts
export type Toolset = 'instagram' | 'facebook' | 'ads';
export interface AppConfig {
  apiVersion: string;                                   // META_API_VERSION ?? 'v27.0'
  apiVersionFor: Record<Toolset, string>;               // INSTAGRAM_API_VERSION / FACEBOOK_API_VERSION override per toolset
  baseUrl: string;                                      // META_GRAPH_BASE_URL ?? 'https://graph.facebook.com'
  appSecret?: string;                                   // META_APP_SECRET
  maxItems: number;                                     // META_MAX_ITEMS ?? 500
  timeBudgetMs: number;                                 // 45000
  tokens: Partial<Record<Toolset, string>>;             // precedence per spec 7.11 #6
  toolsets: Toolset[];                                  // selected ∩ has token
  defaults: { igAccountId?: string; pageId?: string; adAccountId?: string };
}
export function loadConfig(env: Record<string, string | undefined>): AppConfig;
export function secretsOf(config: AppConfig): string[];  // all token values + appSecret

// core/errors.ts
export type ErrorCategory = 'AUTH'|'PERMISSION'|'RATE_LIMIT'|'VALIDATION'|'NOT_FOUND'|'UNSUPPORTED'|'UPSTREAM';
export class MetaApiError extends Error {
  constructor(init: { category: ErrorCategory; message: string; code?: number; subcode?: number;
    fbtraceId?: string; hint?: string; retryAfterMinutes?: number });
  readonly category; readonly code?; readonly subcode?; readonly fbtraceId?; readonly hint?; readonly retryAfterMinutes?;
}
export function classifyGraphError(status: number | undefined, body: unknown, regainMinutes?: number): MetaApiError;
export function redact(text: string, secrets: string[]): string;
export function toToolError(err: unknown, secrets: string[]): {
  category: ErrorCategory; message: string; code?: number; subcode?: number;
  hint?: string; retry_after_minutes?: number; fbtrace_id?: string };
```

- [ ] **Step 1: Branch + deps.** `git checkout -b feat/v4-meta-analytics`; `npm install @modelcontextprotocol/sdk@^1.32 zod@^3.25`; `npm install -D vitest tsx @types/node@^22`. Scripts: `"test": "vitest run"`, `"test:watch": "vitest"`, `"mock": "tsx scripts/mock.ts"`, `"smoke": "tsx scripts/smoke-live.ts"`; set `"version": "4.0.0"`. `vitest.config.ts`: `include: ['test/**/*.test.ts']`, `testTimeout: 20000`.
- [ ] **Step 2: Write failing tests.**
  - `config.test.ts`:
    - `loadConfig({META_ACCESS_TOKEN:'m'})` -> `toolsets` = `['instagram','facebook','ads']`, `apiVersion` `'v27.0'`, `baseUrl` `'https://graph.facebook.com'`, `maxItems` 500.
    - `{FACEBOOK_ACCESS_TOKEN:'f'}` only -> tokens `{facebook:'f', ads:'f'}`, toolsets `['facebook','ads']`.
    - `{META_ACCESS_TOKEN:'m', INSTAGRAM_ACCESS_TOKEN:'i', META_ADS_ACCESS_TOKEN:'a'}` -> `{instagram:'i', facebook:'m', ads:'a'}`.
    - `META_TOOLSETS='organic'` -> `['instagram','facebook']`; `'paid'` -> `['ads']`; `'instagram,ads'` -> both; `'bogus'` -> throws `/Unknown toolset: bogus/`.
    - `FACEBOOK_API_VERSION='v26.0'` -> `apiVersionFor.facebook === 'v26.0'`, others `'v27.0'`.
    - `secretsOf` includes every token and `META_APP_SECRET`.
  - `errors.test.ts`:
    - body `{error:{code:190,type:'OAuthException',message:'expired'}}` -> `AUTH`, hint matches `/token/i`.
    - codes 10, 200 -> `PERMISSION`; codes 4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004 -> `RATE_LIMIT` with `retryAfterMinutes` = passed `regainMinutes`.
    - code 100 subcode 1487534 -> `VALIDATION`, hint matches `/ads_create_insights_report/`; code 3018 -> `VALIDATION`, hint `/37 months/`; code 100 other -> `VALIDATION`, hint `/meta_list_metrics/`.
    - status 404 or code 803 -> `NOT_FOUND`; status 502 with string body -> `UPSTREAM`.
    - `redact('url?access_token=SECRET123 Bearer SECRET123', ['SECRET123'])` contains no `SECRET123` and contains `[REDACTED]`.
    - `toToolError(new MetaApiError({category:'AUTH', message:'bad SECRET'}), ['SECRET'])` -> message has no `SECRET`.
- [ ] **Step 3: Run** `npx vitest run test/unit/config.test.ts test/unit/errors.test.ts` -> FAIL (modules missing).
- [ ] **Step 4: Implement** `config.ts` and `core/errors.ts` per interfaces. `redact` also masks any `access_token=` / `appsecret_proof=` query values regardless of the secrets list.
- [ ] **Step 5: Run** same command -> PASS. `npx tsc --noEmit` -> only errors from old files that import removed utils are acceptable until Task 8 (none expected because old files are untouched).
- [ ] **Step 6: Checkpoint** (`git status --short`).

### Task 2: GraphClient, rate-limit parsing, mock Graph server

**Files:**
- Create: `src/core/rate-limit.ts`, `src/core/graph-client.ts`, `test/mock-graph/server.ts`
- Test: `test/unit/rate-limit.test.ts`, `test/unit/graph-client.test.ts`

**Interfaces — Consumes:** `MetaApiError`, `classifyGraphError` (Task 1).
**Produces:**
```ts
// rate-limit.ts
export interface UsageInfo { maxPct: number; regainMinutes?: number; headers: Record<string, unknown> }
export function parseUsageHeaders(h: Record<string, string | undefined>): UsageInfo;
// reads x-app-usage, x-business-use-case-usage, x-ad-account-usage, x-fb-ads-insights-throttle (case-insensitive);
// maxPct = max of every numeric pct field; regainMinutes = max estimated_time_to_regain_access

// graph-client.ts
export interface GraphRequest {
  path: string;                         // '/me/accounts' or '123/insights' (leading slash optional)
  token: string;
  params?: Record<string, string | number | boolean | undefined | string[] | object>; // arrays/objects JSON-encoded
  method?: 'GET' | 'POST';
  apiVersion?: string;
}
export interface GraphResponse<T> { body: T; usage: UsageInfo }
export type BatchResult = { ok: true; body: unknown } | { ok: false; error: MetaApiError };
export class GraphClient {
  constructor(opts: { baseUrl: string; apiVersion: string; appSecret?: string; requestTimeoutMs?: number /*15000*/ });
  request<T>(req: GraphRequest): Promise<GraphResponse<T>>;
  requestUrl<T>(absoluteUrl: string, token: string): Promise<GraphResponse<T>>;  // for paging.next; strips access_token from URL
  batch(token: string, items: Array<{ relative_url: string }>, apiVersion?: string): Promise<BatchResult[]>; // chunks of 50
}

// test/mock-graph/server.ts
export interface RecordedRequest { method: string; path: string; query: Record<string,string>; headers: Record<string,string|undefined>; body: string }
export interface MockReply { status?: number; body: unknown; headers?: Record<string,string> }
export type Route = { method?: 'GET'|'POST'; match: RegExp; reply: (r: RecordedRequest) => MockReply };
export function startMockGraph(routes: Route[]): Promise<{
  url: string; requests: RecordedRequest[]; use(route: Route): void /* highest priority */; close(): Promise<void> }>;
// path recorded WITHOUT the /vNN.N prefix; version recorded in query._version
```

- [ ] **Step 1: Failing tests.**
  - `rate-limit.test.ts`: `x-business-use-case-usage: '{"1":[{"type":"pages","call_count":85,"total_cputime":10,"total_time":20,"estimated_time_to_regain_access":7}]}'` -> `{maxPct:85, regainMinutes:7}`; `x-app-usage: '{"call_count":12,"total_time":3,"total_cputime":2}'` -> `maxPct 12`; malformed JSON -> `maxPct 0`, no throw.
  - `graph-client.test.ts` (against `startMockGraph`):
    - GET sends `authorization: Bearer tok`, no `access_token` in query, path `/v27.0/me`.
    - `appSecret:'s'` -> query `appsecret_proof` equals `createHmac('sha256','s').update('tok').digest('hex')`.
    - params that are arrays/objects are JSON-encoded: `filtering: [{field:'x',operator:'IN',value:['a']}]` arrives as the JSON string. (Callers join metric lists with `,` themselves.)
    - 502 HTML twice then 200 -> resolves, 3 requests recorded.
    - 502 three times -> rejects `UPSTREAM`; error message has no `tok`.
    - 400 `{error:{code:80002}}` with BUC header regain 5 -> rejects `RATE_LIMIT`, `retryAfterMinutes 5`, exactly 1 request (no retry).
    - `batch('tok', 60 items)` -> 2 POSTs to `/v27.0/` with form field `batch`, results length 60, an item with `code:400` body -> `{ok:false}`; `include_headers=false` sent.
    - `requestUrl('http://mock/v27.0/x?after=abc&access_token=LEAK','tok')` -> recorded query has `after=abc`, no `access_token`.
- [ ] **Step 2: Run** `npx vitest run test/unit/rate-limit.test.ts test/unit/graph-client.test.ts` -> FAIL.
- [ ] **Step 3: Implement.** axios instance per client; retry only on status >= 500, no-response errors, `ECONNABORTED`; delays 300 ms then 900 ms (+jitter < 200). Mock server uses `node:http`, parses urlencoded POST bodies, listens on port 0.
- [ ] **Step 4: Run** -> PASS.
- [ ] **Step 5: Checkpoint.**

### Task 3: Budget, pagination, dates/chunking

**Files:** Create `src/core/budget.ts`, `src/core/paginate.ts`, `src/core/dates.ts`. Test `test/unit/paginate.test.ts`, `test/unit/dates.test.ts`.

**Consumes:** `GraphClient`, `GraphRequest`, `UsageInfo`.
**Produces:**
```ts
export interface Budget { deadline: number; maxItems: number; expired(): boolean }
export function createBudget(timeBudgetMs: number, maxItems: number, now?: () => number): Budget;

export interface PageResult<T> { items: T[]; nextCursor?: string; truncated: boolean; usage: UsageInfo }
export function paginate<T>(client: GraphClient, first: GraphRequest,
  opts: { limit: number; budget: Budget }): Promise<PageResult<T>>;
// follows body.paging.next; stops at min(limit, budget.maxItems) or budget.expired();
// nextCursor = paging.cursors.after of the last page consumed when more exist.

export function toUnix(v: string | number): number;     // 'YYYY-MM-DD' -> 00:00:00Z seconds; number passthrough (ms auto-detected > 1e12)
export function toYmd(v: string | number): string;      // for ads time_range
export function resolveRange(since?: string|number, until?: string|number, defaultDays?: number):
  { since: number; until: number };                     // throws VALIDATION if since > until
export function splitRange(since: number, until: number, maxDays: number): Array<{ since: number; until: number }>;
```

- [ ] **Step 1: Failing tests.**
  - paginate: 3 mock pages of 10 -> `limit 25` gives 25 items, `truncated true`, `nextCursor` = cursor of page 3; `limit 100` gives 30 items, `truncated false`, no cursor; budget with `now` advanced past deadline after page 1 -> 10 items, `truncated true`.
  - dates: `toUnix('2026-01-01') === 1767225600`; `toUnix(1767225600000) === 1767225600`; `resolveRange('2026-02-01','2026-01-01')` throws `/since .* after until/`; `splitRange` over 200 days with `maxDays 90` -> 3 ranges, contiguous, first `since` and last `until` equal inputs, each <= 90 days; range of 30 days with maxDays 30 -> 1 range.
- [ ] **Step 2: Run** -> FAIL. **Step 3: Implement.** **Step 4: Run** `npx vitest run test/unit/paginate.test.ts test/unit/dates.test.ts` -> PASS. **Step 5: Checkpoint.**

### Task 4: Page token resolver and asset discovery

**Files:** Create `src/core/tokens.ts`. Test `test/unit/tokens.test.ts`.

**Consumes:** `GraphClient`, `paginate`, `createBudget`.
**Produces:**
```ts
export interface PageSummary { id: string; name: string; category?: string; tasks?: string[];
  instagram?: { id: string; username?: string; name?: string } }
export class PageTokenResolver {
  constructor(client: GraphClient, userToken: string, apiVersion: string);
  listPages(): Promise<PageSummary[]>;          // GET me/accounts fields=id,name,category,tasks,access_token,instagram_business_account{id,username,name}; all pages; cached
  getPageToken(pageId: string): Promise<string>;// from cache; else GET {pageId}?fields=access_token; else if GET me?fields=id returns pageId -> userToken itself
}
```
Page tokens are never returned by `listPages()` (strip before returning).

- [ ] **Step 1: Failing tests:** two pages across two mock pages of `/me/accounts` -> `listPages()` length 2, no `access_token` key on items, second call makes no new request; `getPageToken('p1')` returns the mock page token; page not in list but `/{id}?fields=access_token` answers -> that token; neither works and `/me` returns `{id:'p9'}` for `getPageToken('p9')` -> returns the user token; otherwise throws `PERMISSION` with hint naming `pages_show_list` and `pages_read_engagement`. Empty `/me/accounts` -> `[]` (no throw).
- [ ] **Step 2-4:** run FAIL -> implement -> `npx vitest run test/unit/tokens.test.ts` PASS. **Step 5: Checkpoint.**

### Task 5: Organic catalog + validation

**Files:** Create `src/catalog/types.ts`, `src/catalog/instagram.ts`, `src/catalog/facebook.ts`, `src/catalog/validate.ts` (organic parts). Test `test/unit/catalog-organic.test.ts`.

**Produces:**
```ts
// types.ts
export type MetricObject = 'ig_user' | 'ig_media' | 'page' | 'post' | 'video' | 'ads';
export type IgMediaKind = 'FEED' | 'REELS' | 'STORY' | 'CAROUSEL_ALBUM';
export interface MetricDef {
  name: string; object: MetricObject; description: string;
  status: 'current' | 'unverified' | 'deprecated'; removedOn?: string; replacement?: string;
  mediaKinds?: IgMediaKind[]; periods?: string[]; metricTypes?: ('time_series'|'total_value')[];
  breakdowns?: string[]; aggregation?: 'sum' | 'unique' | 'snapshot';
  requires?: { timeframe?: boolean; sharedToFacebook?: boolean };
  paidOrganic?: 'organic' | 'paid' | 'total' | 'split';
}
export interface BreakdownDef { name: string; object: MetricObject; values?: string[]; status: MetricDef['status']; replacement?: string; removedOn?: string }

// instagram.ts / facebook.ts
export const IG_USER_METRICS: MetricDef[]; export const IG_MEDIA_METRICS: MetricDef[]; export const IG_BREAKDOWNS: BreakdownDef[];
export const PAGE_METRICS: MetricDef[]; export const POST_METRICS: MetricDef[]; export const VIDEO_METRICS: MetricDef[];
export const FB_BREAKDOWNS: BreakdownDef[];  // is_from_ads, is_from_followers

// validate.ts
export function allMetrics(object: MetricObject): MetricDef[];
export function lookupMetric(object: MetricObject, name: string): MetricDef | undefined; // trim + lowercase
export function validateMetrics(object: MetricObject, names: string[],
  opts?: { allowUnknown?: boolean; mediaKind?: IgMediaKind; period?: string }): { metrics: string[]; warnings: string[] };
export interface IgUserCall { metrics: string[]; metricType: 'time_series' | 'total_value'; period: string; breakdown?: string; timeframe?: string }
export function planIgUserCalls(metrics: string[], opts: { breakdown?: string; metricType?: 'time_series'|'total_value'; timeframe?: string }):
  { calls: IgUserCall[]; warnings: string[] };
export function defaultIgMediaMetrics(kind: IgMediaKind): string[];
export function defaultPageMetrics(): string[];  // page_media_view, page_total_media_view_unique, page_post_engagements, page_follows, page_daily_follows_unique, page_daily_unfollows_unique, page_views_total
export function defaultPostMetrics(): string[];  // post_media_view, post_total_media_view_unique, post_clicks, post_reactions_by_type_total
```
Catalog content = the research file, every row including removed ones (status `deprecated`, `removedOn`, `replacement`). `aggregation: 'unique'` for reach, accounts_engaged, `*_unique`, demographics `snapshot`.

Rules for `planIgUserCalls`: demographics metrics -> own call each with `period: 'lifetime'`, `metricType: 'total_value'`, `timeframe` required (`this_week|this_month`, default `this_month`), breakdown default `country`. Other metrics: `period: 'day'`; `metricType` default `total_value` (but `time_series` only allowed for metrics listing it, else warning and switched to total_value). With `breakdown`: metrics supporting it in one call with breakdown; the rest in one call without, plus warning "`<m>` does not support breakdown `<b>`; fetched without it".

- [ ] **Step 1: Failing tests:**
  - `lookupMetric('ig_user', ' Views ')?.name === 'views'`.
  - `validateMetrics('page', ['page_impressions'])` throws VALIDATION with message containing `2025-11-15` and `page_media_view`.
  - `validateMetrics('ig_media', ['plays'], {mediaKind:'REELS'})` throws mentioning `views`.
  - `validateMetrics('ig_media', ['navigation'], {mediaKind:'REELS'})` throws `/not available for REELS/`.
  - `validateMetrics('ig_user', ['follower_count'])` -> warnings length 1 matching `/unverified/`.
  - `validateMetrics('page', ['brand_new_metric'])` throws `/Unknown metric/`; with `{allowUnknown:true}` passes with warning.
  - `planIgUserCalls(['reach','replies','follower_demographics'], {breakdown:'media_product_type'})` -> 3 calls: `{metrics:['reach'],breakdown:'media_product_type'}`, `{metrics:['replies']}` (no breakdown), `{metrics:['follower_demographics'], period:'lifetime', timeframe:'this_month', breakdown:'country'}`; warnings mention `replies`.
  - `planIgUserCalls(['follower_demographics'], {timeframe:'last_30_days'})` throws mentioning `this_week|this_month`.
  - `defaultIgMediaMetrics('STORY')` includes `navigation`, excludes `likes`; `defaultIgMediaMetrics('REELS')` includes `ig_reels_avg_watch_time`, excludes `crossposted_views` and `facebook_views` (they error when not shared).
  - Every catalog entry with `status:'deprecated'` has `removedOn`; no duplicate `object+name`.
- [ ] **Step 2-4:** FAIL -> implement -> `npx vitest run test/unit/catalog-organic.test.ts` PASS. **Step 5: Checkpoint.**

### Task 6: Ads catalog + request validation

**Files:** Create `src/catalog/ads.ts`; extend `src/catalog/validate.ts`. Test `test/unit/catalog-ads.test.ts`.

**Produces:**
```ts
export const ADS_FIELDS: MetricDef[];             // object 'ads'; curated list from research incl. UNVERIFIED as 'unverified', legacy as 'deprecated'
export const ADS_DEFAULT_FIELDS: string[];        // exact list "Default field set" in ads research
export const ADS_BREAKDOWNS: BreakdownDef[];      // dma deprecated -> comscore_market (2026-06-22)
export const ADS_ATTRIBUTION_WINDOWS: string[];   // ['1d_click','7d_click','28d_click','1d_view','1d_ev','dda','default']
export const ADS_DATE_PRESETS: string[];          // research list
export interface AdsInsightsInput { fields?: string[]; breakdowns?: string[]; actionBreakdowns?: string[]; attributionWindows?: string[];
  datePreset?: string; timeRange?: { since: string; until: string } }
export function validateAdsRequest(input: AdsInsightsInput): { fields: string[]; breakdowns: string[]; warnings: string[] };
```
Rules (from research, enforce exactly): unknown field -> allowed + warning; deprecated field -> reject; `dma` -> reject naming `comscore_market`; `impression_device` without `publisher_platform` or `action_device` -> reject; single-only breakdowns (`country, region, comscore_market, product_id, hourly_stats_aggregated_by_advertiser_time_zone, hourly_stats_aggregated_by_audience_time_zone, frequency_value, pa_creator_ig_handle`) combined with anything -> reject; `age`+`gender` ok; hourly + reach/frequency/unique_*/video_* -> warning; `frequency_value` without `reach` -> reject; `region` + video_p*/video_avg_time_watched_actions -> reject; asset breakdowns with fields outside `impressions, clicks, spend, reach, actions, action_values` -> reject; `7d_view`/`28d_view` -> reject with "returns no data since 2026-01-12"; `impression_device`, audience-tz hourly, `frequency_value` -> warning about per-account opt-in since 2026-08-06; `mmm` -> reject in sync with hint to async; `timeRange.since` older than 37 months from today -> reject (3018 hint).

- [ ] **Step 1: Failing tests** — one `it` per rule above, plus: empty input -> `fields` equals `ADS_DEFAULT_FIELDS`, no warnings; `['publisher_platform','platform_position']` ok; `['age','gender']` ok; `['country','age']` rejected.
- [ ] **Step 2-4:** FAIL -> implement -> `npx vitest run test/unit/catalog-ads.test.ts` PASS. **Step 5: Checkpoint.**

### Task 7: Normalizers

**Files:** Create `src/core/normalize.ts`. Test `test/unit/normalize.test.ts`.

**Produces:**
```ts
export interface NormalizedMetric { period?: string; total?: number | Record<string, number>;
  series?: Array<{ date: string; value: number | Record<string, number> }>;
  breakdown?: Array<{ dimensions: Record<string,string>; value: number }> }
export function normalizeInsights(data: unknown[]): Record<string, NormalizedMetric>;
// handles: values[] (time_series; end_time -> date YYYY-MM-DD), total_value.value, total_value.breakdowns[].results[] (dimension_keys + dimension_values)
export function mergeChunked(chunks: Array<{ since: number; until: number; result: Record<string, NormalizedMetric> }>,
  aggregation: (metric: string) => 'sum'|'unique'|'snapshot'|undefined): { result: Record<string, NormalizedMetric & { chunks?: Array<{since:string; until:string; total:unknown}> }>; warnings: string[] };
// series concatenated + de-duplicated by date; totals: 'sum' added; 'unique'/'snapshot'/undefined -> per-chunk list + warning
export function normalizeAdsRow(row: Record<string, unknown>): Record<string, unknown>;
// numeric strings -> numbers; list<AdsActionStats> fields (actions, action_values, cost_per_action_type, *_roas, video_*_actions, conversions, outbound_clicks, results...) -> { [action_type]: number } (window keys kept as `${type}:${window}`)
```

- [ ] **Step 1: Failing tests** with literal Meta-shaped fixtures: IG `total_value` with `breakdowns:[{dimension_keys:['media_product_type'],results:[{dimension_values:['REEL'],value:5}]}]` -> `breakdown[0]` = `{dimensions:{media_product_type:'REEL'}, value:5}`; FB `values:[{value:3,end_time:'2026-01-02T08:00:00+0000'}]` -> `series[0]` `{date:'2026-01-02', value:3}`; `mergeChunked` of 2 chunks with reach totals 10 and 12 (`unique`) -> no `total`, `chunks` length 2, warning `/not summed/`; with `sum` -> total 22; ads row `{spend:'12.50', actions:[{action_type:'purchase', value:'3'}], purchase_roas:[{action_type:'omni_purchase', value:'2.1'}]}` -> `{spend:12.5, actions:{purchase:3}, purchase_roas:{omni_purchase:2.1}}`; ids (`campaign_id`) stay strings; `date_start` stays string.
- [ ] **Step 2-4:** FAIL -> implement -> PASS. **Step 5: Checkpoint.**

### Task 8: Server skeleton, tool context, shared `meta_*` tools, e2e harness, remove v3 code

**Files:**
- Create: `src/server.ts`, `src/tools/context.ts`, `src/tools/meta.ts` (check_access, list_assets, list_metrics), `test/mock-graph/fixtures.ts`, `test/helpers/harness.ts`, `scripts/mock.ts`
- Modify: `src/index.ts` (entry only), `src/prompts.ts` (keep file; updated in Task 12)
- Delete: `src/handlers.ts`, `src/tools.ts`, `src/platforms/`, `src/utils/`
- Test: `test/e2e/meta.test.ts`

**Produces:**
```ts
// tools/context.ts
export interface ToolContext {
  config: AppConfig; graph: GraphClient; secrets: string[];
  pages?: PageTokenResolver;                // built from tokens.facebook ?? tokens.instagram
  budget(): Budget;                         // fresh per call
}
export interface ToolEnvelope { data: unknown; paging?: { next_cursor?: string; continuation?: unknown }; warnings?: string[];
  _meta: { api_version: string; usage_pct?: number } }
export function ok(ctx: ToolContext, data: unknown, extra?: Partial<Omit<ToolEnvelope,'data'>>, usage?: UsageInfo):
  { content: [{ type: 'text'; text: string }]; structuredContent?: undefined };
// adds warning "Meta API usage at N%" when usage.maxPct >= 80
export function fail(ctx: ToolContext, err: unknown): { content: [{ type:'text'; text: string }]; isError: true }; // JSON of toToolError
export function tool<A>(ctx: ToolContext, fn: (args: A) => Promise<ReturnType<typeof ok>>): (args: A) => Promise<...>; // try/catch -> fail
export function requireId(value: string | undefined, fallback: string | undefined, name: string): string; // VALIDATION if neither

// server.ts
export function createServer(config: AppConfig, deps?: { graph?: GraphClient }): McpServer;
// registers meta tools if any toolset; registerInstagramTools/registerFacebookTools/registerAdsTools per config.toolsets; registerSummaryTool; registerPrompts

// test/helpers/harness.ts
export function startHarness(env: Record<string,string>, extraRoutes?: Route[]): Promise<{
  client: Client; mock: Awaited<ReturnType<typeof startMockGraph>>;
  call(name: string, args?: Record<string, unknown>): Promise<{ isError: boolean; json: any }>;
  close(): Promise<void> }>;
// env gets META_GRAPH_BASE_URL = mock.url; InMemoryTransport.createLinkedPair(); client request timeout 30000
```
`meta_check_access` (args none): for each distinct token in `config.tokens`: GET `me?fields=id,name` and `me/permissions`; output `[{ toolsets, subject:{id,name}, granted:[...], declined:[...], missing_for: { instagram?: string[], facebook?: string[], ads?: string[] } }]`. Required permissions: instagram `instagram_basic, instagram_manage_insights, pages_show_list, pages_read_engagement`; facebook `pages_show_list, pages_read_engagement, read_insights`; ads `ads_read`.
`meta_list_assets` (args `include?: ('pages'|'instagram'|'ad_accounts')[]`): pages + linked IG from `PageTokenResolver.listPages()`, ad accounts from `me/adaccounts` (fields per ads research, `account_status` decoded to name). Parts for disabled toolsets omitted; empty parts -> warning.
`meta_list_metrics` (args `object: MetricObject`, `media_kind?`, `include_deprecated?: boolean` default false, `status?`): returns catalog rows (name, status, periods, breakdowns, paid_organic, replacement, removed_on, description).
`fixtures.ts` `defaultRoutes()` covers: `me`, `me/permissions`, `me/accounts` (2 pages, one with IG), `me/adaccounts`; later tasks append their own routes to the same file.

- [ ] **Step 1: Failing e2e tests** (`meta.test.ts`):
  - `client.listTools()` with `META_ACCESS_TOKEN` -> includes `meta_check_access`, `meta_list_assets`, `meta_list_metrics`, every tool annotated `readOnlyHint: true`.
  - `META_TOOLSETS=paid` -> no tool name starts with `instagram_` or `facebook_`; `organic` -> none start with `ads_`.
  - No token at all -> `createServer` still starts and `listTools` returns an empty list (server logs a warning to stderr).
  - `meta_check_access` with mock permissions missing `read_insights` -> `missing_for.facebook` = `['read_insights']`; recorded requests carry Bearer header.
  - `meta_list_assets` -> 2 pages, 1 instagram account, 1 ad account with `account_status: 'ACTIVE'`; JSON text contains no page `access_token`.
  - `meta_list_metrics {object:'page'}` excludes `page_impressions`; with `include_deprecated:true` includes it with `replacement:'page_media_view'`.
  - Error path: mock `me` returns 190 -> `isError true`, `json.category === 'AUTH'`, text has no token.
- [ ] **Step 2: Run** `npx vitest run test/e2e/meta.test.ts` -> FAIL.
- [ ] **Step 3: Implement**, delete v3 files, `index.ts` = `createServer(loadConfig(process.env))` + `StdioServerTransport`; keep `#!/usr/bin/env node` and `dotenv.config()` (in `index.ts` only, never in `createServer`, so tests are not affected by a local `.env`).
- [ ] **Step 4: Run** e2e + all unit tests `npm test` -> PASS; `npm run build` -> 0 errors.
- [ ] **Step 5: Checkpoint.**

### Task 9: Instagram tools

**Files:** Create `src/tools/instagram.ts`; extend `test/mock-graph/fixtures.ts`. Test `test/e2e/instagram.test.ts`.

**Consumes:** ToolContext helpers, `paginate`, `planIgUserCalls`, `validateMetrics`, `defaultIgMediaMetrics`, `resolveRange`, `splitRange` (maxDays 30), `mergeChunked`, `normalizeInsights`, `GraphClient.batch`.
**Produces:** `export function registerInstagramTools(server: McpServer, ctx: ToolContext): void`.

Tools and args (all `account_id?` falls back to `INSTAGRAM_ACCOUNT_ID`, then the only linked IG account from `listPages()`; several -> VALIDATION listing them; none -> VALIDATION "no Instagram professional account linked to your Pages"):
| tool | args | Graph call |
|---|---|---|
| `instagram_list_accounts` | - | `listPages()` filtered to those with `instagram` |
| `instagram_get_profile` | account_id? | `{id}?fields=id,username,name,biography,website,followers_count,follows_count,media_count,profile_picture_url,has_profile_pic` |
| `instagram_get_account_insights` | account_id?, metrics: string[] (default `views,reach,accounts_engaged,total_interactions,follows_and_unfollows`), metric_type?, breakdown?, since?, until? (default last 30 days), allow_unknown_metrics?, raw? | `planIgUserCalls` then per call per 30-day chunk `{id}/insights` with `metric, period, metric_type, breakdown, since, until`; merge |
| `instagram_get_audience_demographics` | account_id?, audience: `follower`\|`engaged` (default follower), breakdown: age\|gender\|city\|country (default country), timeframe: this_week\|this_month (default this_month) | `{id}/insights?metric=<x>_demographics&period=lifetime&metric_type=total_value&timeframe&breakdown` |
| `instagram_list_media` | account_id?, limit (default 25), since?, until?, media_product_type? (FEED\|REELS\|STORY\|AD), include_insights? (default false), after? | `{id}/media` fields `id,caption,media_type,media_product_type,timestamp,permalink,like_count,comments_count,thumbnail_url,media_url`; filter product type client side; insights via `batch` of `{mid}/insights?metric=<defaults for kind>` (kind = REELS if REELS, STORY, else FEED; skip CAROUSEL children) |
| `instagram_get_media` | media_id | fields as above + `children{id,media_type,media_url}` + Facebook-Login count fields `shares_count,saved_count,reposts_count,total_views_count,total_like_count,total_comments_count` |
| `instagram_get_media_insights` | media_id, metrics? , breakdown? (`action_type` for profile_activity, `story_navigation_action_type` for navigation), include_paid_totals? (adds total_views,total_likes,total_comments where kind allows), allow_unknown_metrics?, raw? | first `{mid}?fields=media_type,media_product_type` -> kind; validate; `{mid}/insights?metric=...` |
| `instagram_get_stories` | account_id?, include_insights? (default true) | `{id}/stories` + batch insights (STORY defaults); per-item error 10 -> item `insights_error: 'fewer than 5 viewers or expired'` |
| `instagram_get_comments` | media_id, limit (default 50), include_replies? (default true), after? | `{mid}/comments?fields=id,text,username,timestamp,like_count,replies{id,text,username,timestamp,like_count}` |
| `instagram_get_tagged_media` | account_id?, limit, after? | `{id}/tags` |
| `instagram_search_hashtag` | hashtag (strip leading `#`), account_id? | `ig_hashtag_search?user_id&q`; output includes warning about 30 hashtags / 7 days |
| `instagram_get_hashtag_media` | hashtag_id, type top_media\|recent_media, account_id?, limit, after? | `{hid}/{type}?user_id&fields=id,caption,media_type,permalink,timestamp,like_count,comments_count` |
| `instagram_business_discovery` | username (strip `@`), media_limit (default 12, max 50), account_id? | `{id}?fields=business_discovery.username(<u>){username,name,biography,website,followers_count,follows_count,media_count,media.limit(<n>){id,caption,media_type,media_product_type,timestamp,permalink,like_count,comments_count,view_count}}`; adds computed `avg_likes`, `avg_comments`, `engagement_rate` (= (avg_likes+avg_comments)/followers_count) |
| `instagram_get_content_publishing_limit` | account_id? | `{id}/content_publishing_limit?fields=config,quota_usage` |

- [ ] **Step 1: Failing e2e tests** (add fixture routes for each call):
  - account insights default call over 60 days -> 2 chunked requests each with `since/until` span <= 30 days; `reach` totals returned per chunk with warning `/not summed/`.
  - `metrics:['impressions']` -> `isError`, category `VALIDATION`, message mentions `views`, **zero** requests to `/insights`.
  - breakdown `media_product_type` with `['reach','replies']` -> 2 insights requests, one with breakdown, one without.
  - Review Focus #4: insights fixture `{data:[]}` -> not error, warning matches `/no data returned/`.
  - demographics `timeframe:'last_30_days'` rejected by zod enum (isError).
  - list_media `include_insights:true` with 3 media (FEED, REELS, STORY) -> exactly 1 POST batch; REELS item insights requested with `ig_reels_avg_watch_time`; a batch item error -> that item has `insights_error`, others fine.
  - get_media_insights on a REELS id with `metrics:['navigation']` -> VALIDATION `/not available for REELS/`.
  - account auto-detect with 2 linked accounts and no `account_id` -> VALIDATION listing both ids.
  - Review Focus #1: `me/accounts` empty -> `instagram_list_accounts` returns `[]` + warning.
  - business_discovery `'@nike'` -> request field contains `business_discovery.username(nike)`; `engagement_rate` numeric.
- [ ] **Step 2-4:** FAIL -> implement -> `npx vitest run test/e2e/instagram.test.ts` PASS; `npm run build` 0 errors. **Step 5: Checkpoint.**

### Task 10: Facebook tools

**Files:** Create `src/tools/facebook.ts`; extend fixtures. Test `test/e2e/facebook.test.ts`.

**Produces:** `export function registerFacebookTools(server: McpServer, ctx: ToolContext): void`.
All page-scoped calls use `ctx.pages.getPageToken(pageId)`; `page_id?` falls back to `FACEBOOK_PAGE_ID`, then the only page; several -> VALIDATION listing them.
| tool | args | Graph call |
|---|---|---|
| `facebook_list_pages` | - | `listPages()` (no tokens) |
| `facebook_get_page` | page_id? | `{pid}?fields=id,name,about,category,category_list,fan_count,followers_count,link,website,phone,emails,single_line_address,verification_status,picture` |
| `facebook_get_page_insights` | page_id?, metrics? (default `defaultPageMetrics()`), period day\|week\|days_28 (default day), since?, until? (default last 28 days), split_paid_organic? (breakdown `is_from_ads`), split_followers? (`is_from_followers`), allow_unknown_metrics?, raw? | per 90-day chunk `{pid}/insights?metric&period&since&until[&breakdown]`; metrics not supporting the requested breakdown fetched in a separate call without it + warning |
| `facebook_list_posts` | page_id?, edge posts\|feed\|published_posts (default posts), limit (25), since?, until?, include_insights? , after? | `{pid}/{edge}?fields=id,message,created_time,permalink_url,full_picture,status_type,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)[,insights.metric(<defaultPostMetrics>)]` |
| `facebook_get_post_insights` | post_id, metrics? (default `defaultPostMetrics()`), split_paid_organic?, split_followers?, allow_unknown_metrics?, raw? | `{post}/insights?metric[&breakdown]` with page token of `post_id.split('_')[0]` |
| `facebook_list_videos` | page_id?, type videos\|reels (default videos), limit, after? | `{pid}/videos` or `{pid}/video_reels` fields `id,title,description,created_time,length,permalink_url,views` |
| `facebook_get_video_insights` | video_id, page_id?, metrics? (default reels set if `is_reel` arg true else video set), is_reel? | `{vid}/video_insights?metric=...` |
| `facebook_get_comments` | object_id (post or video), page_id?, limit (50), after? | `{id}/comments?fields=id,message,from,created_time,like_count,comment_count&filter=stream` |

- [ ] **Step 1: Failing e2e tests:**
  - page insights request's Authorization header carries the **page** token from `/me/accounts`, not the user token.
  - 200-day range -> 3 requests, each span <= 90 days; `page_media_view` daily series concatenated (sum aggregation) without duplicates.
  - `split_paid_organic:true` -> request has `breakdown=is_from_ads` for `page_media_view`; `page_follows` fetched separately without breakdown; warning names it.
  - `metrics:['page_fans']` -> VALIDATION naming `page_follows`, no insights request.
  - `facebook_get_post_insights {post_id:'p1_99'}` uses page `p1` token.
  - list_posts `include_insights` puts `insights.metric(post_media_view,...)` in `fields`.
  - Review Focus #2: `metrics:['PAGE_MEDIA_VIEW ']` accepted, request `metric=page_media_view`.
- [ ] **Step 2-4:** FAIL -> implement -> `npx vitest run test/e2e/facebook.test.ts` PASS, build 0 errors. **Step 5: Checkpoint.**

### Task 11: Ads tools

**Files:** Create `src/tools/ads.ts`; extend fixtures. Test `test/e2e/ads.test.ts`.

**Produces:** `export function registerAdsTools(server: McpServer, ctx: ToolContext): void`; helper `export function actId(id: string): string` (prefix `act_` if missing).
`ad_account_id?` falls back to `META_AD_ACCOUNT_ID`, then the only account from `me/adaccounts`.
| tool | args | Graph call |
|---|---|---|
| `ads_list_accounts` | business_id?, include_client_accounts? | `me/adaccounts` (or `{bid}/owned_ad_accounts` + `client_ad_accounts`), fields per research; `account_status` decoded; money fields returned as-is with `currency` and `money_unit_note: "budgets/spend_cap/amount_spent are in the account currency's minor units (e.g. cents) per Meta; insights spend is in major units"` |
| `ads_list_campaigns` | ad_account_id?, effective_status? (enum list), limit, after? | `act_X/campaigns` fields per research; `effective_status` JSON array |
| `ads_list_adsets` | ad_account_id? or campaign_id?, effective_status?, limit, after? | `act_X/adsets` or `{cid}/adsets` |
| `ads_list_ads` | ad_account_id? or adset_id?, effective_status?, limit, after? | `.../ads` with `creative{...}` per research (incl. `effective_object_story_id`, `effective_instagram_media_id`) |
| `ads_get_insights` | object_id? (act_/campaign/adset/ad; default account), level?, date_preset? (enum) / since?+until? (YYYY-MM-DD), time_increment? (`all_days`\|`monthly`\|1-90), fields?, breakdowns?, action_breakdowns?, attribution_windows?, filtering? (array of {field,operator,value}), sort?, platform? (`all`\|`facebook`\|`instagram`, default all), normalize? (default true), limit (default 100), after? | `validateAdsRequest`; `platform != all` -> add `publisher_platform` to breakdowns and keep only rows with that value (warning says so); GET `{obj}/insights`; error 100/1487534 -> hint to async |
| `ads_create_insights_report` | same args as get_insights minus normalize/limit/after | POST `{obj}/insights` -> `{report_run_id}` |
| `ads_get_insights_report` | report_run_id, normalize?, limit, after? | GET `{rid}?fields=async_status,async_percent_completion,error_code,error_message,error_user_msg`; if `Job Completed` also GET `{rid}/insights` |

- [ ] **Step 1: Failing e2e tests:**
  - `ads_get_insights` default -> request `fields` equals `ADS_DEFAULT_FIELDS.join(',')`, `date_preset=last_30d`; output row `spend` is number and `actions` is object.
  - `platform:'instagram'` -> request `breakdowns` contains `publisher_platform`; fixture rows facebook+instagram -> only instagram rows returned.
  - `attribution_windows:['7d_view']` -> VALIDATION `/2026-01-12/`, zero insights requests.
  - `breakdowns:['dma']` -> VALIDATION naming `comscore_market`.
  - `filtering` arrives JSON-encoded; `time_range` arrives as `{"since":"2026-01-01","until":"2026-01-31"}` when since/until given.
  - 100/1487534 fixture -> `isError`, hint mentions `ads_create_insights_report`.
  - 80000 with BUC header regain 12 -> `category RATE_LIMIT`, `retry_after_minutes 12`, exactly 1 request.
  - async: create returns id; get_insights_report on `Job Running` -> status only; on `Job Completed` -> rows.
  - `ads_list_campaigns {effective_status:['ACTIVE','PAUSED']}` -> query `effective_status=["ACTIVE","PAUSED"]`.
  - `actId('123') === 'act_123'`, `actId('act_123') === 'act_123'`.
- [ ] **Step 2-4:** FAIL -> implement -> `npx vitest run test/e2e/ads.test.ts` PASS, build 0 errors. **Step 5: Checkpoint.**

### Task 12: Summary tool and prompts

**Files:** Create `src/tools/summary.ts`; rewrite `src/prompts.ts`. Test `test/e2e/summary.test.ts`.

**Produces:** `export function registerSummaryTool(server: McpServer, ctx: ToolContext): void`; `export function registerPrompts(server: McpServer, config: AppConfig): void`.

`meta_get_performance_summary` args: `source: organic|paid|all` (default all), `since?`, `until?` (default last 28 days; max 90 days else VALIDATION), `page_id?`, `ig_account_id?`, `ad_account_id?` (each falls back to env default only; **no discovery fan-out**). Output:
```json
{ "range": {"since":"YYYY-MM-DD","until":"YYYY-MM-DD"},
  "organic": { "facebook": {...} | {"status":"not configured"}, "instagram": {...} | {"status":"not configured"} },
  "paid": { "ad_account_id":"act_..", "currency":"GBP", "total": {...}, "by_platform": {"facebook":{...},"instagram":{...}} } | {"status":"not configured"},
  "notes": ["Organic views on Facebook/Instagram already include views driven by ads; paid and organic are shown side by side, never added."] }
```
facebook: sums of `page_media_view` (and its `is_from_ads` split), `page_post_engagements`, `page_daily_follows_unique`, `page_daily_unfollows_unique`, `page_views_total`; instagram: `views`, `reach` (unique: single call, range <= 30 days else per-chunk), `total_interactions`, `follows_and_unfollows`, and `views` by `media_product_type` (AD share); paid: `spend, impressions, reach, clicks, inline_link_clicks, actions, purchase_roas` total + `publisher_platform` breakdown. Sections for disabled toolsets are omitted; a failing section becomes `{"error": toToolError(...)}` without failing the whole tool.

Prompts (via `server.registerPrompt`, args as strings): keep `analyze_instagram_performance`, `analyze_facebook_performance`, `compare_post_performance`, `get_audience_demographics`, `setup_platform`, rewritten to name v4 tools and current metrics; add `analyze_ads_performance` (args `ad_account_id?`, `date_preset?`) and `compare_organic_vs_paid` (args `since?`, `until?`). No prompt text may mention removed metrics (`impressions`, `page_impressions`, `page_fans`, `plays`, `page_engaged_users`).

- [ ] **Step 1: Failing tests:**
  - `source:'organic'` -> zero requests to any `act_` path; `source:'paid'` -> zero `/insights` requests on page/IG ids.
  - all configured -> output has all three sections and the `notes` line; no field anywhere equals organic+paid sum (assert `paid.total.impressions` and `organic.facebook.page_media_view` both present and separate).
  - IG section errors (fixture 10) -> `organic.instagram.error.category === 'PERMISSION'`, tool not `isError`.
  - no `ad_account_id` and no env default -> `paid.status === 'not configured'` and **no** `me/adaccounts` request.
  - `client.listPrompts()` has 7 prompts; concatenated prompt texts (via `getPrompt` each) contain none of the removed metric names.
- [ ] **Step 2-4:** FAIL -> implement -> `npx vitest run test/e2e/summary.test.ts` PASS, `npm test` all PASS, build 0 errors. **Step 5: Checkpoint.**

### Task 13: Mock runner, live smoke script, docs, version

**Files:** Create `scripts/mock.ts`, `scripts/smoke-live.ts`. Modify `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md` (test commands), `package.json` (`files`, `description`, `keywords` add `ads`, `marketing-api`). Delete nothing else.

- [ ] **Step 1: `scripts/mock.ts`:** `startMockGraph(defaultRoutes())` on port `MOCK_PORT ?? 8787` (add optional `port` param to `startMockGraph`), prints the base URL and an example MCP client config using `META_GRAPH_BASE_URL=http://localhost:8787` and `META_ACCESS_TOKEN=dummy`.
- [ ] **Step 2: `scripts/smoke-live.ts`:** loads `.env`, builds the real server in-process with `InMemoryTransport`, calls `meta_check_access`, `meta_list_assets`, then one call per enabled tool with `limit: 3` and default metrics, using the first discovered ids; prints a table `tool | PASS/FAIL | category | ms`; then calls each `unverified` catalog metric singly and prints which returned data. Never prints tokens (run all output through `redact`). Exit code 1 if any FAIL other than `PERMISSION`.
- [ ] **Step 3: Verify mock run:** `npm run build && (npm run mock &) && META_GRAPH_BASE_URL=http://localhost:8787 META_ACCESS_TOKEN=dummy npx @modelcontextprotocol/inspector --cli node dist/index.js --method tools/list` -> lists ~33 tools; then `--method tools/call --tool-name meta_list_assets` -> returns 2 pages. Stop the mock. (If Inspector CLI is unavailable offline, use the harness test as evidence and note it.)
- [ ] **Step 4: Docs.** README: features by toolset, env table (spec 7.3 + `META_APP_SECRET`), permissions per toolset, organic vs paid examples (`META_TOOLSETS`, `split_paid_organic`, `platform`), testing (`npm test`, `npm run mock`, `npm run smoke`), metric-removal note. CHANGELOG `[4.0.0] - 2026-12-01`: breaking changes, old->new tool table:
  `instagram_get_media_details`->`instagram_get_media`, `instagram_get_hashtag_search`->`instagram_search_hashtag`, `instagram_get_mentioned_media`->`instagram_get_tagged_media`, `facebook_get_page_details`->`facebook_get_page`, `facebook_list_posts_with_insights`/`facebook_get_page_feed`->`facebook_list_posts`, `facebook_list_known_metrics`->`meta_list_metrics`, `facebook_validate_token`->`meta_check_access`; unchanged names listed; env var mapping; removed metrics list.
- [ ] **Step 5: Final verification:** `npm run build` (0 errors), `npm test` (all pass, quote counts), `git status --short` (only intended files; no `.env`, no `dist/`).

---

## Self-review notes

- Spec coverage: goals 1-7 -> Tasks 5/9/10 (organic), 6/11 (paid), 1/8/10/11/12 (separation: toolsets, split args, summary), 5/6 (catalog + list_metrics), 4/10 (page tokens), 2/3 (paging, chunking, rate limits), 8-13 (tests + smoke). Non-goals respected (no writes, graph.facebook.com only, stdio). 7.11 resolutions: #1 Tasks 5/6, #2 Task 7/12, #3 Task 12, #4 Task 2, #5 Tasks 2/3, #6 Task 1, #7 Task 13, #8 Task 13, #9 Task 1, #10 n/a.
- Names cross-checked: `PageTokenResolver.listPages/getPageToken`, `planIgUserCalls`, `validateAdsRequest`, `ADS_DEFAULT_FIELDS`, `mergeChunked`, `ok/fail/tool/requireId`, `startHarness`, `startMockGraph`.
