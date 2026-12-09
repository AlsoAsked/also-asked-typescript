import type {
  Environment,
  PlanType,
  QueryStatus,
  SearchStatus,
  WebhookEventType,
  WebhookFormat,
} from '../enums.ts';
import type { Language, Region } from '../locales.ts';
import type {
  Account,
  Coordinates,
  Query,
  ResponseMeta,
  Result,
  Search,
  SearchPage,
  SearchSummary,
  WebhookEvent,
} from '../models.ts';

const COMPLETE_STATUSES: ReadonlySet<string> = new Set(['success', 'no_results', 'error']);
const RUNNING_STATUSES: ReadonlySet<string> = new Set([
  'queueing',
  'pending',
  'running',
  'fetching',
]);

/** The fields every decoded search shares, as the decoder reads them from the wire. */
export interface SearchFields {
  readonly id: string;
  readonly language: Language | null;
  readonly region: Region | null;
  readonly coordinates: Coordinates | null;
  readonly status: SearchStatus | null;
  readonly deleted: boolean;
  readonly depth: number | null;
  readonly cached: boolean | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly cachedAt: Date | null;
}

/** A question of the results tree. */
export class ResultModel implements Result {
  readonly question: string;
  readonly position: readonly number[];
  readonly answerExcerpt: string | null;
  readonly answerHref: string | null;
  readonly answerPageTitle: string | null;
  readonly aiOverview: boolean;
  readonly aiOverviewHrefs: readonly string[];
  readonly aiOverviewPageTitles: readonly string[];
  readonly results: readonly Result[];

  constructor(fields: Omit<Result, 'resultsDepthFirst'>) {
    this.question = fields.question;
    this.position = fields.position;
    this.answerExcerpt = fields.answerExcerpt;
    this.answerHref = fields.answerHref;
    this.answerPageTitle = fields.answerPageTitle;
    this.aiOverview = fields.aiOverview;
    this.aiOverviewHrefs = fields.aiOverviewHrefs;
    this.aiOverviewPageTitles = fields.aiOverviewPageTitles;
    this.results = fields.results;
  }

  *resultsDepthFirst(): IterableIterator<Result> {
    yield* descendants(this.results);
  }
}

function* descendants(results: readonly Result[]): IterableIterator<Result> {
  for (const result of results) {
    yield result;
    yield* result.resultsDepthFirst();
  }
}

/** The results of one term. */
export class QueryModel implements Query {
  readonly term: string;
  readonly status: QueryStatus;
  readonly languageFallback: boolean | null;
  readonly regionFallback: boolean | null;
  readonly results: readonly Result[];

  constructor(fields: Omit<Query, 'isSuccess' | 'resultsDepthFirst'>) {
    this.term = fields.term;
    this.status = fields.status;
    this.languageFallback = fields.languageFallback;
    this.regionFallback = fields.regionFallback;
    this.results = fields.results;
  }

  get isSuccess(): boolean {
    return this.status === 'success';
  }

  *resultsDepthFirst(): IterableIterator<Result> {
    yield* descendants(this.results);
  }
}

function defineMeta(target: object, meta: ResponseMeta | null): void {
  // Metadata is excluded from equality and from JSON, so it is not enumerable.
  Object.defineProperty(target, 'meta', { value: meta, enumerable: false });
}

/** A search, with its queries. */
export class SearchModel implements Search {
  readonly id: string;
  readonly language: Language | null;
  readonly region: Region | null;
  readonly coordinates: Coordinates | null;
  readonly status: SearchStatus | null;
  readonly deleted: boolean;
  readonly depth: number | null;
  readonly cached: boolean | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly cachedAt: Date | null;
  readonly queries: readonly Query[];
  declare readonly meta: ResponseMeta | null;
  readonly #queriesPresent: boolean;

