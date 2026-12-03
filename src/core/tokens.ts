import { createBudget } from './budget.js';
import { MetaApiError } from './errors.js';
import type { GraphClient } from './graph-client.js';
import { paginate } from './paginate.js';

export interface PageSummary {
  id: string;
  name: string;
  category?: string;
  tasks?: string[];
  instagram?: { id: string; username?: string; name?: string };
}

interface RawPage {
  id: string;
  name: string;
  category?: string;
  tasks?: string[];
  access_token?: string;
  instagram_business_account?: { id: string; username?: string; name?: string };
}

/** Only these categories mean "try the next way to get a Page token"; anything else is rethrown at once. */
const FALL_THROUGH = new Set(['PERMISSION', 'NOT_FOUND', 'VALIDATION']);

function rethrowUnlessFallThrough(e: unknown): void {
  if (!(e instanceof MetaApiError) || !FALL_THROUGH.has(e.category)) throw e;
}

const FIELDS = 'id,name,category,tasks,access_token,instagram_business_account{id,username,name}';

export class PageTokenResolver {
  private tokens = new Map<string, string>();
  private pages?: PageSummary[];
  private inflight?: Promise<PageSummary[]>;

  constructor(
    private client: GraphClient,
    private userToken: string,
    private apiVersion: string,
    /** Shared redaction list (ToolContext.secrets): fetched Page tokens are added to it. */
    private secrets: string[] = [],
  ) {}

  private remember(pageId: string, token: string): void {
    this.tokens.set(pageId, token);
    if (!this.secrets.includes(token)) this.secrets.push(token);
  }

  listPages(): Promise<PageSummary[]> {
    if (this.pages) return Promise.resolve(this.pages);
    this.inflight ??= this.load().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  /**
   * A Page token has no /me/accounts (Meta: #100 nonexisting field). Then /me is the Page itself;
   * a Page node has a category, a User node does not. Returns null when /me is not a Page.
   */
  private async loadSelfPage(): Promise<RawPage[] | null> {
    try {
      const me = await this.client.request<RawPage>({
        path: '/me',
        token: this.userToken,
        params: { fields: 'id,name,category,instagram_business_account{id,username,name}' },
        apiVersion: this.apiVersion,
      });
      return me.body.id && me.body.category !== undefined ? [{ ...me.body, access_token: this.userToken }] : null;
    } catch {
      return null;
    }
  }

  private async load(): Promise<PageSummary[]> {
    // A >1000-page truncation is accepted: getPageToken falls back to GET /{id}.
    let items: RawPage[];
    try {
      const res = await paginate<RawPage>(
        this.client,
        { path: '/me/accounts', token: this.userToken, params: { fields: FIELDS }, apiVersion: this.apiVersion },
        { limit: 1000, budget: createBudget(45000, 1000) },
      );
      items = res.items;
    } catch (e) {
      const self = e instanceof MetaApiError && e.category === 'VALIDATION' ? await this.loadSelfPage() : null;
      if (!self) throw e;
      items = self;
    }
    const pages = items.map((raw) => {
      if (raw.access_token) this.remember(raw.id, raw.access_token);
      const p: PageSummary = { id: raw.id, name: raw.name };
      if (raw.category !== undefined) p.category = raw.category;
      if (raw.tasks !== undefined) p.tasks = raw.tasks;
      const ig = raw.instagram_business_account;
      if (ig) {
        p.instagram = { id: ig.id };
        if (ig.username !== undefined) p.instagram.username = ig.username;
        if (ig.name !== undefined) p.instagram.name = ig.name;
      }
      return p;
    });
    this.pages = pages;
    return pages;
  }

  async getPageToken(pageId: string): Promise<string> {
    if (!this.tokens.has(pageId)) {
      try {
        await this.listPages();
      } catch (e) {
        rethrowUnlessFallThrough(e);
      }
    }
    const cached = this.tokens.get(pageId);
    if (cached) return cached;

    try {
      const r = await this.client.request<{ access_token?: string }>({
        path: `/${pageId}`,
        token: this.userToken,
        params: { fields: 'access_token' },
        apiVersion: this.apiVersion,
      });
      if (r.body.access_token) {
        this.remember(pageId, r.body.access_token);
        return r.body.access_token;
      }
    } catch (e) {
      rethrowUnlessFallThrough(e);
    }
    try {
      const me = await this.client.request<{ id?: string }>({
        path: '/me',
        token: this.userToken,
        params: { fields: 'id' },
        apiVersion: this.apiVersion,
      });
      if (me.body.id === pageId) return this.userToken;
    } catch (e) {
      rethrowUnlessFallThrough(e);
    }
    throw new MetaApiError({
      category: 'PERMISSION',
      message: `No access token available for page ${pageId}.`,
      hint: 'Ensure the token has pages_show_list and pages_read_engagement and that the user has a role on this Page.',
    });
  }
}
