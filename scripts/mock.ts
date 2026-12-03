// Minimal mock Graph API for manual runs (Task 13 extends this).
import { defaultRoutes } from '../test/mock-graph/fixtures.js';
import { startMockGraph } from '../test/mock-graph/server.js';

const port = Number(process.env.MOCK_PORT ?? 8787);
const mock = await startMockGraph(defaultRoutes(), { port });
console.error(`Mock Graph API listening on ${mock.url} (set META_GRAPH_BASE_URL=${mock.url})`);
