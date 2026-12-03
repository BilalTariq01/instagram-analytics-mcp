import { describe, it, expect, afterEach } from 'vitest';
import { GraphClient } from '../../src/core/graph-client.js';
import { PageTokenResolver } from '../../src/core/tokens.js';
import { startMockGraph } from '../mock-graph/server.js';

type Mock = Awaited<ReturnType<typeof startMockGraph>>;
let mock: Mock;
afterEach(async () => {
  await mock?.close();
});
const resolver = () =>
  new PageTokenResolver(new GraphClient({ baseUrl: mock.url, apiVersion: 'v27.0', requestTimeoutMs: 5000 }), 'USER_TOK', 'v27.0');

const accounts = () => ({
  match: /^\/me\/accounts$/,
  reply: (r: { query: Record<string, string> }) =>
    r.query.page === '2'
      ? { body: { data: [{ id: 'p2', name: 'Two', access_token: 'TOK2' }] } }
      : {
          body: {
            data: [
              {
                id: 'p1',
                name: 'One',
                category: 'Shop',
                tasks: ['ANALYZE'],
                access_token: 'TOK1',
                instagram_business_account: { id: 'ig1', username: 'one_ig' },
              },
            ],
            paging: { next: `${mock.url}/v27.0/me/accounts?page=2` },
          },
        },
});

