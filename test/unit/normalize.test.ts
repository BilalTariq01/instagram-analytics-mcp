import { describe, it, expect } from 'vitest';
import { normalizeInsights, mergeChunked, normalizeAdsRow } from '../../src/core/normalize.js';

describe('normalizeInsights', () => {
  it('maps IG total_value breakdowns', () => {
    const r = normalizeInsights([
      { name: 'reach', period: 'day', total_value: { value: 9, breakdowns: [
        { dimension_keys: ['media_product_type'], results: [{ dimension_values: ['REEL'], value: 5 }] },
      ] } },
    ]);
    expect(r.reach.total).toBe(9);
    expect(r.reach.period).toBe('day');
    expect(r.reach.breakdown![0]).toEqual({ dimensions: { media_product_type: 'REEL' }, value: 5 });
  });
  it('maps FB time series with UTC date', () => {
    const r = normalizeInsights([
      { name: 'page_media_view', period: 'day', values: [{ value: 3, end_time: '2026-01-02T08:00:00+0000' }] },
    ]);
    expect(r.page_media_view.series![0]).toEqual({ date: '2026-01-01', end_time: '2026-01-02T08:00:00+0000', value: 3 });
  });
  it('uses the Pacific day for PDT end_time', () => {
    const r = normalizeInsights([{ name: 'm', period: 'day', values: [{ value: 1, end_time: '2026-07-02T07:00:00+0000' }] }]);
    expect(r.m.series![0].date).toBe('2026-07-01');
  });
  it('keeps object values, parses numeric strings, NaN -> null', () => {
    const r = normalizeInsights([
      { name: 'a', period: 'day', values: [
        { value: { true: 10, false: 20 }, end_time: '2026-01-02T08:00:00+0000' },
        { value: '7', end_time: '2026-01-03T08:00:00+0000' },
        { value: 'abc', end_time: '2026-01-04T08:00:00+0000' },
      ] },
    ]);
    expect(r.a.series![0].value).toEqual({ true: 10, false: 20 });
    expect(r.a.series![1].value).toBe(7);
    expect(r.a.series![2].value).toBeNull();
  });
});

describe('mergeChunked', () => {
  const mk = (since: number, until: number, v: number) => ({
    since, until, result: { reach: { period: 'day', total: v } },
  });
  it('does not sum unique metrics', () => {
    const { result, warnings } = mergeChunked([mk(0, 86400, 10), mk(172800, 259200, 12)], () => 'unique');
    expect(result.reach.total).toBeUndefined();
    expect(result.reach.chunks).toHaveLength(2);
    expect(result.reach.chunks![0]).toEqual({ since: '1970-01-01', until: '1970-01-02', total: 10 });
    expect(warnings.join(' ')).toMatch(/not summed/);
  });
  it('sums sum metrics', () => {
    const { result, warnings } = mergeChunked([mk(0, 86400, 10), mk(172800, 259200, 12)], () => 'sum');
    expect(result.reach.total).toBe(22);
    expect(warnings).toEqual([]);
  });
  it('unknown aggregation is not summed', () => {
    const { result } = mergeChunked([mk(0, 1, 1), mk(2, 3, 2)], () => undefined);
    expect(result.reach.total).toBeUndefined();
  });
  it('concatenates and dedupes series by date, invents no total', () => {
    const c = (since: number, s: Array<[string, number]>) => ({ since, until: since + 1, result: {
      views: { series: s.map(([date, value]) => ({ date, end_time: date, value })) } } });
    const { result } = mergeChunked([c(0, [['2026-01-01', 1], ['2026-01-02', 2]]), c(2, [['2026-01-02', 2], ['2026-01-03', 3]])], () => 'sum');
    expect(result.views.series!.map((x) => x.date)).toEqual(['2026-01-01', '2026-01-02', '2026-01-03']);
    expect(result.views.total).toBeUndefined();
  });
});

