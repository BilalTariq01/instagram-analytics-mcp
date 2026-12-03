export type ErrorCategory =
  | 'AUTH'
  | 'PERMISSION'
  | 'RATE_LIMIT'
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'UNSUPPORTED'
  | 'UPSTREAM';

export interface MetaApiErrorInit {
  category: ErrorCategory;
  message: string;
  code?: number;
  subcode?: number;
  fbtraceId?: string;
  hint?: string;
  retryAfterMinutes?: number;
}

export class MetaApiError extends Error {
  readonly category: ErrorCategory;
  readonly code?: number;
  readonly subcode?: number;
  readonly fbtraceId?: string;
  readonly hint?: string;
  readonly retryAfterMinutes?: number;

  constructor(init: MetaApiErrorInit) {
    super(init.message);
    this.name = 'MetaApiError';
    this.category = init.category;
    this.code = init.code;
    this.subcode = init.subcode;
    this.fbtraceId = init.fbtraceId;
    this.hint = init.hint;
    this.retryAfterMinutes = init.retryAfterMinutes;
  }
}

const THROTTLE_CODES = new Set([4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004]);

export function classifyGraphError(
  status: number | undefined,
  body: unknown,
  regainMinutes?: number,
): MetaApiError {
  const err =
    body && typeof body === 'object' && 'error' in body
      ? ((body as { error?: Record<string, unknown> }).error ?? {})
      : {};
  const code = typeof err.code === 'number' ? err.code : undefined;
  const subcode = typeof err.error_subcode === 'number' ? err.error_subcode : undefined;
  const fbtraceId = typeof err.fbtrace_id === 'string' ? err.fbtrace_id : undefined;
  const message =
    typeof err.message === 'string' && err.message
      ? err.message
      : typeof body === 'string' && body
        ? `Upstream error${status ? ` (HTTP ${status})` : ''}: ${body.slice(0, 200)}`
        : `Meta API request failed${status ? ` (HTTP ${status})` : ''}`;
  const base = { message, code, subcode, fbtraceId };

  if (code === 190) {
    return new MetaApiError({ ...base, category: 'AUTH', hint: 'Access token is invalid or expired. Generate a new token and update the env var.' });
  }
  if (code === 10 || code === 200) {
    return new MetaApiError({ ...base, category: 'PERMISSION', hint: 'The token lacks a required permission or the asset is not accessible to it. Check the permission named in the message.' });
  }
  if (code !== undefined && THROTTLE_CODES.has(code)) {
    return new MetaApiError({ ...base, category: 'RATE_LIMIT', retryAfterMinutes: regainMinutes, hint: 'Rate limited by Meta. Not retried; try again later.' });
  }
  if (code === 100 && subcode === 1487534) {
    return new MetaApiError({ ...base, category: 'VALIDATION', hint: 'Request is too large for a synchronous call. Use ads_create_insights_report (async).' });
  }
  if (code === 3018) {
    return new MetaApiError({ ...base, category: 'VALIDATION', hint: 'Ads insights history is limited to the last 37 months. Use a more recent start date.' });
  }
  if (code === 100 && subcode === 33) {
    return new MetaApiError({ ...base, category: 'NOT_FOUND', hint: 'check the id exists and the token can access it' });
  }
  if (code === 100 && /nonexisting field \(adaccounts\)/.test(message)) {
    return new MetaApiError({
      ...base,
      category: 'VALIDATION',
      hint: 'This looks like a Page token. Ads need a user or system user token with ads_read: set META_ADS_ACCESS_TOKEN.',
    });
  }
  if (code === 100) {
    return new MetaApiError({ ...base, category: 'VALIDATION', hint: 'Invalid parameter. Check the metric/breakdown/field with meta_list_metrics.' });
  }
  if (status === 404 || code === 803) {
    return new MetaApiError({ ...base, category: 'NOT_FOUND', hint: 'Object not found or not visible to this token.' });
  }
  if (code === undefined) {
    if (status === 429) {
      return new MetaApiError({ ...base, category: 'RATE_LIMIT', retryAfterMinutes: regainMinutes, hint: 'Rate limited by Meta. Not retried; try again later.' });
    }
    if (status === 401) {
      return new MetaApiError({ ...base, category: 'AUTH', hint: 'Access token is invalid or expired. Generate a new token and update the env var.' });
    }
    if (status === 403) {
      return new MetaApiError({ ...base, category: 'PERMISSION', hint: 'The token lacks a required permission or the asset is not accessible to it.' });
    }
  }
  return new MetaApiError({ ...base, category: 'UPSTREAM' });
}

export function redact(text: string, secrets: string[]): string {
  let out = text.replace(/((?:access_token|appsecret_proof)=)[^&\s"']+/gi, '$1[REDACTED]');
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) {
    if (s) out = out.split(s).join('[REDACTED]');
  }
  return out;
}

export function toToolError(
  err: unknown,
  secrets: string[],
): {
  category: ErrorCategory;
  message: string;
  code?: number;
  subcode?: number;
  hint?: string;
  retry_after_minutes?: number;
  fbtrace_id?: string;
} {
  if (err instanceof MetaApiError) {
    return {
      category: err.category,
      message: redact(err.message, secrets),
      ...(err.code !== undefined && { code: err.code }),
      ...(err.subcode !== undefined && { subcode: err.subcode }),
      ...(err.hint !== undefined && { hint: redact(err.hint, secrets) }),
      ...(err.retryAfterMinutes !== undefined && { retry_after_minutes: err.retryAfterMinutes }),
      ...(err.fbtraceId !== undefined && { fbtrace_id: err.fbtraceId }),
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { category: 'UPSTREAM', message: redact(message, secrets) };
}
