import { describe, it, expect } from 'vitest';
import { MetaApiError, classifyGraphError, redact, toToolError } from '../../src/core/errors.js';

const body = (code: number, extra: Record<string, unknown> = {}) => ({
  error: { code, message: 'm', type: 'OAuthException', ...extra },
});

describe('classifyGraphError', () => {
  it('190 -> AUTH with token hint', () => {
    const e = classifyGraphError(400, body(190, { message: 'expired' }));
    expect(e.category).toBe('AUTH');
    expect(e.hint).toMatch(/token/i);
  });
  it.each([10, 200])('%i -> PERMISSION', (code) => {
    expect(classifyGraphError(403, body(code)).category).toBe('PERMISSION');
  });
  it.each([4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004])('%i -> RATE_LIMIT', (code) => {
    const e = classifyGraphError(400, body(code), 7);
    expect(e.category).toBe('RATE_LIMIT');
    expect(e.retryAfterMinutes).toBe(7);
  });
  it('100/1487534 -> VALIDATION async hint', () => {
    const e = classifyGraphError(400, body(100, { error_subcode: 1487534 }));
    expect(e.category).toBe('VALIDATION');
    expect(e.hint).toMatch(/ads_create_insights_report/);
  });
  it('3018 -> VALIDATION 37 months', () => {
    const e = classifyGraphError(400, body(3018));
    expect(e.category).toBe('VALIDATION');
    expect(e.hint).toMatch(/37 months/);
  });
  it('100 other -> VALIDATION meta_list_metrics', () => {
    const e = classifyGraphError(400, body(100));
    expect(e.category).toBe('VALIDATION');
    expect(e.hint).toMatch(/meta_list_metrics/);
  });
  it('100 nonexisting field (adaccounts) -> VALIDATION with Page token / ads token hint', () => {
    const e = classifyGraphError(400, body(100, { message: '(#100) Tried accessing nonexisting field (adaccounts)' }));
    expect(e.category).toBe('VALIDATION');
    expect(e.hint).toMatch(/Page token/);
    expect(e.hint).toMatch(/META_ADS_ACCESS_TOKEN/);
  });
  it('100/33 -> NOT_FOUND with id hint', () => {
    const e = classifyGraphError(400, body(100, { error_subcode: 33 }));
    expect(e.category).toBe('NOT_FOUND');
    expect(e.hint).toBe('check the id exists and the token can access it');
  });
  it('404 / 803 -> NOT_FOUND', () => {
    expect(classifyGraphError(404, 'nope').category).toBe('NOT_FOUND');
    expect(classifyGraphError(400, body(803)).category).toBe('NOT_FOUND');
  });
  it('502 string body -> UPSTREAM', () => {
    expect(classifyGraphError(502, '<html>Bad Gateway</html>').category).toBe('UPSTREAM');
  });
  it('no Graph code: 429 -> RATE_LIMIT, 401 -> AUTH, 403 -> PERMISSION, 404 NOT_FOUND, 5xx UPSTREAM', () => {
    expect(classifyGraphError(429, 'slow down').category).toBe('RATE_LIMIT');
    expect(classifyGraphError(401, 'no').category).toBe('AUTH');
    expect(classifyGraphError(403, {}).category).toBe('PERMISSION');
    expect(classifyGraphError(404, {}).category).toBe('NOT_FOUND');
    expect(classifyGraphError(503, 'x').category).toBe('UPSTREAM');
  });
  it('carries code, subcode and fbtrace id', () => {
    const e = classifyGraphError(400, body(100, { error_subcode: 5, fbtrace_id: 'T1' }));
    expect(e.code).toBe(100);
    expect(e.subcode).toBe(5);
    expect(e.fbtraceId).toBe('T1');
  });
});

describe('redact / toToolError', () => {
  it('redacts secrets and token query values', () => {
    const out = redact('url?access_token=SECRET123 Bearer SECRET123', ['SECRET123']);
    expect(out).not.toContain('SECRET123');
    expect(out).toContain('[REDACTED]');
  });
  it('masks access_token / appsecret_proof values not in the list', () => {
    const out = redact('a?access_token=abc&appsecret_proof=def&x=1', []);
    expect(out).not.toMatch(/abc|def/);
    expect(out).toContain('x=1');
  });
  it('redacts longest secret first so substrings do not leak the longer one', () => {
    const out = redact('x LONGSECRET123 y', ['LONG', 'LONGSECRET123']);
    expect(out).toBe('x [REDACTED] y');
  });
  it('toToolError redacts the message', () => {
    const t = toToolError(new MetaApiError({ category: 'AUTH', message: 'bad SECRET' }), ['SECRET']);
    expect(t.message).not.toContain('SECRET');
    expect(t.category).toBe('AUTH');
  });
  it('toToolError maps retry and trace fields; unknown errors become UPSTREAM', () => {
    const t = toToolError(new MetaApiError({ category: 'RATE_LIMIT', message: 'x', retryAfterMinutes: 3, fbtraceId: 'F' }), []);
    expect(t.retry_after_minutes).toBe(3);
    expect(t.fbtrace_id).toBe('F');
    expect(toToolError(new Error('boom'), []).category).toBe('UPSTREAM');
  });
});
