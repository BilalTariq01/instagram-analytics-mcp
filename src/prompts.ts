/**
 * Prompt definitions for the Meta analytics MCP server (v4).
 * Texts name v4 tools and current metrics only. Paid and organic numbers are never added together.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AppConfig } from './config.js';

type Args = Record<string, string | undefined>;

interface PromptDef {
  name: string;
  description: string;
  args: Array<{ name: string; description: string; required?: boolean }>;
  text: (a: Args, config: AppConfig) => string;
}

const SIDE_BY_SIDE =
  'Organic views already include views driven by ads. Show organic and paid side by side and never add them together.';

export const PROMPT_DEFS: PromptDef[] = [
  {
    name: 'analyze_instagram_performance',
    description: 'Analyze Instagram account performance with key metrics and insights',
    args: [
      { name: 'account_id', description: 'Instagram account ID (optional if INSTAGRAM_ACCOUNT_ID is set)' },
      { name: 'since', description: 'Start date YYYY-MM-DD (default: 30 days ago)' },
      { name: 'until', description: 'End date YYYY-MM-DD (default: today)' },
    ],
    text: (a, c) => `Analyze Instagram performance for ${a.account_id || c.defaults.igAccountId || 'the configured account'}${a.since ? ` from ${a.since}` : ''}${a.until ? ` to ${a.until}` : ''}. Please:

1. Use instagram_get_profile for followers and media count.
2. Use instagram_get_account_insights with metrics views, reach, total_interactions and follows_and_unfollows. Reach is a unique count, so never add reach values from different windows together.
3. Use instagram_list_media (limit 10) and instagram_get_media_insights for the top 3 posts (views, reach, total_interactions, saved, shares).
4. Use meta_list_metrics if you are unsure which metric names are valid.

Cover account growth, engagement, top content and concrete recommendations. ${SIDE_BY_SIDE}`,
  },
  {
    name: 'analyze_facebook_performance',
    description: 'Analyze Facebook Page performance with key metrics and insights',
    args: [
      { name: 'page_id', description: 'Facebook Page ID (optional if FACEBOOK_PAGE_ID is set)' },
      { name: 'since', description: 'Start date YYYY-MM-DD (default: 28 days ago)' },
      { name: 'until', description: 'End date YYYY-MM-DD (default: today)' },
    ],
    text: (a, c) => `Analyze Facebook Page performance for ${a.page_id || c.defaults.pageId || 'the configured Page'}${a.since ? ` from ${a.since}` : ''}${a.until ? ` to ${a.until}` : ''}. Please:

1. Use facebook_get_page for the profile and follower counts.
2. Use facebook_get_page_insights with page_media_view (set split_paid_organic to true), page_post_engagements, page_daily_follows_unique, page_daily_unfollows_unique and page_views_total.
3. Use facebook_list_posts with include_insights true, then facebook_get_post_insights for the top 3 posts.

Cover reach of content, engagement, follower change, top posts and recommendations. ${SIDE_BY_SIDE}`,
  },
  {
    name: 'compare_post_performance',
    description: 'Compare performance of recent posts on Instagram or Facebook',
    args: [
      { name: 'platform', description: 'Platform to analyze: instagram or facebook', required: true },
      { name: 'account_id', description: 'Account or Page ID (optional if a default is set)' },
      { name: 'limit', description: 'Number of recent posts to compare (default: 10)' },
    ],
    text: (a) => {
      const limit = a.limit || '10';
      const who = a.account_id ? ` for ${a.account_id}` : '';
      return a.platform === 'facebook'
        ? `Compare the ${limit} most recent Facebook posts${who}. Use facebook_list_posts with include_insights true (${a.account_id ? `page_id: ${a.account_id}` : 'omit page_id to use the configured default'}), then facebook_get_post_insights for the strongest and weakest posts. Compare post_media_view, post_total_media_view_unique, post_clicks and reactions, and explain what the best posts have in common.`
        : `Compare the ${limit} most recent Instagram posts${who}. Use instagram_list_media (${a.account_id ? `account_id: ${a.account_id}` : 'omit account_id to use the configured default'}), then instagram_get_media_insights for each post (views, reach, total_interactions, saved, shares). Group by media_product_type (feed, reels, story) and explain what the best posts have in common.`;
    },
  },
  {
    name: 'get_audience_demographics',
    description: 'Get audience demographics for an Instagram account',
    args: [
      { name: 'platform', description: 'Platform: instagram (Facebook Page demographics are not available in v4)', required: true },
      { name: 'account_id', description: 'Instagram account ID (optional if INSTAGRAM_ACCOUNT_ID is set)' },
    ],
    text: (a) => `Describe the audience of ${a.account_id || 'the configured Instagram account'}${a.platform && a.platform !== 'instagram' ? ` (platform requested: ${a.platform}; only Instagram demographics are available)` : ''}. Call instagram_get_audience_demographics for audience follower and audience engaged, each with breakdown country, then city, age and gender. Demographics need 100+ followers or engagements. Summarise the top segments and what they suggest for content.`,
  },
  {
    name: 'setup_platform',
    description: 'Guide the user through setting up Instagram, Facebook or ads access',
    args: [{ name: 'platform', description: 'Platform to set up: instagram, facebook or ads', required: true }],
    text: (a) => `Help me set up ${a.platform || 'Meta'} analytics. Start with meta_check_access to see which tokens and permissions work, then meta_list_assets to find the ids. Explain which environment variables to set (META_ACCESS_TOKEN, FACEBOOK_PAGE_ID, INSTAGRAM_ACCOUNT_ID, META_AD_ACCOUNT_ID) and which permissions are missing (for example instagram_manage_insights, read_insights, ads_read), then confirm with meta_get_performance_summary.`,
  },
  {
    name: 'analyze_ads_performance',
    description: 'Analyze paid performance of an ad account',
    args: [
      { name: 'ad_account_id', description: 'Ad account ID (optional if META_AD_ACCOUNT_ID is set)' },
      { name: 'date_preset', description: 'Date preset, for example last_7d, last_30d or last_90d (default: last_30d)' },
    ],
    text: (a, c) => `Analyze ads performance for ${a.ad_account_id || c.defaults.adAccountId || 'the configured ad account'} over ${a.date_preset || 'last_30d'}. Please:

1. Use ads_get_insights at account level for spend, impressions, reach, clicks, inline_link_clicks, actions and purchase_roas.
2. Repeat with level campaign (sort spend_descending) and with breakdowns publisher_platform to split Facebook and Instagram.
3. Use ads_list_campaigns and ads_list_ads for status and creative context.

Spend is in major currency units. Highlight cost per result, best and worst campaigns, and recommendations.`,
  },
  {
    name: 'compare_organic_vs_paid',
    description: 'Compare organic and paid results side by side for a date range',
    args: [
      { name: 'since', description: 'Start date YYYY-MM-DD (default: 28 days ago)' },
      { name: 'until', description: 'End date YYYY-MM-DD (default: today)' },
    ],
    text: (a) => `Compare organic and paid results${a.since ? ` from ${a.since}` : ''}${a.until ? ` to ${a.until}` : ''}. Call meta_get_performance_summary with source all. Report the Facebook Page and Instagram sections next to the paid section. ${SIDE_BY_SIDE} Use the paid share of organic views (page_media_view_split and views_from_ads) to explain how much of organic reach was ad driven, and suggest where to invest next. Drill into facebook_get_page_insights, instagram_get_account_insights or ads_get_insights if a number needs explaining.`,
  },
];

export function registerPrompts(server: McpServer, config: AppConfig): void {
  for (const def of PROMPT_DEFS) {
    const argsSchema: Record<string, z.ZodType<string | undefined>> = {};
    for (const a of def.args) {
      const field = z.string().describe(a.description);
      argsSchema[a.name] = a.required ? field : field.optional();
    }
    server.registerPrompt(def.name, { description: def.description, argsSchema }, (args: Args) => ({
      messages: [{ role: 'user' as const, content: { type: 'text' as const, text: def.text(args, config) } }],
    }));
  }
}