  constructor(
    fields: SearchFields,
    queries: readonly Query[],
    queriesPresent: boolean,
    meta: ResponseMeta | null,
  ) {
    this.id = fields.id;
    this.language = fields.language;
    this.region = fields.region;
    this.coordinates = fields.coordinates;
    this.status = fields.status;
    this.deleted = fields.deleted;
    this.depth = fields.depth;
    this.cached = fields.cached;
    this.createdAt = fields.createdAt;
    this.updatedAt = fields.updatedAt;
    this.cachedAt = fields.cachedAt;
    this.queries = queries;
    this.#queriesPresent = queriesPresent;
    defineMeta(this, meta);
  }

  get isComplete(): boolean {
    if (this.status !== null && COMPLETE_STATUSES.has(this.status)) {
      return true;
    }
    if (this.status !== null && RUNNING_STATUSES.has(this.status)) {
      return false;
    }
    return this.#queriesPresent;
  }

  get isDeleted(): boolean {
    return this.deleted;
  }

  /** Returns a copy with other metadata. */
  withMeta(meta: ResponseMeta | null): SearchModel {
    return new SearchModel(this, this.queries, this.#queriesPresent, meta);
  }

  *resultsDepthFirst(): IterableIterator<Result> {
    for (const query of this.queries) {
      yield* query.resultsDepthFirst();
    }
  }
}

/** A search history item. */
export class SearchSummaryModel implements SearchSummary {
  readonly id: string;
  readonly language: Language | null;
  readonly region: Region | null;
  readonly coordinates: Coordinates | null;
  readonly status: SearchStatus | null;
  readonly deleted: boolean;
  readonly depth: number | null;
  readonly cached: boolean | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly cachedAt: Date | null;
  readonly terms: readonly string[];

  constructor(fields: SearchFields, terms: readonly string[]) {
    this.id = fields.id;
    this.language = fields.language;
    this.region = fields.region;
    this.coordinates = fields.coordinates;
    this.status = fields.status;
    this.deleted = fields.deleted;
    this.depth = fields.depth;
    this.cached = fields.cached;
    this.createdAt = fields.createdAt;
    this.updatedAt = fields.updatedAt;
    this.cachedAt = fields.cachedAt;
    this.terms = terms;
  }

  get isDeleted(): boolean {
    return this.deleted;
  }
}

/** One page of the search history. */
export class SearchPageModel implements SearchPage {
  readonly results: readonly SearchSummary[];
  readonly total: number;
  readonly page: number;
  declare readonly meta: ResponseMeta;

  constructor(results: readonly SearchSummary[], total: number, page: number, meta: ResponseMeta) {
    this.results = results;
    this.total = total;
    this.page = page;
    defineMeta(this, meta);
  }
}

/** The account the API key belongs to; its string and JSON forms leave out the name and email. */
export class AccountModel implements Account {
  readonly id: string;
  readonly planType: PlanType;
  readonly credits: number;
  readonly planCredits: number;
  readonly payAsYouGoCredits: number;
  readonly creditsResetAt: Date;
  readonly registeredAt: Date;
  declare readonly meta: ResponseMeta;
  readonly #name: string;
  readonly #email: string;

  constructor(
    fields: Omit<Account, 'meta' | 'name' | 'email'> & { name: string; email: string },
    meta: ResponseMeta,
  ) {
    this.id = fields.id;
    this.planType = fields.planType;
    this.credits = fields.credits;
    this.planCredits = fields.planCredits;
    this.payAsYouGoCredits = fields.payAsYouGoCredits;
    this.creditsResetAt = fields.creditsResetAt;
    this.registeredAt = fields.registeredAt;
    this.#name = fields.name;
    this.#email = fields.email;
    defineMeta(this, meta);
  }

  get name(): string {
    return this.#name;
  }

  get email(): string {
    return this.#email;
  }
}

/** A verified webhook event. */
export class WebhookEventModel implements WebhookEvent {
  readonly eventId: string | null;
  readonly format: WebhookFormat;
  readonly type: WebhookEventType | null;
  readonly environment: Environment | null;
  readonly search: Search;

  constructor(fields: WebhookEvent) {
    this.eventId = fields.eventId;
    this.format = fields.format;
    this.type = fields.type;
    this.environment = fields.environment;
    this.search = fields.search;
  }
}