describe('PageTokenResolver', () => {
  it('lists all pages, strips tokens, maps instagram, caches', async () => {
    mock = await startMockGraph([accounts()]);
    const r = resolver();
    const pages = await r.listPages();
    expect(pages).toHaveLength(2);
    expect(pages[0].instagram).toEqual({ id: 'ig1', username: 'one_ig' });
    for (const p of pages) expect(p).not.toHaveProperty('access_token');
    expect(JSON.stringify(pages)).not.toContain('TOK');
    const n = mock.requests.length;
    await r.listPages();
    expect(mock.requests.length).toBe(n);
    expect(mock.requests[0].query.fields).toContain('access_token');
  });
  it('concurrent calls share one request sequence', async () => {
    mock = await startMockGraph([accounts()]);
    const r = resolver();
    await Promise.all([r.listPages(), r.listPages()]);
    expect(mock.requests).toHaveLength(2);
  });
  it('does not cache a failure', async () => {
    let fail = true;
    mock = await startMockGraph([
      {
        match: /^\/me\/accounts$/,
        reply: () => (fail ? { status: 500, body: 'boom' } : { body: { data: [] } }),
      },
    ]);
    const r = resolver();
    await expect(r.listPages()).rejects.toThrow();
    fail = false;
    await expect(r.listPages()).resolves.toEqual([]);
  });
  it('empty accounts -> []', async () => {
    mock = await startMockGraph([{ match: /^\/me\/accounts$/, reply: () => ({ body: { data: [] } }) }]);
    expect(await resolver().listPages()).toEqual([]);
  });
  it('getPageToken from cache', async () => {
    mock = await startMockGraph([accounts()]);
    expect(await resolver().getPageToken('p1')).toBe('TOK1');
  });
  it('getPageToken falls back to /{id}?fields=access_token', async () => {
    mock = await startMockGraph([
      accounts(),
      { match: /^\/p7$/, reply: () => ({ body: { id: 'p7', access_token: 'TOK7' } }) },
    ]);
    expect(await resolver().getPageToken('p7')).toBe('TOK7');
  });
  it('page-scoped user token: /me id equals pageId -> user token', async () => {
    mock = await startMockGraph([
      { match: /^\/me\/accounts$/, reply: () => ({ body: { data: [] } }) },
      { match: /^\/p9$/, reply: () => ({ body: { id: 'p9' } }) },
      { match: /^\/me$/, reply: () => ({ body: { id: 'p9' } }) },
    ]);
    expect(await resolver().getPageToken('p9')).toBe('USER_TOK');
  });
  it('otherwise PERMISSION with hint', async () => {
    mock = await startMockGraph([
      { match: /^\/me\/accounts$/, reply: () => ({ body: { data: [] } }) },
      { match: /^\/p5$/, reply: () => ({ body: { id: 'p5' } }) },
      { match: /^\/me$/, reply: () => ({ body: { id: 'u1' } }) },
    ]);
    const err = await resolver().getPageToken('p5').catch((e) => e);
    expect(err.category).toBe('PERMISSION');
    expect(err.hint).toContain('pages_show_list');
    expect(err.hint).toContain('pages_read_engagement');
    expect(JSON.stringify(err.message + err.hint)).not.toContain('USER_TOK');
  });
  const accountsErr = {
    match: /^\/me\/accounts$/,
    reply: () => ({ status: 400, body: { error: { code: 100, message: 'bad' } } }),
  };
  it('/me/accounts error still reaches /me fallback', async () => {
    mock = await startMockGraph([
      accountsErr,
      { match: /^\/p9$/, reply: () => ({ body: { id: 'p9' } }) },
      { match: /^\/me$/, reply: () => ({ body: { id: 'p9' } }) },
    ]);
    expect(await resolver().getPageToken('p9')).toBe('USER_TOK');
  });
  it('Page token: /me/accounts #100 -> /me is the Page, listed with its Instagram and own token', async () => {
    mock = await startMockGraph([
      accountsErr,
      {
        match: /^\/me$/,
        reply: () => ({
          body: { id: 'p5', name: 'Five', category: 'Photography', instagram_business_account: { id: 'ig5', username: 'five' } },
        }),
      },
    ]);
    const r = resolver();
    expect(await r.listPages()).toEqual([
      { id: 'p5', name: 'Five', category: 'Photography', instagram: { id: 'ig5', username: 'five' } },
    ]);
    expect(await r.getPageToken('p5')).toBe('USER_TOK');
    expect(mock.requests.filter((q) => q.path === '/me/accounts')).toHaveLength(1);
  });
  it('/me/accounts #100 and /me is not a Page -> original error', async () => {
    mock = await startMockGraph([accountsErr, { match: /^\/me$/, reply: () => ({ body: { id: 'u1', name: 'User' } }) }]);
    const err = await resolver().listPages().catch((e) => e);
    expect(err.category).toBe('VALIDATION');
  });
  it('/me/accounts error and nothing else -> PERMISSION', async () => {
    mock = await startMockGraph([accountsErr]);
    const err = await resolver().getPageToken('p9').catch((e) => e);
    expect(err.category).toBe('PERMISSION');
    expect(err.hint).toContain('pages_show_list');
  });
  it('rethrows AUTH / RATE_LIMIT / UPSTREAM from /me/accounts without further fallbacks', async () => {
    for (const [code, category] of [[190, 'AUTH'], [80001, 'RATE_LIMIT'], [1, 'UPSTREAM']] as const) {
      mock = await startMockGraph([
        { match: /^\/me\/accounts$/, reply: () => ({ status: 400, body: { error: { code, message: 'x' } } }) },
      ]);
      const err = await resolver().getPageToken('p9').catch((e) => e);
      expect(err.category).toBe(category);
      expect(mock.requests.filter((r) => r.path !== '/me/accounts')).toHaveLength(0);
      await mock.close();
    }
  });
  it('rethrows AUTH from the /{id} fallback', async () => {
    mock = await startMockGraph([
      { match: /^\/me\/accounts$/, reply: () => ({ body: { data: [] } }) },
      { match: /^\/p9$/, reply: () => ({ status: 400, body: { error: { code: 190, message: 'expired' } } }) },
    ]);
    const err = await resolver().getPageToken('p9').catch((e) => e);
    expect(err.category).toBe('AUTH');
    expect(mock.requests.some((r) => r.path === '/me')).toBe(false);
  });
  it('pushes fetched page tokens into the shared secrets array', async () => {
    mock = await startMockGraph([
      accounts(),
      { match: /^\/p7$/, reply: () => ({ body: { id: 'p7', access_token: 'TOK7' } }) },
    ]);
    const secrets: string[] = ['USER_TOK'];
    const r = new PageTokenResolver(new GraphClient({ baseUrl: mock.url, apiVersion: 'v27.0', requestTimeoutMs: 5000 }), 'USER_TOK', 'v27.0', secrets);
    await r.listPages();
    expect(secrets).toEqual(expect.arrayContaining(['TOK1', 'TOK2']));
    await r.getPageToken('p7');
    expect(secrets).toContain('TOK7');
    await r.listPages();
    expect(secrets.filter((s) => s === 'TOK1')).toHaveLength(1);
  });
});
