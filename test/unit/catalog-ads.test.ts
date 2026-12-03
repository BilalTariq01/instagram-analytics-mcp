import { describe, expect, it } from 'vitest';
import {
  ADS_ATTRIBUTION_WINDOWS, ADS_BREAKDOWNS, ADS_DATE_PRESETS, ADS_DEFAULT_FIELDS, ADS_FIELDS,
} from '../../src/catalog/ads.js';
import { validateAdsRequest } from '../../src/catalog/validate.js';
import { MetaApiError } from '../../src/core/errors.js';

const NOW = new Date('2026-12-01T00:00:00Z');
const v = (i: Parameters<typeof validateAdsRequest>[0]) => validateAdsRequest(i, { now: NOW });

function thrown(fn: () => unknown): MetaApiError {
  try { fn(); } catch (e) { return e as MetaApiError; }
  throw new Error('did not throw');
}
const rejects = (i: Parameters<typeof validateAdsRequest>[0], re: RegExp) => {
  const e = thrown(() => v(i));
  expect(e.category).toBe('VALIDATION');
  expect(`${e.message} ${e.hint ?? ''}`).toMatch(re);
};

describe('ads catalog', () => {
  it('exposes exact constants', () => {
    expect(ADS_DEFAULT_FIELDS).toEqual(['spend', 'impressions', 'reach', 'frequency', 'clicks', 'ctr', 'cpc', 'cpm', 'inline_link_clicks', 'actions', 'action_values', 'cost_per_action_type', 'purchase_roas', 'results', 'cost_per_result', 'account_currency', 'attribution_setting']);
    expect(ADS_ATTRIBUTION_WINDOWS).toEqual(['1d_click', '7d_click', '28d_click', '1d_view', '1d_ev', 'dda', 'default']);
    expect(ADS_DATE_PRESETS).toContain('last_30d');
    expect(ADS_DATE_PRESETS).toHaveLength(20);
  });
  it('all fields are object ads; statuses set', () => {
    expect(ADS_FIELDS.every((f) => f.object === 'ads')).toBe(true);
    expect(ADS_FIELDS.find((f) => f.name === 'unique_impressions')).toMatchObject({ status: 'deprecated', replacement: 'reach' });
    expect(ADS_FIELDS.find((f) => f.name === 'unique_clicks')?.status).toBe('current');
    expect(ADS_FIELDS.find((f) => f.name === 'relevance_score')?.status).toBe('deprecated');
    for (const d of ADS_DEFAULT_FIELDS) expect(ADS_FIELDS.find((f) => f.name === d)?.status).toBe('current');
  });
  it('dma is deprecated -> comscore_market', () => {
    const d = ADS_BREAKDOWNS.find((b) => b.name === 'dma');
    expect(d).toMatchObject({ status: 'deprecated', replacement: 'comscore_market', removedOn: '2026-06-22' });
    expect(ADS_BREAKDOWNS.find((b) => b.name === 'age')?.object).toBe('ads');
  });
});

