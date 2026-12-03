#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import dotenv from 'dotenv';
import { loadConfig } from './config.js';
import { logger } from './core/logger.js';
import { createServer, SERVER_VERSION } from './server.js';

dotenv.config();

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const server = createServer(config);
  await server.connect(new StdioServerTransport());
  logger.info(`social-analytics-mcp ${SERVER_VERSION} running on stdio`, { toolsets: config.toolsets });
}

main().catch((err) => {
  logger.error('Fatal error starting server', err);
  process.exit(1);
});
