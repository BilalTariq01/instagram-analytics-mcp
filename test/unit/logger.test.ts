import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../src/core/logger.js';

const saved = process.env.DEBUG;
afterEach(() => {
  if (saved === undefined) delete process.env.DEBUG;
  else process.env.DEBUG = saved;
  vi.restoreAllMocks();
});

describe('logger', () => {
  it('reads DEBUG on each call, not at import', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    delete process.env.DEBUG;
    logger.debug('hidden');
    expect(spy).not.toHaveBeenCalled();
    process.env.DEBUG = 'social-analytics-mcp';
    logger.debug('shown');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0][0])).toContain('DEBUG: shown');
  });
});
