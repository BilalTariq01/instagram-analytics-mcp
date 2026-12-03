import { describe, it, expect } from 'vitest';
import { parseUsageHeaders } from '../../src/core/rate-limit.js';

describe('parseUsageHeaders', () => {
  it('reads business use case usage', () => {
    const u = parseUsageHeaders({
      'x-business-use-case-usage':
        '{"1":[{"type":"pages","call_count":85,"total_cputime":10,"total_time":20,"estimated_time_to_regain_access":7}]}',
    });
    expect(u.maxPct).toBe(85);
    expect(u.regainMinutes).toBe(7);
  });
  it('reads app usage, case-insensitive', () => {
    const u = parseUsageHeaders({ 'X-App-Usage': '{"call_count":12,"total_time":3,"total_cputime":2}' });
    expect(u.maxPct).toBe(12);
    expect(u.regainMinutes).toBeUndefined();
  });
  it('reads ad account usage and insights throttle', () => {
    const u = parseUsageHeaders({
      'x-ad-account-usage': '{"acc_id_util_pct":40}',
      'x-fb-ads-insights-throttle': '{"app_id_util_pct":55,"acc_id_util_pct":10}',
    });
    expect(u.maxPct).toBe(55);
  });
  it('malformed JSON -> 0, no throw', () => {
    const u = parseUsageHeaders({ 'x-app-usage': '{nope' });
    expect(u.maxPct).toBe(0);
  });
});
