import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { apiVersionPinWarnings, secretsOf, type AppConfig } from './config.js';
import { GraphClient } from './core/graph-client.js';
import { logger } from './core/logger.js';
import { registerPrompts } from './prompts.js';
import { createContext } from './tools/context.js';
import { registerAdsTools } from './tools/ads.js';
import { registerFacebookTools } from './tools/facebook.js';
import { registerInstagramTools } from './tools/instagram.js';
import { registerMetaTools } from './tools/meta.js';
import { registerSummaryTool } from './tools/summary.js';

export const SERVER_NAME = 'social-analytics-mcp';
export const SERVER_VERSION = '4.0.0';

export function createServer(config: AppConfig, deps: { graph?: GraphClient } = {}): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  const graph =
    deps.graph ?? new GraphClient({ baseUrl: config.baseUrl, apiVersion: config.apiVersion, appSecret: config.appSecret });
  const ctx = createContext(config, graph, secretsOf(config));
  for (const w of apiVersionPinWarnings(config)) logger.warn(w);

  if (config.toolsets.length > 0) {
    registerMetaTools(server, ctx);
    if (config.toolsets.includes('instagram')) registerInstagramTools(server, ctx);
    if (config.toolsets.includes('facebook')) registerFacebookTools(server, ctx);
    if (config.toolsets.includes('ads')) registerAdsTools(server, ctx);
    registerSummaryTool(server, ctx);
  } else {
    logger.warn(
      'No Meta access token configured (META_ACCESS_TOKEN, or INSTAGRAM_/FACEBOOK_/META_ADS_ACCESS_TOKEN) for the selected toolsets; no tools are registered.',
    );
    // McpServer only installs tools/list once a tool is registered; answer with an empty list instead of "method not found".
    server.server.registerCapabilities({ tools: {} });
    server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [] }));
  }
  registerPrompts(server, config);
  return server;
}
