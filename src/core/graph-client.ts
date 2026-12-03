import axios, { AxiosInstance } from 'axios';
import { createHmac } from 'node:crypto';
import { MetaApiError, classifyGraphError, redact } from './errors.js';
import { parseUsageHeaders, UsageInfo } from './rate-limit.js';

export interface GraphRequest {
  path: string;
  token: string;
  params?: Record<string, string | number | boolean | undefined | string[] | object>;
  method?: 'GET' | 'POST';
  apiVersion?: string;
}
export interface GraphResponse<T> {
  body: T;
  usage: UsageInfo;
}
export type BatchResult = { ok: true; body: unknown } | { ok: false; error: MetaApiError };

const MAX_RETRIES = 2;
const RETRY_DELAYS_MS = [300, 900];
const BATCH_SIZE = 50;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class GraphClient {
  private readonly http: AxiosInstance;
  private readonly baseUrl: string;
  private readonly apiVersion: string;
  private readonly appSecret?: string;

  constructor(opts: { baseUrl: string; apiVersion: string; appSecret?: string; requestTimeoutMs?: number }) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.apiVersion = opts.apiVersion;
    this.appSecret = opts.appSecret;
    this.http = axios.create({
      timeout: opts.requestTimeoutMs ?? 10000,
      validateStatus: () => true,
      responseType: 'text',
      transformResponse: (d) => d,
    });
  }

  async request<T>(req: GraphRequest): Promise<GraphResponse<T>> {
    const version = req.apiVersion ?? this.apiVersion;
    const path = req.path.startsWith('/') ? req.path : `/${req.path}`;
    const params = encodeParams(req.params);
    return this.send<T>(
      req.method ?? 'GET',
      `${this.baseUrl}/${version}${path}`,
      req.token,
      params,
    );
  }

  async requestUrl<T>(absoluteUrl: string, token: string): Promise<GraphResponse<T>> {
    let u: URL;
    try {
      u = new URL(absoluteUrl);
    } catch {
      throw new MetaApiError({ category: 'UPSTREAM', message: 'Refusing to follow an invalid paging URL' });
    }
    if (u.origin !== new URL(this.baseUrl).origin) {
      throw new MetaApiError({
        category: 'UPSTREAM',
        message: `Refusing to follow a paging URL on a foreign origin (${u.origin}); credentials were not sent`,
      });
    }
    u.searchParams.delete('access_token');
    const params: Record<string, string> = {};
    u.searchParams.forEach((v, k) => {
      params[k] = v;
    });
    return this.send<T>('GET', `${u.origin}${u.pathname}`, token, params);
  }

  async batch(token: string, items: Array<{ relative_url: string }>, apiVersion?: string): Promise<BatchResult[]> {
    const version = apiVersion ?? this.apiVersion;
    const out: BatchResult[] = [];
    for (let i = 0; i < items.length; i += BATCH_SIZE) {
      const chunk = items.slice(i, i + BATCH_SIZE);
      const form = new URLSearchParams();
      form.set(
        'batch',
        JSON.stringify(chunk.map((c) => ({ method: 'GET', relative_url: stripAccessToken(c.relative_url) }))),
      );
      form.set('include_headers', 'false');
      const res = await this.send<unknown[]>('POST', `${this.baseUrl}/${version}/`, token, {}, form);
      const arr = Array.isArray(res.body) ? res.body : [];
      for (let j = 0; j < chunk.length; j++) {
        const item = arr[j] as { code?: number; body?: unknown } | null | undefined;
        if (!item) {
          out.push({ ok: false, error: new MetaApiError({ category: 'UPSTREAM', message: 'Batch item missing from response' }) });
          continue;
        }
        let body: unknown = item.body;
        if (typeof body === 'string') {
          try {
            body = JSON.parse(body);
          } catch {
            // keep raw string
          }
        }
        if (typeof item.code === 'number' && item.code >= 200 && item.code < 300) {
          out.push({ ok: true, body });
        } else {
          out.push({ ok: false, error: classifyGraphError(item.code, body, res.usage.regainMinutes) });
        }
      }
    }
    return out;
  }

  private async send<T>(
    method: 'GET' | 'POST',
    url: string,
    token: string,
    params: Record<string, string>,
    form?: URLSearchParams,
  ): Promise<GraphResponse<T>> {
    const secrets = [token, ...(this.appSecret ? [this.appSecret] : [])];
    const query = { ...params };
    if (this.appSecret) {
      query.appsecret_proof = createHmac('sha256', this.appSecret).update(token).digest('hex');
    }
    // Non-batch POSTs (async report creation) are not idempotent: never retry them.
    const maxRetries = method === 'POST' && !form ? 0 : MAX_RETRIES;
    for (let attempt = 0; ; attempt++) {
      let status: number | undefined;
      let raw: unknown;
      let headers: Record<string, string | undefined> = {};
      try {
        const res = await this.http.request({
          method,
          url,
          params: query,
          data: form?.toString(),
          headers: {
            Authorization: `Bearer ${token}`,
            ...(form && { 'Content-Type': 'application/x-www-form-urlencoded' }),
          },
        });
        status = res.status;
        raw = res.data;
        headers = flattenHeaders(res.headers);
      } catch (e) {
        if (attempt < maxRetries) {
          await sleep(RETRY_DELAYS_MS[attempt] + Math.random() * 200);
          continue;
        }
        const msg = e instanceof Error ? e.message : String(e);
        throw new MetaApiError({ category: 'UPSTREAM', message: redact(`Network error calling Meta Graph API: ${msg}`, secrets) });
      }

      let body: unknown = raw;
      if (typeof raw === 'string') {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      const usage = parseUsageHeaders(headers);

      if (status >= 200 && status < 300 && typeof body === 'object' && body !== null) {
        return { body: body as T, usage };
      }
      const err = status >= 200 && status < 300
        ? new MetaApiError({ category: 'UPSTREAM', message: 'Meta returned a non-JSON response' })
        : classifyGraphError(status, body, usage.regainMinutes);
      if (status >= 500 && err.category !== 'RATE_LIMIT' && attempt < maxRetries) {
        await sleep(RETRY_DELAYS_MS[attempt] + Math.random() * 200);
        continue;
      }
      throw new MetaApiError({
        category: err.category,
        message: redact(err.message, secrets),
        code: err.code,
        subcode: err.subcode,
        fbtraceId: err.fbtraceId,
        hint: err.hint,
        retryAfterMinutes: err.retryAfterMinutes,
      });
    }
  }
}

function stripAccessToken(relativeUrl: string): string {
  const [pathPart, ...rest] = relativeUrl.split('?');
  if (rest.length === 0) return relativeUrl;
  const kept = rest
    .join('?')
    .split('&')
    .filter((kv) => kv && !/^access_token=/i.test(kv));
  return kept.length ? `${pathPart}?${kept.join('&')}` : pathPart;
}

function encodeParams(params: GraphRequest['params']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === undefined) continue;
    out[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  return out;
}

function flattenHeaders(h: unknown): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  const src = h as { toJSON?: () => Record<string, unknown> } & Record<string, unknown>;
  const plain = typeof src?.toJSON === 'function' ? src.toJSON() : src;
  for (const [k, v] of Object.entries(plain ?? {})) {
    if (typeof v === 'string') out[k.toLowerCase()] = v;
  }
  return out;
}
