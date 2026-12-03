import { describe, expect, it } from 'vitest';
import { FB_BREAKDOWNS } from '../../src/catalog/facebook.js';
import { MetaApiError } from '../../src/core/errors.js';
import {
  allMetrics, defaultIgMediaMetrics, defaultPageMetrics, defaultPostMetrics, lookupMetric, planIgUserCalls, validateMetrics,
} from '../../src/catalog/validate.js';
import type { MetricObject } from '../../src/catalog/types.js';

const OBJECTS: MetricObject[] = ['ig_user', 'ig_media', 'page', 'post', 'video'];

function thrown(fn: () => unknown): MetaApiError {
  try { fn(); } catch (e) { return e as MetaApiError; }
  throw new Error('did not throw');
}

describe('lookupMetric', () => {
  it('trims and lowercases', () => {
    expect(lookupMetric('ig_user', ' Views ')?.name).toBe('views');
    expect(lookupMetric('page', 'PAGE_MEDIA_VIEW')?.name).toBe('page_media_view');
  });
});

describe('validateMetrics', () => {
  it('rejects removed page metric with date and replacement', () => {
    const e = thrown(() => validateMetrics('page', ['page_impressions']));
    expect(e.category).toBe('VALIDATION');
    expect(e.message).toContain('2025-11-15');
    expect(e.message).toContain('page_media_view');
  });
  it('rejects removed media metric naming replacement', () => {
    expect(thrown(() => validateMetrics('ig_media', ['plays'], { mediaKind: 'REELS' })).message).toContain('views');
  });
  it('says no direct replacement when none', () => {
    expect(thrown(() => validateMetrics('page', ['page_engaged_users'])).message).toMatch(/2024-03-14.*no direct replacement/);
  });
  it('rejects wildcard families', () => {
    expect(thrown(() => validateMetrics('page', ['page_consumptions_unique'])).message).toContain('2024-03-14');
  });
  it('rejects metric not available for media kind', () => {
    expect(thrown(() => validateMetrics('ig_media', ['navigation'], { mediaKind: 'REELS' })).message).toMatch(/not available for REELS/);
  });
  it('warns on unverified', () => {
    const r = validateMetrics('ig_user', ['follower_count']);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/unverified/);
  });
  it('unknown metric throws unless allowUnknown', () => {
    expect(thrown(() => validateMetrics('page', ['brand_new_metric'])).message).toMatch(/Unknown metric/);
    const hint = (thrown(() => validateMetrics('page', ['brand_new_metric'])) as any).hint;
    expect(hint).toContain('meta_list_metrics');
    expect(hint).toContain('allow_unknown_metrics');
    const r = validateMetrics('page', ['brand_new_metric'], { allowUnknown: true });
    expect(r.metrics).toEqual(['brand_new_metric']);
    expect(r.warnings).toHaveLength(1);
  });
  it('normalizes and dedupes', () => {
    expect(validateMetrics('ig_user', [' Views ', 'views', 'REACH']).metrics).toEqual(['views', 'reach']);
  });
  it('warns for carousel', () => {
    const r = validateMetrics('ig_media', ['views', 'likes'], { mediaKind: 'CAROUSEL_ALBUM' });
    expect(r.warnings.join()).toMatch(/carousel insights unverified/);
  });
  it('checks period', () => {
    expect(thrown(() => validateMetrics('page', ['page_follows'], { period: 'week' })).message).toMatch(/period/);
  });
});

describe('planIgUserCalls', () => {
  it('splits by breakdown support and demographics', () => {
    const { calls, warnings } = planIgUserCalls(['reach', 'replies', 'follower_demographics'], { breakdown: 'media_product_type' });
    expect(calls).toHaveLength(3);
    expect(calls[0]).toMatchObject({ metrics: ['reach'], breakdown: 'media_product_type', metricType: 'total_value', period: 'day' });
    expect(calls[1]).toMatchObject({ metrics: ['replies'] });
    expect(calls[1].breakdown).toBeUndefined();
    expect(calls[2]).toMatchObject({ metrics: ['follower_demographics'], period: 'lifetime', timeframe: 'this_month', breakdown: 'country', metricType: 'total_value' });
    expect(warnings.join()).toContain('replies');
  });
  it('rejects bad timeframe', () => {
    expect(thrown(() => planIgUserCalls(['follower_demographics'], { timeframe: 'last_30_days' })).message).toContain('this_week|this_month');
  });
  it('switches non time_series metrics with a warning', () => {
    const { calls, warnings } = planIgUserCalls(['reach', 'views'], { metricType: 'time_series' });
    expect(calls.map((c) => [c.metrics, c.metricType])).toEqual([[['reach'], 'time_series'], [['views'], 'total_value']]);
    expect(warnings.join()).toContain('views');
  });
});