describe('validateAdsRequest', () => {
  it('empty input gives defaults, no warnings', () => {
    expect(v({})).toEqual({ fields: ADS_DEFAULT_FIELDS, breakdowns: [], warnings: [] });
    expect(v({ fields: [] }).fields).toEqual(ADS_DEFAULT_FIELDS);
  });
  it('normalizes fields', () => {
    expect(v({ fields: [' Spend ', 'IMPRESSIONS', 'spend'] }).fields).toEqual(['spend', 'impressions']);
  });
  it('unknown field allowed with warning', () => {
    const r = v({ fields: ['spend', 'made_up'] });
    expect(r.fields).toContain('made_up');
    expect(r.warnings.join()).toMatch(/made_up/);
  });
  it('unique_impressions rejected naming reach', () => {
    rejects({ fields: ['unique_impressions'] }, /reach/);
  });
  it('deprecated field rejected', () => {
    rejects({ fields: ['relevance_score'] }, /relevance_score/);
  });
  it('dma rejected naming comscore_market', () => {
    rejects({ breakdowns: ['dma'] }, /comscore_market/);
  });
  it('unknown breakdown rejected', () => {
    rejects({ breakdowns: ['nope'] }, /nope/);
  });
  it('normalizes and dedupes breakdowns', () => {
    expect(v({ breakdowns: [' Age ', 'age', 'GENDER'] }).breakdowns).toEqual(['age', 'gender']);
  });
  it('age+gender ok; publisher_platform+platform_position ok', () => {
    expect(v({ breakdowns: ['age', 'gender'] }).breakdowns).toEqual(['age', 'gender']);
    expect(v({ breakdowns: ['publisher_platform', 'platform_position'] }).breakdowns).toHaveLength(2);
  });
  it('country+age rejected; single-only alone ok', () => {
    rejects({ breakdowns: ['country', 'age'] }, /country.*alone|single/i);
    expect(v({ breakdowns: ['country'] }).breakdowns).toEqual(['country']);
  });
  it.each(['region', 'comscore_market', 'product_id', 'hourly_stats_aggregated_by_advertiser_time_zone', 'pa_creator_ig_handle'])(
    'single-only %s combined rejected', (b) => { rejects({ breakdowns: [b, 'gender'] }, /alone|single/i); },
  );
  it('frequency_value combined rejected', () => {
    rejects({ breakdowns: ['frequency_value', 'age'], fields: ['reach'] }, /alone|single/i);
  });
  it('impression_device alone rejected; with publisher_platform or action_device ok', () => {
    rejects({ breakdowns: ['impression_device'] }, /publisher_platform/);
    expect(v({ breakdowns: ['impression_device', 'publisher_platform'] }).breakdowns).toHaveLength(2);
    expect(v({ breakdowns: ['impression_device'], actionBreakdowns: ['action_device'] }).breakdowns).toEqual(['impression_device']);
  });
  it('impression_device warns about opt-in', () => {
    expect(v({ breakdowns: ['impression_device', 'publisher_platform'] }).warnings.join()).toMatch(/2026-08-06/);
  });
  it('audience-tz hourly and frequency_value warn about opt-in', () => {
    expect(v({ breakdowns: ['hourly_stats_aggregated_by_audience_time_zone'], fields: ['spend'] }).warnings.join()).toMatch(/2026-08-06/);
    expect(v({ breakdowns: ['frequency_value'], fields: ['reach'] }).warnings.join()).toMatch(/2026-08-06/);
  });
  it('hourly with reach/frequency/unique/video warns', () => {
    const b = ['hourly_stats_aggregated_by_advertiser_time_zone'];
    expect(v({ breakdowns: b, fields: ['spend'] }).warnings).toEqual([]);
    for (const f of ['reach', 'frequency', 'unique_clicks', 'cost_per_unique_click', 'video_play_actions']) {
      expect(v({ breakdowns: b, fields: [f] }).warnings.join()).toMatch(new RegExp(f));
    }
  });
  it('frequency_value without reach rejected', () => {
    rejects({ breakdowns: ['frequency_value'], fields: ['spend'] }, /reach/);
  });
  it('region with video fields rejected', () => {
    rejects({ breakdowns: ['region'], fields: ['video_p25_watched_actions'] }, /region/);
    rejects({ breakdowns: ['region'], fields: ['video_avg_time_watched_actions'] }, /region/);
    expect(v({ breakdowns: ['region'], fields: ['spend'] }).breakdowns).toEqual(['region']);
  });
  it('asset breakdown with other fields rejected', () => {
    rejects({ breakdowns: ['image_asset'], fields: ['spend', 'ctr'] }, /ctr/);
    expect(v({ breakdowns: ['video_asset'], fields: ['impressions', 'clicks', 'spend', 'reach', 'actions', 'action_values'] }).fields).toHaveLength(6);
  });
  it('7d_view / 28d_view rejected', () => {
    rejects({ attributionWindows: ['7d_view'] }, /returns no data since 2026-01-12/);
    rejects({ attributionWindows: ['28d_view'] }, /returns no data since 2026-01-12/);
  });
  it('dda and valid windows ok; unknown rejected listing valid', () => {
    expect(() => v({ attributionWindows: ['dda', '7d_click', ' 1D_VIEW '] })).not.toThrow();
    rejects({ attributionWindows: ['2d_click'] }, /1d_click.*dda/);
  });
  it('mmm allowed only in async mode, still single-only', () => {
    expect(validateAdsRequest({ breakdowns: ['mmm'] }, { now: NOW, async: true }).breakdowns).toEqual(['mmm']);
    expect(() => validateAdsRequest({ breakdowns: ['mmm', 'age'] }, { now: NOW, async: true })).toThrow(/alone/);
  });
  it('unknown action_breakdowns rejected, known (trimmed, any case) accepted', () => {
    rejects({ actionBreakdowns: ['bogus'] }, /action_breakdown.*bogus/i);
    expect(() => v({ actionBreakdowns: [' Action_Device '] })).not.toThrow();
  });
  it('mmm rejected in sync with async hint', () => {
    rejects({ breakdowns: ['mmm'] }, /async/);
  });
  it('date_preset validated', () => {
    expect(() => v({ datePreset: 'last_7d' })).not.toThrow();
    rejects({ datePreset: 'bogus' }, /last_30d/);
    rejects({ datePreset: 'lifetime' }, /maximum/);
  });
  it('timeRange older than 37 months rejected; recent ok', () => {
    rejects({ timeRange: { since: '2023-10-31', until: '2026-11-01' } }, /37 months|3018/);
    expect(() => v({ timeRange: { since: '2023-11-02', until: '2026-11-01' } })).not.toThrow();
  });
  it('empty fields + asset breakdown -> asset field list', () => {
    expect(v({ breakdowns: ['image_asset'] }).fields).toEqual(['impressions', 'clicks', 'spend', 'reach', 'actions', 'action_values']);
  });
  it('empty fields + frequency_value -> reach, account_currency', () => {
    expect(v({ breakdowns: ['frequency_value'] }).fields).toEqual(['reach', 'account_currency']);
  });
  it('empty fields + hourly -> defaults without reach/frequency, no hourly warning', () => {
    const r = v({ breakdowns: ['hourly_stats_aggregated_by_advertiser_time_zone'] });
    expect(r.fields).toEqual(ADS_DEFAULT_FIELDS.filter((f) => f !== 'reach' && f !== 'frequency'));
    expect(r.warnings).toEqual([]);
  });
  it('empty fields + region -> defaults, no error', () => {
    expect(v({ breakdowns: ['region'] })).toEqual({ fields: ADS_DEFAULT_FIELDS, breakdowns: ['region'], warnings: [] });
  });
  it('frequency_value with non-reach fields warns (identity fields ignored)', () => {
    const r = v({ breakdowns: ['frequency_value'], fields: ['reach', 'spend'] });
    expect(r.warnings.join()).toMatch(/frequency_value supports only reach; other fields may be empty or rejected/);
    const ok = v({ breakdowns: ['frequency_value'], fields: ['reach', 'account_currency', 'date_start', 'campaign_id', 'ad_name'] });
    expect(ok.warnings.join()).not.toMatch(/supports only reach/);
  });
  it('timeRange format and order validated', () => {
    rejects({ timeRange: { since: '2026/01/01', until: '2026-02-01' } }, /YYYY-MM-DD/);
    rejects({ timeRange: { since: '2026-01-01', until: '2026-2-1' } }, /YYYY-MM-DD/);
    rejects({ timeRange: { since: '2026-02-30', until: '2026-03-01' } }, /2026-02-30/);
    rejects({ timeRange: { since: '2026-03-02', until: '2026-03-01' } }, /2026-03-02.*2026-03-01/);
  });
  it('deprecated field message says Field; dma says Breakdown', () => {
    expect(thrown(() => v({ fields: ['relevance_score'] })).message).toMatch(/^Field 'relevance_score'/);
    expect(thrown(() => v({ breakdowns: ['dma'] })).message).toMatch(/^Breakdown 'dma'/);
  });
});
