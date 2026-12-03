import { afterEach, describe, expect, it } from 'vitest';
import { ADS_DEFAULT_FIELDS } from '../../src/catalog/ads.js';
import { actId } from '../../src/tools/ads.js';
import { startHarness } from '../helpers/harness.js';

type H = Awaited<ReturnType<typeof startHarness>>;
let h: H | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});
const env = { META_ADS_ACCESS_TOKEN: 'ADS_TOKEN_x', META_TOOLSETS: 'ads', META_AD_ACCOUNT_ID: '111' };
const insightReqs = () => h!.mock.requests.filter((r) => r.path.endsWith('/insights'));

describe('actId', () => {
  it('prefixes act_ only when missing', () => {
    expect(actId('123')).toBe('act_123');
    expect(actId('act_123')).toBe('act_123');
  });
});

describe('ads discovery and listings', () => {
  it('registers 7 read-only ads tools only with the ads toolset', async () => {
    h = await startHarness({ ...env, META_TOOLSETS: 'facebook', META_ACCESS_TOKEN: 'T' });
    expect((await h.client.listTools()).tools.some((t) => t.name.startsWith('ads_'))).toBe(false);
    await h.close();
    h = await startHarness(env);
    const tools = (await h.client.listTools()).tools.filter((t) => t.name.startsWith('ads_'));
    expect(tools).toHaveLength(7);
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
  });

  it('lists accounts with decoded status and the money unit note', async () => {
    h = await startHarness(env);
    const res = await h.call('ads_list_accounts');
    expect(res.json.data[0]).toMatchObject({ id: 'act_111', account_status: 'ACTIVE', currency: 'GBP' });
    expect(res.json.money_unit_note).toContain('minor units');
    expect(h.mock.requests[0].headers.authorization).toBe('Bearer ADS_TOKEN_x');
    expect(res.json._meta.api_version).toBe('v27.0');
  });

  it('lists campaigns with effective_status JSON-encoded and a money note', async () => {
    h = await startHarness(env);
    const res = await h.call('ads_list_campaigns', { effective_status: ['ACTIVE', 'PAUSED'] });
    const r = h.mock.requests.find((x) => x.path === '/act_111/campaigns')!;
    expect(r.query.effective_status).toBe('["ACTIVE","PAUSED"]');
    expect(res.json.data[0].id).toBe('c1');
    expect(res.json.money_unit_note).toContain('minor units');
  });

  it('lists adsets by campaign and ads by adset, rejecting bad ids', async () => {
    h = await startHarness(env);
    expect((await h.call('ads_list_adsets', { campaign_id: 'c1' })).json.data[0].id).toBe('as1');
    const ads = await h.call('ads_list_ads', { adset_id: 'as1' });
    expect(ads.json.data[0].creative.effective_object_story_id).toBe('p1_99');
    expect(h.mock.requests.find((x) => x.path === '/as1/ads')!.query.fields).toContain('effective_instagram_media_id');
    const bad = await h.call('ads_list_ads', { adset_id: '../me' });
    expect(bad.isError).toBe(true);
    expect(bad.json.category).toBe('VALIDATION');
  });

  it('falls back to the only account when no default is set', async () => {
    h = await startHarness({ ...env, META_AD_ACCOUNT_ID: '' });
    await h.call('ads_list_campaigns');
    expect(h.mock.requests.some((x) => x.path === '/act_111/campaigns')).toBe(true);
  });
});

describe('ads_get_insights', () => {
  it('uses default fields and last_30d, normalizing rows', async () => {
    h = await startHarness(env);
    const res = await h.call('ads_get_insights');
    const r = insightReqs()[0];
    expect(r.path).toBe('/act_111/insights');
    expect(r.query.fields).toBe(ADS_DEFAULT_FIELDS.join(','));
    expect(r.query.date_preset).toBe('last_30d');
    expect(typeof res.json.data[0].spend).toBe('number');
    expect(res.json.data[0].actions).toEqual({ link_click: 40 });
  });

  it('platform instagram adds publisher_platform and filters rows client-side', async () => {
    h = await startHarness(env);
    const res = await h.call('ads_get_insights', { platform: 'instagram' });
    expect(insightReqs()[0].query.breakdowns).toContain('publisher_platform');
    expect(res.json.data).toHaveLength(1);
    expect(res.json.data[0].publisher_platform).toBe('instagram');
    expect(res.json.warnings.join(' ')).toContain('client-side');
  });

  it('rejects removed attribution windows before any request', async () => {
    h = await startHarness(env);
    const res = await h.call('ads_get_insights', { attribution_windows: ['7d_view'] });
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('VALIDATION');
    expect(JSON.stringify(res.json)).toContain('2026-01-12');
    expect(insightReqs()).toHaveLength(0);
  });

  it('rejects dma naming comscore_market', async () => {
    h = await startHarness(env);
    const res = await h.call('ads_get_insights', { breakdowns: ['dma'] });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.json)).toContain('comscore_market');
  });

  it('encodes filtering and time_range as JSON, lists comma-joined, no date_preset', async () => {
    h = await startHarness(env);
    await h.call('ads_get_insights', {
      since: '2026-11-01', until: '2026-11-30', level: 'campaign', breakdowns: ['age'], attribution_windows: ['1d_click', '7d_click'],
      filtering: [{ field: 'campaign.name', operator: 'CONTAIN', value: 'x' }],
    });
    const q = insightReqs()[0].query;
    expect(q.time_range).toBe('{"since":"2026-11-01","until":"2026-11-30"}');
    expect(q.date_preset).toBeUndefined();
    expect(q.filtering).toBe('[{"field":"campaign.name","operator":"CONTAIN","value":"x"}]');
    expect(q.breakdowns).toBe('age');
    expect(q.action_attribution_windows).toBe('1d_click,7d_click');
    expect(q.level).toBe('campaign');
  });

  it('hints at the async report on 100/1487534', async () => {
    h = await startHarness(env, [
      { method: 'GET', match: /^\/act_111\/insights$/, reply: () => ({ status: 400, body: { error: { code: 100, error_subcode: 1487534, message: 'Please reduce the amount of data' } } }) },
    ]);
    const res = await h.call('ads_get_insights');
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.json)).toContain('ads_create_insights_report');
  });

  it('fails fast on rate limit 80000 with retry_after_minutes', async () => {
    h = await startHarness(env, [
      {
        method: 'GET',
        match: /^\/act_111\/insights$/,
        reply: () => ({
          status: 400,
          headers: { 'x-business-use-case-usage': '{"111":[{"type":"ads_insights","call_count":100,"estimated_time_to_regain_access":12}]}' },
          body: { error: { code: 80000, message: 'too many calls' } },
        }),
      },
    ]);
    const res = await h.call('ads_get_insights');
    expect(res.isError).toBe(true);
    expect(res.json.category).toBe('RATE_LIMIT');
    expect(res.json.retry_after_minutes).toBe(12);
    expect(insightReqs()).toHaveLength(1);
  });
});

