import { afterEach, describe, expect, it, vi } from 'vitest';
import { startHarness } from '../helpers/harness.js';
import { ALL_PERMISSIONS, PAGE_TOKENS, permissionsBody } from '../mock-graph/fixtures.js';

const TOKEN = 'TEST_USER_TOKEN_xyz';
type H = Awaited<ReturnType<typeof startHarness>>;
let h: H | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  vi.restoreAllMocks();
});

describe('server tool registration', () => {
  it('registers the meta tools, all read-only and open-world', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN });
    const { tools } = await h.client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['meta_check_access', 'meta_list_assets', 'meta_list_metrics']));
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint, t.name).toBe(true);
      expect(t.annotations?.openWorldHint, t.name).toBe(true);
    }
    const { prompts } = await h.client.listPrompts();
    expect(prompts.map((p) => p.name)).toContain('analyze_instagram_performance');
    const p = await h.client.getPrompt({ name: 'compare_post_performance', arguments: { platform: 'instagram' } });
    expect(p.messages.length).toBeGreaterThan(0);
  });

  it('META_TOOLSETS=paid hides organic tools; organic hides ads tools', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN, META_TOOLSETS: 'paid' });
    let names = (await h.client.listTools()).tools.map((t) => t.name);
    expect(names.some((n) => n.startsWith('instagram_') || n.startsWith('facebook_'))).toBe(false);
    expect(names).toContain('meta_list_metrics');
    await h.close();

    h = await startHarness({ META_ACCESS_TOKEN: TOKEN, META_TOOLSETS: 'organic' });
    names = (await h.client.listTools()).tools.map((t) => t.name);
    expect(names.some((n) => n.startsWith('ads_'))).toBe(false);
    expect(names).toContain('meta_list_metrics');
  });

  it('starts with no token and lists no tools, warning on stderr', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    h = await startHarness({});
    const { tools } = await h.client.listTools();
    expect(tools).toEqual([]);
    expect(spy.mock.calls.some((c) => String(c[0]).includes('WARN'))).toBe(true);
  });
});

describe('meta_check_access', () => {
  it('reports missing permissions per toolset and sends a Bearer header', async () => {
    const granted = ALL_PERMISSIONS.filter((p) => p !== 'read_insights');
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN }, [
      { match: /^\/me\/permissions$/, reply: () => ({ body: permissionsBody(granted, ['read_insights']) }) },
    ]);
    const res = await h.call('meta_check_access');
    expect(res.isError).toBe(false);
    const rows = res.json.data;
    expect(rows).toHaveLength(1);
    expect(rows[0].toolsets).toEqual(['instagram', 'facebook', 'ads']);
    expect(rows[0].subject).toEqual({ id: 'u1', name: 'Test User' });
    expect(rows[0].declined).toEqual(['read_insights']);
    expect(rows[0].missing_for.facebook).toEqual(['read_insights']);
    expect(rows[0].missing_for.instagram).toEqual([]);
    expect(rows[0].missing_for.ads).toEqual([]);
    expect(res.json._meta.api_version).toBe('v27.0');

    const reqs = h.mock.requests.filter((r) => r.path === '/me' || r.path === '/me/permissions');
    expect(reqs.length).toBe(2);
    for (const r of reqs) {
      expect(r.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(r.query.access_token).toBeUndefined();
    }
    expect(JSON.stringify(res.json)).not.toContain(TOKEN);
  });

  it('groups distinct tokens by toolsets without printing them', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN, META_ADS_ACCESS_TOKEN: 'ADS_TOKEN_other' });
    const res = await h.call('meta_check_access');
    expect(res.json.data.map((r: { toolsets: string[] }) => r.toolsets)).toEqual([['instagram', 'facebook'], ['ads']]);
    const text = JSON.stringify(res.json);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('ADS_TOKEN_other');
  });

  it('returns an AUTH error without the token when /me fails with 190', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN }, [
      {
        match: /^\/me$/,
        reply: () => ({
          status: 400,
          body: { error: { code: 190, message: `Invalid OAuth access token ${TOKEN}`, type: 'OAuthException' } },
        }),
      },
    ]);
    const res = await h.call('meta_check_access');
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('AUTH');
    expect(JSON.stringify(res.json)).not.toContain(TOKEN);
  });
});

describe('meta_list_assets', () => {
  it('lists pages, linked instagram accounts and ad accounts with no page tokens', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN });
    const res = await h.call('meta_list_assets');
    expect(res.isError).toBe(false);
    const { pages, instagram, ad_accounts } = res.json.data;
    expect(pages).toHaveLength(2);
    expect(instagram).toHaveLength(1);
    expect(instagram[0]).toMatchObject({ id: 'ig1', username: 'one_ig', page_id: 'p1' });
    expect(ad_accounts).toHaveLength(1);
    expect(ad_accounts[0]).toMatchObject({ id: 'act_111', account_status: 'ACTIVE' });
    expect(res.json.money_unit_note).toContain('minor units');
    const text = JSON.stringify(res.json);
    expect(text).not.toContain(PAGE_TOKENS.p1);
    expect(text).not.toContain(PAGE_TOKENS.p2);
    expect(text).not.toContain('access_token');

    const ads = h.mock.requests.find((r) => r.path === '/me/adaccounts');
    expect(ads?.query.fields).toContain('account_status');
    expect(ads?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('uses the ads token for ad accounts and omits disabled toolsets', async () => {
    h = await startHarness({ META_ADS_ACCESS_TOKEN: 'ADS_ONLY_TOKEN' });
    const res = await h.call('meta_list_assets');
    expect(res.isError).toBe(false);
    expect(res.json.data.pages).toBeUndefined();
    expect(res.json.data.instagram).toBeUndefined();
    expect(res.json.data.ad_accounts).toHaveLength(1);
    expect(h.mock.requests.some((r) => r.path === '/me/accounts')).toBe(false);
    const ads = h.mock.requests.find((r) => r.path === '/me/adaccounts');
    expect(ads?.headers.authorization).toBe('Bearer ADS_ONLY_TOKEN');
  });

  it('warns when a part is empty', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN }, [
      { match: /^\/me\/adaccounts$/, reply: () => ({ body: { data: [] } }) },
    ]);
    const res = await h.call('meta_list_assets', { include: ['ad_accounts'] });
    expect(res.json.data).toEqual({ ad_accounts: [] });
    expect(res.json.warnings.some((w: string) => w.toLowerCase().includes('ad account'))).toBe(true);
  });
});

