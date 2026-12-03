import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string | undefined>;
  body: string;
}
export interface MockReply {
  status?: number;
  body: unknown;
  headers?: Record<string, string>;
  hang?: boolean;
}
export type Route = { method?: 'GET' | 'POST'; match: RegExp; reply: (r: RecordedRequest) => MockReply };

export async function startMockGraph(
  routes: Route[],
  opts: { port?: number } = {},
): Promise<{
  url: string;
  port: number;
  requests: RecordedRequest[];
  use(route: Route): void;
  close(): Promise<void>;
}> {
  const all = [...routes];
  const requests: RecordedRequest[] = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const u = new URL(req.url ?? '/', 'http://mock');
      const query: Record<string, string> = {};
      u.searchParams.forEach((v, k) => {
        query[k] = v;
      });
      let path = u.pathname;
      const m = /^\/(v\d+\.\d+)(\/.*)?$/.exec(path);
      if (m) {
        query._version = m[1];
        path = m[2] ?? '/';
      }
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        headers[k] = Array.isArray(v) ? v.join(',') : v;
      }
      const rec: RecordedRequest = {
        method: req.method ?? 'GET',
        path,
        query,
        headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(rec);
      const route = all.find((r) => (r.method ?? rec.method) === rec.method && r.match.test(path));
      if (!route) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 803, message: `no mock route for ${rec.method} ${path}` } }));
        return;
      }
      const reply = route.reply(rec);
      if (reply.hang) return; // never respond (timeout tests)
      const isStr = typeof reply.body === 'string';
      res.writeHead(reply.status ?? 200, {
        'content-type': isStr ? 'text/html' : 'application/json',
        ...reply.headers,
      });
      res.end(isStr ? (reply.body as string) : JSON.stringify(reply.body));
    });
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    use: (route) => {
      all.unshift(route);
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