describe('mergeChunked breakdowns and nulls', () => {
  const bd = (v: number) => [{ dimensions: { media_product_type: 'REEL' }, value: v }];
  it('keeps per-chunk breakdowns for non-sum metrics', () => {
    const { result, warnings } = mergeChunked([
      { since: 0, until: 86400, result: { reach: { breakdown: bd(1) } } },
      { since: 172800, until: 259200, result: { reach: { breakdown: bd(2) } } },
    ], () => 'unique');
    expect(result.reach.chunks).toEqual([
      { since: '1970-01-01', until: '1970-01-02', breakdown: bd(1) },
      { since: '1970-01-03', until: '1970-01-04', breakdown: bd(2) },
    ]);
    expect(warnings.join(' ')).toMatch(/not summed/);
  });
  it('sums breakdowns with same dimensions for sum metrics', () => {
    const { result } = mergeChunked([
      { since: 0, until: 1, result: { likes: { breakdown: bd(1) } } },
      { since: 2, until: 3, result: { likes: { breakdown: bd(2) } } },
    ], () => 'sum');
    expect(result.likes.breakdown).toEqual(bd(3));
  });
  it('null does not wipe a sum', () => {
    const m = (v: number | null) => ({ since: 0, until: 1, result: { x: { total: v } } });
    expect(mergeChunked([m(10), m(null), m(5)], () => 'sum').result.x.total).toBe(15);
    expect(mergeChunked([m(null), m(null)], () => 'sum').result.x.total).toBeNull();
  });
});

describe('non-numeric breakdown values', () => {
  it("maps 'n/a' to null", () => {
    const r = normalizeInsights([{ name: 'x', period: 'day', total_value: { value: 1, breakdowns: [
      { dimension_keys: ['k'], results: [{ dimension_values: ['a'], value: 'n/a' }] }] } }]);
    expect(r.x.breakdown![0].value).toBeNull();
  });
  it('sum merge ignores NaN and still sums the rest', () => {
    const bd = (v: number) => [{ dimensions: { k: 'a' }, value: v }];
    const { result } = mergeChunked([
      { since: 0, until: 1, result: { x: { breakdown: bd(NaN) } } },
      { since: 2, until: 3, result: { x: { breakdown: bd(4) } } },
      { since: 4, until: 5, result: { x: { breakdown: bd(6) } } },
    ], () => 'sum');
    expect(result.x.breakdown).toEqual(bd(10));
  });
});

describe('normalizeAdsRow extras', () => {
  it('keeps frequency_value and asset dims as strings', () => {
    const r = normalizeAdsRow({ frequency_value: '1', image_asset: '123', place_page_id: '9', comscore_market: '5' });
    expect(r).toEqual({ frequency_value: '1', image_asset: '123', place_page_id: '9', comscore_market: '5' });
  });
  it('non-numeric action value -> null, empty list -> {}', () => {
    const r = normalizeAdsRow({ actions: [{ action_type: 'a', value: 'x' }], conversions: [] });
    expect(r).toEqual({ actions: { a: null }, conversions: {} });
  });
});

describe('normalizeAdsRow', () => {
  it('converts numbers and action lists', () => {
    const r = normalizeAdsRow({
      spend: '12.50', campaign_id: '123', date_start: '2026-01-01', account_currency: 'GBP',
      campaign_name: '2024', actions: [{ action_type: 'purchase', value: '3', '7d_click': '2' }],
      purchase_roas: [{ action_type: 'omni_purchase', value: '2.1' }],
    });
    expect(r).toEqual({
      spend: 12.5, campaign_id: '123', date_start: '2026-01-01', account_currency: 'GBP', campaign_name: '2024',
      actions: { purchase: 3, 'purchase:7d_click': 2 },
      purchase_roas: { omni_purchase: 2.1 },
    });
  });
  it('keeps breakdown dimensions as strings', () => {
    const r = normalizeAdsRow({ publisher_platform: 'facebook', age: '25-34', impressions: '100' });
    expect(r).toEqual({ publisher_platform: 'facebook', age: '25-34', impressions: 100 });
  });
});
