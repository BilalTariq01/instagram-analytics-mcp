import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../../src/config.js';
import { createServer } from '../../src/server.js';
import { defaultRoutes } from '../mock-graph/fixtures.js';
import { startMockGraph, type Route } from '../mock-graph/server.js';

export async function startHarness(
  env: Record<string, string>,
  extraRoutes: Route[] = [],
): Promise<{
  client: Client;
  mock: Awaited<ReturnType<typeof startMockGraph>>;
  call(name: string, args?: Record<string, unknown>): Promise<{ isError: boolean; json: any }>;
  close(): Promise<void>;
}> {
  // extraRoutes come first so they override the defaults.
  const mock = await startMockGraph([...extraRoutes, ...defaultRoutes()]);
  const server = createServer(loadConfig({ ...env, META_GRAPH_BASE_URL: mock.url }));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'e2e', version: '0.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    client,
    mock,
    async call(name, args = {}) {
      const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 30000 });
      const content = res.content as Array<{ type: string; text?: string }>;
      const text = content.find((c) => c.type === 'text')?.text ?? '';
      let json: any;
      try {
        json = JSON.parse(text);
      } catch {
        json = text;
      }
      return { isError: res.isError === true, json };
    },
    async close() {
      await client.close();
      await server.close();
      await mock.close();
    },
  };
}
