import type { Budget } from './budget.js';
import type { GraphClient, GraphRequest } from './graph-client.js';
import type { UsageInfo } from './rate-limit.js';

export interface PageResult<T> {
  items: T[];
  nextCursor?: string;
  truncated: boolean;
  usage: UsageInfo;
}

interface Page<T> {
  data?: T[];
  paging?: { next?: string; cursors?: { after?: string } };
}

const MAX_PAGE = 100;

export async function paginate<T>(
  client: GraphClient,
  first: GraphRequest,
  opts: { limit: number; budget: Budget },
): Promise<PageResult<T>> {
  const cap = Math.min(opts.limit, opts.budget.maxItems);
  const items: T[] = [];
  const pageSize = () => Math.max(1, Math.min(MAX_PAGE, cap - items.length));
  let res = await client.request<Page<T>>({ ...first, params: { ...first.params, limit: pageSize() } });
  for (;;) {
    items.push(...(res.body.data ?? []));
    if (items.length > cap) {
      // Meta ignored the limit: a cursor would skip the trimmed items, so give none.
      items.length = cap;
      return { items, truncated: true, usage: res.usage };
    }
    const next = res.body.paging?.next;
    if (!next) return { items, truncated: false, usage: res.usage };
    if (items.length >= cap || opts.budget.expired()) {
      return { items, nextCursor: res.body.paging?.cursors?.after, truncated: true, usage: res.usage };
    }
    const url = new URL(next);
    url.searchParams.set('limit', String(pageSize()));
    res = await client.requestUrl<Page<T>>(url.toString(), first.token);
  }
}
