import { describe, it, expect } from 'vitest';
import { apiVersionPinWarnings, loadConfig, secretsOf } from '../../src/config.js';

describe('loadConfig', () => {
  it('defaults with a single META_ACCESS_TOKEN', () => {
    const c = loadConfig({ META_ACCESS_TOKEN: 'm' });
    expect(c.toolsets).toEqual(['instagram', 'facebook', 'ads']);
    expect(c.apiVersion).toBe('v27.0');
    expect(c.baseUrl).toBe('https://graph.facebook.com');
    expect(c.maxItems).toBe(500);
    expect(c.timeBudgetMs).toBe(45000);
  });

  it('FACEBOOK_ACCESS_TOKEN alone serves facebook and ads', () => {
    const c = loadConfig({ FACEBOOK_ACCESS_TOKEN: 'f' });
    expect(c.tokens).toEqual({ facebook: 'f', ads: 'f' });
    expect(c.toolsets).toEqual(['facebook', 'ads']);
  });

  it('per-toolset token precedence', () => {
    const c = loadConfig({ META_ACCESS_TOKEN: 'm', INSTAGRAM_ACCESS_TOKEN: 'i', META_ADS_ACCESS_TOKEN: 'a' });
    expect(c.tokens).toEqual({ instagram: 'i', facebook: 'm', ads: 'a' });
  });

  it('META_TOOLSETS selection', () => {
    const base = { META_ACCESS_TOKEN: 'm' };
    expect(loadConfig({ ...base, META_TOOLSETS: 'organic' }).toolsets).toEqual(['instagram', 'facebook']);
    expect(loadConfig({ ...base, META_TOOLSETS: 'paid' }).toolsets).toEqual(['ads']);
    expect(loadConfig({ ...base, META_TOOLSETS: 'instagram,ads' }).toolsets).toEqual(['instagram', 'ads']);
    expect(() => loadConfig({ ...base, META_TOOLSETS: 'bogus' })).toThrow(/Unknown toolset: bogus/);
  });

  it('per-toolset API version override', () => {
    const c = loadConfig({ META_ACCESS_TOKEN: 'm', FACEBOOK_API_VERSION: 'v26.0' });
    expect(c.apiVersionFor.facebook).toBe('v26.0');
    expect(c.apiVersionFor.instagram).toBe('v27.0');
    expect(c.apiVersionFor.ads).toBe('v27.0');
  });

  it('defaults and secretsOf', () => {
    const c = loadConfig({
      META_ACCESS_TOKEN: 'm', INSTAGRAM_ACCESS_TOKEN: 'i', META_ADS_ACCESS_TOKEN: 'a',
      META_APP_SECRET: 'sec', INSTAGRAM_ACCOUNT_ID: '1', FACEBOOK_PAGE_ID: '2', META_AD_ACCOUNT_ID: 'act_3',
    });
    expect(c.defaults).toEqual({ igAccountId: '1', pageId: '2', adAccountId: 'act_3' });
    expect(secretsOf(c)).toEqual(expect.arrayContaining(['m', 'i', 'a', 'sec']));
  });

  it('META_TIME_BUDGET_MS overrides the per-call time budget', () => {
    expect(loadConfig({ META_ACCESS_TOKEN: 'm', META_TIME_BUDGET_MS: '1' }).timeBudgetMs).toBe(1);
    expect(loadConfig({ META_ACCESS_TOKEN: 'm', META_TIME_BUDGET_MS: 'x' }).timeBudgetMs).toBe(45000);
  });
});

describe('apiVersionPinWarnings', () => {
  it('warns when a legacy per-platform version differs from META_API_VERSION, naming the variable', () => {
    const w = apiVersionPinWarnings(loadConfig({ META_ACCESS_TOKEN: 'secret_tok', INSTAGRAM_API_VERSION: 'v22.0', FACEBOOK_API_VERSION: 'v27.0' }));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('INSTAGRAM_API_VERSION');
    expect(w[0]).toContain('v22.0');
    expect(w[0]).toContain('v27.0');
    expect(w[0]).not.toContain('secret_tok');
  });
  it('is silent when unset or equal', () => {
    expect(apiVersionPinWarnings(loadConfig({ META_ACCESS_TOKEN: 'm' }))).toEqual([]);
    expect(apiVersionPinWarnings(loadConfig({ META_ACCESS_TOKEN: 'm', META_API_VERSION: 'v26.0', FACEBOOK_API_VERSION: 'v26.0' }))).toEqual([]);
    expect(apiVersionPinWarnings(loadConfig({ META_ACCESS_TOKEN: 'm', FACEBOOK_API_VERSION: 'v21.0' }))[0]).toContain('FACEBOOK_API_VERSION');
  });
});