describe('async insights reports', () => {
  it('creates a report via POST and returns the run id', async () => {
    h = await startHarness(env);
    const res = await h.call('ads_create_insights_report', { date_preset: 'last_7d' });
    expect(res.json.data).toMatchObject({ report_run_id: 'r1' });
    const r = h.mock.requests.find((x) => x.method === 'POST')!;
    expect(r.path).toBe('/act_111/insights');
    expect(r.query.date_preset).toBe('last_7d');
  });

  it('returns status only while running, rows when completed', async () => {
    h = await startHarness(env, [
      { match: /^\/r1$/, reply: () => ({ body: { id: 'r1', async_status: 'Job Running', async_percent_completion: 40 } }) },
    ]);
    const running = await h.call('ads_get_insights_report', { report_run_id: 'r1' });
    expect(running.json.data.async_status).toBe('Job Running');
    expect(running.json.data.rows).toBeUndefined();
    expect(h.mock.requests.some((x) => x.path === '/r1/insights')).toBe(false);
    await h.close();

    h = await startHarness(env);
    const done = await h.call('ads_get_insights_report', { report_run_id: 'r1' });
    expect(done.json.data.async_status).toBe('Job Completed');
    expect(done.json.data.rows[0].spend).toBe(12.5);
    expect((await h.call('ads_get_insights_report', { report_run_id: 'x/y' })).isError).toBe(true);
  });

  it('allows mmm in an async report and sends breakdowns=mmm', async () => {
    h = await startHarness(env);
    const res = await h.call('ads_create_insights_report', { breakdowns: ['mmm'] });
    expect(res.isError).toBe(false);
    expect(h.mock.requests.find((x) => x.method === 'POST')!.query.breakdowns).toBe('mmm');
  });

  it('create report with platform warns honestly; get report filters by platform', async () => {
    h = await startHarness(env, [
      { match: /^\/r1\/insights$/, reply: () => ({ body: { data: [
        { spend: '1', publisher_platform: 'facebook' }, { spend: '2', publisher_platform: 'instagram' }] } }) },
    ]);
    const c = await h.call('ads_create_insights_report', { platform: 'instagram' });
    expect(c.json.warnings.join(' ')).toContain('pass platform to ads_get_insights_report');
    expect(h.mock.requests.find((x) => x.method === 'POST')!.query.breakdowns).toContain('publisher_platform');
    const g = await h.call('ads_get_insights_report', { report_run_id: 'r1', platform: 'instagram' });
    expect(g.json.data.rows).toHaveLength(1);
    expect(g.json.data.rows[0].publisher_platform).toBe('instagram');
    expect(g.json.warnings.join(' ')).toContain('client-side');
  });

  it('warns when the platform filter removes every row', async () => {
    h = await startHarness(env, [
      { method: 'GET', match: /^\/act_111\/insights$/, reply: () => ({ body: { data: [{ spend: '1', publisher_platform: 'facebook' }] } }) },
    ]);
    const res = await h.call('ads_get_insights', { platform: 'instagram' });
    expect(res.json.data).toEqual([]);
    expect(res.json.warnings.join(' ')).toMatch(/no data returned.*filtered/);
  });

  it('warns with the error text for a failed report', async () => {
    h = await startHarness(env, [
      { match: /^\/r1$/, reply: () => ({ body: { id: 'r1', async_status: 'Job Failed', error_message: 'boom', error_user_msg: 'user boom' } }) },
    ]);
    const res = await h.call('ads_get_insights_report', { report_run_id: 'r1' });
    expect(res.isError).toBe(false);
    expect(res.json.warnings.join(' ')).toMatch(/Job Failed.*boom/);
  });

  it('sends normalized windows and action_breakdowns; rejects unknown ones and operators', async () => {
    h = await startHarness(env);
    await h.call('ads_get_insights', { attribution_windows: [' 7D_Click '], action_breakdowns: [' Action_Type '] });
    const q = insightReqs()[0].query;
    expect(q.action_attribution_windows).toBe('7d_click');
    expect(q.action_breakdowns).toBe('action_type');
    const bad = await h.call('ads_get_insights', { action_breakdowns: ['nope'] });
    expect(bad.json.category).toBe('VALIDATION');
    await expect(h.client.callTool({ name: 'ads_get_insights', arguments: { filtering: [{ field: 'a', operator: 'LIKE', value: 1 }] } })).resolves.toMatchObject({ isError: true });
  });
});
