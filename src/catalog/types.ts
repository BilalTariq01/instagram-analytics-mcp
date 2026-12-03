export type MetricObject = 'ig_user' | 'ig_media' | 'page' | 'post' | 'video' | 'ads';
export type IgMediaKind = 'FEED' | 'REELS' | 'STORY' | 'CAROUSEL_ALBUM';

export interface MetricDef {
  name: string;
  object: MetricObject;
  description: string;
  status: 'current' | 'unverified' | 'deprecated';
  removedOn?: string;
  replacement?: string;
  mediaKinds?: IgMediaKind[];
  periods?: string[];
  metricTypes?: ('time_series' | 'total_value')[];
  breakdowns?: string[];
  aggregation?: 'sum' | 'unique' | 'snapshot';
  requires?: { timeframe?: boolean; sharedToFacebook?: boolean };
  paidOrganic?: 'organic' | 'paid' | 'total' | 'split';
}

export interface BreakdownDef {
  name: string;
  object: MetricObject;
  values?: string[];
  status: MetricDef['status'];
  replacement?: string;
  removedOn?: string;
}

/** Families of removed metrics the research lists with a wildcard (e.g. `page_consumptions*`). */
export interface RemovedPattern {
  object: MetricObject;
  pattern: RegExp;
  removedOn: string;
  replacement?: string;
}