describe('defaults', () => {
  it('story and reels defaults', () => {
    const s = defaultIgMediaMetrics('STORY');
    expect(s).toContain('navigation');
    expect(s).not.toContain('likes');
    const r = defaultIgMediaMetrics('REELS');
    expect(r).toContain('ig_reels_avg_watch_time');
    expect(r).not.toContain('crossposted_views');
    expect(r).not.toContain('facebook_views');
  });
  it('page/post defaults are valid current metrics', () => {
    expect(() => validateMetrics('page', defaultPageMetrics())).not.toThrow();
    expect(() => validateMetrics('post', defaultPostMetrics())).not.toThrow();
    for (const k of ['FEED', 'REELS', 'STORY'] as const) {
      expect(() => validateMetrics('ig_media', defaultIgMediaMetrics(k), { mediaKind: k })).not.toThrow();
    }
  });
});

describe('catalog integrity', () => {
  it('deprecated entries have removedOn; no duplicate object+name', () => {
    const seen = new Set<string>();
    for (const o of OBJECTS) {
      for (const m of allMetrics(o)) {
        if (m.status === 'deprecated') expect(m.removedOn, `${o}.${m.name}`).toBeTruthy();
        const key = `${m.object}:${m.name}`;
        expect(seen.has(key), key).toBe(false);
        seen.add(key);
        expect(m.object).toBe(o);
        expect(m.name).toBe(m.name.toLowerCase());
      }
    }
  });
});

describe('fix round 1', () => {
  it('plans online_followers as its own lifetime call', () => {
    const { calls } = planIgUserCalls(['reach', 'online_followers'], {});
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ metrics: ['reach'], period: 'day', metricType: 'total_value' });
    expect(calls[1]).toMatchObject({ metrics: ['online_followers'], period: 'lifetime' });
  });
  it('plans follower_count as time_series with warning when total_value requested', () => {
    const { calls, warnings } = planIgUserCalls(['reach', 'follower_count'], { metricType: 'total_value' });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ metrics: ['follower_count'], period: 'day', metricType: 'time_series' });
    expect(warnings.join()).toContain('follower_count');
  });
  it('samples paidOrganic and aggregation', () => {
    const g = (o: MetricObject, n: string) => lookupMetric(o, n)!;
    expect(g('post', 'post_video_complete_views_paid_unique').paidOrganic).toBe('paid');
    expect(g('post', 'post_video_complete_views_organic_unique').paidOrganic).toBe('organic');
    expect(g('page', 'page_media_view')).toMatchObject({ paidOrganic: 'split', aggregation: 'sum' });
    expect(g('ig_user', 'reach').aggregation).toBe('unique');
    expect(g('page', 'page_daily_follows_unique').aggregation).toBe('sum');
    expect(g('ig_user', 'follower_demographics').aggregation).toBe('snapshot');
    expect(g('ig_media', 'total_views').paidOrganic).toBe('total');
  });
  it('warns when demographics breakdown is substituted', () => {
    const { warnings } = planIgUserCalls(['follower_demographics'], { breakdown: 'media_product_type' });
    expect(warnings.join()).toMatch(/follower_demographics.*country/);
  });
  it('warns when breakdown forces total_value', () => {
    const { warnings } = planIgUserCalls(['reach'], { breakdown: 'media_product_type', metricType: 'time_series' });
    expect(warnings.join()).toMatch(/time_series/);
  });
  it('warns when timeframe is ignored', () => {
    expect(planIgUserCalls(['reach'], { timeframe: 'this_week' }).warnings.join()).toMatch(/timeframe.*ignored/);
  });
  it('unverified removal date message', () => {
    const m = thrown(() => validateMetrics('ig_user', ['reached_audience_demographics'])).message;
    expect(m).toContain('date unverified');
    expect(m).not.toContain('on unknown');
    expect(m).toContain('engaged_audience_demographics');
  });
  it('post_impressions_fan_paid* has no replacement', () => {
    expect(thrown(() => validateMetrics('post', ['post_impressions_fan_paid_unique'])).message).toMatch(/no direct replacement/);
  });
  it('is_from_* breakdowns cover post', () => {
    for (const n of ['is_from_ads', 'is_from_followers']) {
      expect(FB_BREAKDOWNS.some((b) => b.name === n && b.object === 'post')).toBe(true);
    }
  });
  it('warns on sharedToFacebook metrics', () => {
    expect(validateMetrics('ig_media', ['facebook_views'], { mediaKind: 'FEED' }).warnings.join()).toContain('not shared to Facebook');
  });
});
