import { describe, it, expect, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { GraphClient } from '../../src/core/graph-client.js';
import { startMockGraph } from '../mock-graph/server.js';

type Mock = Awaited<ReturnType<typeof startMockGraph>>;
let mock: Mock;
afterEach(async () => {
  await mock?.close();
});
const client = (appSecret?: string) =>
  new GraphClient({ baseUrl: mock.url, apiVersion: 'v27.0', appSecret, requestTimeoutMs: 5000 });

describe('GraphClient', () => {
  it('does not retry a non-batch POST on 502', async () => {
    mock = await startMockGraph([{ method: 'POST', match: /./, reply: () => ({ status: 502, body: 'bad gateway' }) }]);
    await expect(client().request({ path: '/act_1/insights', token: 'tok', method: 'POST' })).rejects.toMatchObject({ category: 'UPSTREAM' });
    expect(mock.requests).toHaveLength(1);
  });
  it('GET sends bearer header, no access_token, versioned path', async () => {
    mock = await startMockGraph([{ match: /^\/me$/, reply: () => ({ body: { id: '1' } }) }]);
    const r = await client().request<{ id: string }>({ path: '/me', token: 'tok' });
    expect(r.body.id).toBe('1');
    const rec = mock.requests[0];
    expect(rec.headers['authorization']).toBe('Bearer tok');
    expect(rec.query.access_token).toBeUndefined();
    expect(rec.path).toBe('/me');
    expect(rec.query._version).toBe('v27.0');
  });
  it('accepts path without leading slash', async () => {
    mock = await startMockGraph([{ match: /./, reply: () => ({ body: {} }) }]);
    await client().request({ path: '123/insights', token: 'tok' });
    expect(mock.requests[0].path).toBe('/123/insights');
  });
  it('adds appsecret_proof', async () => {
    mock = await startMockGraph([{ match: /./, reply: () => ({ body: {} }) }]);
    await client('s').request({ path: '/me', token: 'tok' });
    expect(mock.requests[0].query.appsecret_proof).toBe(createHmac('sha256', 's').update('tok').digest('hex'));
  });
  it('JSON-encodes arrays/objects', async () => {
    mock = await startMockGraph([{ match: /./, reply: () => ({ body: {} }) }]);
    const filtering = [{ field: 'x', operator: 'IN', value: ['a'] }];
    await client().request({ path: '/a/insights', token: 'tok', params: { filtering, limit: 5, skip: undefined } });
    expect(mock.requests[0].query.filtering).toBe(JSON.stringify(filtering));
    expect(mock.requests[0].query.limit).toBe('5');
    expect('skip' in mock.requests[0].query).toBe(false);
  });
  it('retries 502 HTML twice then succeeds', async () => {
    let n = 0;
    mock = await startMockGraph([
      {
        match: /./,
        reply: () => (++n <= 2 ? { status: 502, body: '<html>Bad Gateway</html>' } : { body: { ok: 1 } }),
      },
    ]);
    const r = await client().request<{ ok: number }>({ path: '/me', token: 'tok' });
    expect(r.body.ok).toBe(1);
    expect(mock.requests.length).toBe(3);
  });
  it('502 thrice -> UPSTREAM without token in message', async () => {
    mock = await startMockGraph([{ match: /./, reply: () => ({ status: 502, body: '<html>tok</html>' }) }]);
    const err = await client().request({ path: '/me', token: 'tok' }).catch((e) => e);
    expect(err.category).toBe('UPSTREAM');
    expect(err.message).not.toContain('tok');
    expect(mock.requests.length).toBe(3);
  });
  it('throttle code fails fast with regain minutes', async () => {
    mock = await startMockGraph([
      {
        match: /./,
        reply: () => ({
          status: 400,
          body: { error: { code: 80002, message: 'too many' } },
          headers: {
            'x-business-use-case-usage':
              '{"1":[{"type":"pages","call_count":100,"estimated_time_to_regain_access":5}]}',
          },
        }),
      },
    ]);
    const err = await client().request({ path: '/me', token: 'tok' }).catch((e) => e);
    expect(err.category).toBe('RATE_LIMIT');
    expect(err.retryAfterMinutes).toBe(5);
    expect(mock.requests.length).toBe(1);
  });
  it('batch chunks of 50, form field batch, per-item errors', async () => {
    mock = await startMockGraph([
      {
        method: 'POST',
        match: /^\/$/,
        reply: (r) => {
          const items = JSON.parse(new URLSearchParams(r.body).get('batch') as string) as unknown[];
          return {
            body: items.map((_, i) =>
              i === 3 && items.length === 50
                ? { code: 400, body: JSON.stringify({ error: { code: 100, message: 'bad' } }) }
                : { code: 200, body: JSON.stringify({ i }) },
            ),
          };
        },
      },
    ]);
    const items = Array.from({ length: 60 }, (_, i) => ({ relative_url: `${i}/insights?access_token=LEAK&period=day` }));
    items[1] = { relative_url: '1/insights?access_token=LEAK' };
    const res = await client().batch('tok', items);
    expect(res.length).toBe(60);
    expect(mock.requests.length).toBe(2);
    expect(mock.requests[0].method).toBe('POST');
    expect(mock.requests[0].path).toBe('/');
    expect(mock.requests[0].query._version).toBe('v27.0');
    const form = new URLSearchParams(mock.requests[0].body);
    expect(form.get('batch')).toBeTruthy();
    expect(form.get('include_headers')).toBe('false');
    expect(form.get('access_token')).toBeNull();
    const sent = JSON.parse(form.get('batch') as string) as Array<{ relative_url: string }>;
    expect(sent.every((b) => !b.relative_url.includes('access_token'))).toBe(true);
    expect(mock.requests[0].headers['authorization']).toBe('Bearer tok');
    const bad = res[3];
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.category).toBe('VALIDATION');
    expect(res[0]).toEqual({ ok: true, body: { i: 0 } });
  });
  it('requestUrl strips access_token', async () => {
    mock = await startMockGraph([{ match: /./, reply: () => ({ body: {} }) }]);
    await client().requestUrl(`${mock.url}/v27.0/x?after=abc&access_token=LEAK`, 'tok');
    const rec = mock.requests[0];
    expect(rec.query.after).toBe('abc');
    expect(rec.query.access_token).toBeUndefined();
    expect(rec.path).toBe('/x');
    expect(rec.headers['authorization']).toBe('Bearer tok');
  });
  it('requestUrl rejects a foreign origin without sending anything', async () => {
    mock = await startMockGraph([{ match: /./, reply: () => ({ body: {} }) }]);
    const err = await client().requestUrl('http://localhost:1/v27.0/x?after=abc', 'tok').catch((e) => e);
    expect(err.category).toBe('UPSTREAM');
    expect(err.message).not.toContain('tok');
    expect(mock.requests.length).toBe(0);
  });
  it('timeout is retried twice then UPSTREAM without token', async () => {
    mock = await startMockGraph([{ match: /./, reply: () => ({ body: {}, hang: true }) }]);
    const c = new GraphClient({ baseUrl: mock.url, apiVersion: 'v27.0', requestTimeoutMs: 200 });
    const err = await c.request({ path: '/me', token: 'tok' }).catch((e) => e);
    expect(err.category).toBe('UPSTREAM');
    expect(err.message).not.toContain('tok');
    expect(mock.requests.length).toBe(3);
  });
  it('5xx carrying a throttle code is not retried', async () => {
    mock = await startMockGraph([
      { match: /./, reply: () => ({ status: 500, body: { error: { code: 4, message: 'limit' } } }) },
    ]);
    const err = await client().request({ path: '/me', token: 'tok' }).catch((e) => e);
    expect(err.category).toBe('RATE_LIMIT');
    expect(mock.requests.length).toBe(1);
  });
});
