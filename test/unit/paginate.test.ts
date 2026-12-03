import { describe, it, expect, afterEach } from 'vitest';
import { GraphClient } from '../../src/core/graph-client.js';
import { paginate } from '../../src/core/paginate.js';
import { createBudget } from '../../src/core/budget.js';
import { startMockGraph } from '../mock-graph/server.js';

type Mock = Awaited<ReturnType<typeof startMockGraph>>;
let mock: Mock;
afterEach(async () => {
  await mock?.close();
});
const client = () => new GraphClient({ baseUrl: mock.url, apiVersion: 'v27.0', requestTimeoutMs: 5000 });
const page = (n: number) => Array.from({ length: 10 }, (_, i) => ({ id: `${n}-${i}` }));

async function setup(honorLimit = true) {
  mock = await startMockGraph([
    {
      match: /^\/feed$/,
      reply: (r) => {
        const p = Number(r.query.page ?? 1);
        const size = honorLimit ? Math.min(10, Number(r.query.limit ?? 10)) : 10;
        const body: Record<string, unknown> = { data: page(p).slice(0, size) };
        const paging: Record<string, unknown> = { cursors: { after: `c${p}` } };
        if (p < 3 || size < 10) paging.next = `${mock.url}/v27.0/feed?page=${p + 1}`;
        body.paging = paging;
        return {
          body,
          headers: { 'x-app-usage': JSON.stringify({ call_count: p * 10 }) },
        };
      },
    },
  ]);
}

describe('paginate', () => {
  it('limit 25 truncates with cursor of page 3', async () => {
    await setup();
    const r = await paginate<{ id: string }>(client(), { path: '/feed', token: 't' }, {
      limit: 25,
      budget: createBudget(45000, 500),
    });
    expect(r.items).toHaveLength(25);
    expect(r.truncated).toBe(true);
    expect(r.nextCursor).toBe('c3');
    expect(mock.requests.map((q) => q.query.limit)).toEqual(['25', '15', '5']);
    expect(r.usage.maxPct).toBe(30);
  });
  it('overflowing page: truncated, no cursor', async () => {
    await setup(false);
    const r = await paginate(client(), { path: '/feed', token: 't' }, { limit: 25, budget: createBudget(45000, 500) });
    expect(r.items).toHaveLength(25);
    expect(r.truncated).toBe(true);
    expect(r.nextCursor).toBeUndefined();
  });
  it('limit 100 returns all', async () => {
    await setup();
    const r = await paginate(client(), { path: '/feed', token: 't' }, { limit: 100, budget: createBudget(45000, 500) });
    expect(r.items).toHaveLength(30);
    expect(r.truncated).toBe(false);
    expect(r.nextCursor).toBeUndefined();
  });
  it('stops when budget expires', async () => {
    await setup();
    let t = 0;
    const budget = createBudget(1000, 500, () => t);
    const c = client();
    // advance clock once first page is fetched
    const origReq = c.request.bind(c);
    c.request = (async (...a: Parameters<typeof origReq>) => {
      const res = await origReq(...a);
      t = 5000;
      return res;
    }) as typeof c.request;
    const r = await paginate(c, { path: '/feed', token: 't' }, { limit: 100, budget });
    expect(r.items).toHaveLength(10);
    expect(r.truncated).toBe(true);
    expect(r.nextCursor).toBe('c1');
    expect(r.usage.maxPct).toBe(10);
  });
  it('maxItems in budget caps the result', async () => {
    await setup();
    const r = await paginate(client(), { path: '/feed', token: 't' }, { limit: 100, budget: createBudget(45000, 15) });
    expect(r.items).toHaveLength(15);
    expect(r.truncated).toBe(true);
  });
});