describe('meta_list_metrics', () => {
  it('hides deprecated metrics unless asked, then names the replacement', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN });
    const res = await h.call('meta_list_metrics', { object: 'page' });
    expect(res.isError).toBe(false);
    const names = res.json.data.map((m: { name: string }) => m.name);
    expect(names).toContain('page_media_view');
    expect(names).not.toContain('page_impressions');

    const all = await h.call('meta_list_metrics', { object: 'page', include_deprecated: true });
    const row = all.json.data.find((m: { name: string }) => m.name === 'page_impressions');
    expect(row).toMatchObject({ status: 'deprecated', replacement: 'page_media_view', removed_on: '2025-11-15' });
    expect(h.mock.requests).toHaveLength(0);
  });
});

describe('meta fix wave', () => {
  const auth190 = { status: 400, body: { error: { code: 190, message: 'Invalid OAuth access token', type: 'OAuthException' } } };

  it('check_access: one bad token gives an error row, the other row is fine', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN, META_ADS_ACCESS_TOKEN: 'ADS_BAD' }, [
      { match: /^\/me(\/permissions)?$/, reply: (r) => (r.headers.authorization === 'Bearer ADS_BAD' ? auth190 : { body: r.path === '/me' ? { id: 'u1', name: 'Test User' } : permissionsBody(ALL_PERMISSIONS) }) },
    ]);
    const res = await h.call('meta_check_access');
    expect(res.isError).toBe(false);
    const [organic, ads] = res.json.data;
    expect(organic.toolsets).toEqual(['instagram', 'facebook']);
    expect(organic.token_type).toBe('user');
    expect(organic.missing_for.instagram).toEqual([]);
    expect(organic.api_version).toEqual({ instagram: 'v27.0', facebook: 'v27.0' });
    expect(ads.toolsets).toEqual(['ads']);
    expect(ads.error.category).toBe('AUTH');
    expect(JSON.stringify(res.json)).not.toContain('ADS_BAD');
  });

  it('check_access: shows per-toolset api versions', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN, INSTAGRAM_API_VERSION: 'v22.0' });
    const res = await h.call('meta_check_access');
    expect(res.json.data[0].api_version).toEqual({ instagram: 'v22.0', facebook: 'v27.0', ads: 'v27.0' });
  });

  it('check_access: a Page token reports token_type page instead of failing', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN, META_TOOLSETS: 'facebook' }, [
      { match: /^\/me$/, reply: () => ({ body: { id: 'p1', name: 'Page One' } }) },
      {
        match: /^\/me\/permissions$/,
        reply: () => ({ status: 400, body: { error: { code: 100, message: 'Tried accessing nonexisting field (permissions) on node type (Page)', type: 'OAuthException' } } }),
      },
    ]);
    const res = await h.call('meta_check_access');
    expect(res.isError).toBe(false);
    const row = res.json.data[0];
    expect(row.token_type).toBe('page');
    expect(row.subject).toEqual({ id: 'p1', name: 'Page One' });
    expect(row.granted).toEqual([]);
    expect(typeof row.note).toBe('string');
    expect(row.error).toBeUndefined();
  });

  it('list_assets: pages failing still returns ad accounts', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN }, [{ match: /^\/me\/accounts$/, reply: () => auth190 }]);
    const res = await h.call('meta_list_assets');
    expect(res.isError).toBe(false);
    expect(res.json.data.pages.error.category).toBe('AUTH');
    expect(res.json.data.instagram.error.category).toBe('AUTH');
    expect(res.json.data.ad_accounts).toHaveLength(1);
  });

  it('list_assets: everything failing is an error', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN }, [
      { match: /^\/me\/(accounts|adaccounts)$/, reply: () => auth190 },
    ]);
    const res = await h.call('meta_list_assets');
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('AUTH');
  });

  it('list_assets: warns when include names a disabled toolset', async () => {
    h = await startHarness({ META_ACCESS_TOKEN: TOKEN, META_TOOLSETS: 'paid' });
    const res = await h.call('meta_list_assets', { include: ['instagram', 'ad_accounts'] });
    expect(res.isError).toBe(false);
    expect(res.json.data.instagram).toBeUndefined();
    expect(res.json.warnings.some((w: string) => w.includes('instagram') && w.includes('disabled'))).toBe(true);
  });

  it('list_assets: instagram part uses the Instagram token', async () => {
    h = await startHarness({ INSTAGRAM_ACCESS_TOKEN: 'igtok', FACEBOOK_ACCESS_TOKEN: 'fbtok', META_TOOLSETS: 'organic' });
    const res = await h.call('meta_list_assets');
    expect(res.isError).toBe(false);
    const auths = h.mock.requests.filter((r) => r.path === '/me/accounts').map((r) => r.headers.authorization).sort();
    expect(auths).toEqual(['Bearer fbtok', 'Bearer igtok']);
  });
});
