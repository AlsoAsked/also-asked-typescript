import type {
  Environment,
  PlanType,
  QueryStatus,
  SearchStatus,
  WebhookEventType,
  WebhookFormat,
} from './enums.ts';
import type { Language, Region } from './locales.ts';

/**
 * A point used to localise a search.
 *
 * @public
 */
export interface Coordinates {
  /** Latitude in decimal degrees. */
  readonly latitude: number;
  /** Longitude in decimal degrees. */
  readonly longitude: number;
}

/**
 * The rate limit from the `X-RateLimit-*` headers.
 *
 * @public
 */
export interface RateLimit {
  /** Requests allowed in the window. */
  readonly limit: number;
  /** Requests left in the window. */
  readonly remaining: number;
  /** When the window ends; not a retry time. */
  readonly resetAt: Date;
}

/**
 * Metadata from the response headers of the call that returned an object.
 *
 * @public
 */
export interface ResponseMeta {
  /** The response's `X-Request-Id`, when it had one. */
  readonly requestId?: string;
  /** The last response's `CF-Ray` header, or an error response's Cloudflare JSON `ray_id`, when it had one. */
  readonly rayId?: string;
  /** The account's credits from `X-AlsoAsked-Credits`, when the response had it. */
  readonly credits?: number;
  /** The rate limit from the `X-RateLimit-*` headers, when the response had all three. */
  readonly rateLimit?: RateLimit;
  /** The idempotency key sent with the search, on searches. */
  readonly idempotencyKey?: string;
  /** Whether the server replayed an earlier search for the idempotency key, on searches. */
  readonly replayed: boolean;
}

const COMPLETE_STATUSES: ReadonlySet<string> = new Set(['success', 'no_results', 'error']);
const RUNNING_STATUSES: ReadonlySet<string> = new Set([
  'queueing',
  'pending',
  'running',
  'fetching',
]);
const QUERIES_PRESENT = new WeakMap<Search, boolean>();
const ACCOUNT_DETAILS = new WeakMap<Account, { readonly name: string; readonly email: string }>();

function defineMeta(target: object, meta: ResponseMeta | null): void {
  // Metadata is excluded from equality and from JSON, so it is not enumerable.
  Object.defineProperty(target, 'meta', { value: meta, enumerable: false });
}

function* descendants(results: readonly Result[]): IterableIterator<Result> {
  for (const result of results) {
    yield result;
    yield* result.resultsDepthFirst();
  }
}

/**
 * One question in the results tree.
 *
 * @public
 */
export class Result {
  /** The question. */
  readonly question: string;
  /** The question's position in the tree, from the root. */
  readonly position: readonly number[];
  /** The answer's excerpt, or `null` when there is none. */
  readonly answerExcerpt: string | null;
  /** The answer's link, or `null` when there is none. */
  readonly answerHref: string | null;
  /** The title of the answer's page, or `null` when there is none. */
  readonly answerPageTitle: string | null;
  /** Whether the answer came from an AI overview. */
  readonly aiOverview: boolean;
  /** The AI overview's links. */
  readonly aiOverviewHrefs: readonly string[];
  /** The titles of the AI overview's pages. */
  readonly aiOverviewPageTitles: readonly string[];
  /** The child questions. */
  readonly results: readonly Result[];

  /** @internal */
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

  /**
   * Yields this question's children and their descendants, depth first (pre-order).
   *
   * @returns The descendants, parents before children.
   *
   * @example
   * ```ts
   * for (const descendant of result.resultsDepthFirst()) {
   *   console.log(descendant.question);
   * }
   * ```
   */
  *resultsDepthFirst(): IterableIterator<Result> {
    yield* descendants(this.results);
  }
}

/**
 * The results of one term.
 *
 * @public
 */
export class Query {
  /**
   * The term as the server stored it, with whitespace and invisible characters removed from the start and end;
   * match queries to terms by this field, not by position.
   */
  readonly term: string;
  /** The term's status, one of {@link (QueryStatus:variable)}'s values or a newer raw string. */
  readonly status: QueryStatus;
  /** Whether the server fell back to another language, or `null` when unknown. */
  readonly languageFallback: boolean | null;
  /** Whether the server fell back to another region, or `null` when unknown. */
  readonly regionFallback: boolean | null;
  /**
   * The term's questions. Only `status` and `isSuccess` say why the list is empty; a successful term can still
   * have none.
   */
  readonly results: readonly Result[];

  /** @internal */
  constructor(fields: Omit<Query, 'isSuccess' | 'resultsDepthFirst'>) {
    this.term = fields.term;
    this.status = fields.status;
    this.languageFallback = fields.languageFallback;
    this.regionFallback = fields.regionFallback;
    this.results = fields.results;
  }

  /**
   * Whether `status` is `success`.
   *
   * @example
   * ```ts
   * if (!query.isSuccess) {
   *   console.log(`${query.term}: ${query.status}`);
   * }
   * ```
   */
  get isSuccess(): boolean {
    return this.status === 'success';
  }

  /**
   * Yields every question of the term, depth first (pre-order).
   *
   * @returns The questions, parents before children.
   *
   * @example
   * ```ts
   * for (const result of query.resultsDepthFirst()) {
   *   console.log(result.question);
   * }
   * ```
   */
  *resultsDepthFirst(): IterableIterator<Result> {
    yield* descendants(this.results);
  }
}

/**
 * A search, as `getSearch`, `performSearch`, `startSearch` and `waitForSearch` return it.
 *
 * @public
 */
export class Search {
  /** The search ID. */
  readonly id: string;
  /** The language code, or `null` on a deleted search. */
  readonly language: Language | null;
  /** The region code, or `null` on a deleted search. */
  readonly region: Region | null;
  /** The coordinates, set only when the search had both a latitude and a longitude. */
  readonly coordinates: Coordinates | null;
  /** The search status, or `null` on a deleted search. */
  readonly status: SearchStatus | null;
  /** Whether the search was deleted. */
  readonly deleted: boolean;
  /** The depth, or `null` on a deleted search. */
  readonly depth: number | null;
  /** Whether the results came from stored results, or `null` when unknown. */
  readonly cached: boolean | null;
  /** When the search was created. */
  readonly createdAt: Date;
  /** When the search last changed; on a deleted search, when it was deleted. */
  readonly updatedAt: Date;
  /** When the stored results were made, or `null`. */
  readonly cachedAt: Date | null;
  /** One query per term; empty until the search is complete, and on a deleted search. */
  readonly queries: readonly Query[];
  /** Metadata of the last response, or `null` on a search parsed from a webhook. */
  declare readonly meta: ResponseMeta | null;

  /** @internal */
  constructor(
    fields: Omit<Search, 'queries' | 'meta' | 'isComplete' | 'resultsDepthFirst'>,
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
    defineMeta(this, meta);
    QUERIES_PRESENT.set(this, queriesPresent);
  }

  /**
   * Whether the search is complete: `success`, `no_results` or `error`.
   *
   * @example
   * ```ts
   * if (search.isComplete) {
   *   console.log(search.queries.length);
   * }
   * ```
   */
  get isComplete(): boolean {
    if (this.status !== null && COMPLETE_STATUSES.has(this.status)) {
      return true;
    }
    if (this.status !== null && RUNNING_STATUSES.has(this.status)) {
      return false;
    }
    return QUERIES_PRESENT.get(this) ?? false;
  }

  /**
   * Yields every question of every query, depth first (pre-order).
   *
   * @returns The questions, parents before children.
   *
   * @example
   * ```ts
   * for (const result of search.resultsDepthFirst()) {
   *   console.log(result.question);
   * }
   * ```
   */
  *resultsDepthFirst(): IterableIterator<Result> {
    for (const query of this.queries) {
      yield* query.resultsDepthFirst();
    }
  }
}

/** Returns a copy of a search with other metadata. Internal to the decoder and wait loop. */
export function withSearchMeta(search: Search, meta: ResponseMeta | null): Search {
  return new Search(search, search.queries, QUERIES_PRESENT.get(search) ?? false, meta);
}

/**
 * A search history item. The API reference calls this schema `Search`.
 *
 * @public
 */
export class SearchSummary {
  /** The search ID. */
  readonly id: string;
  /** The language code, or `null` on a deleted search. */
  readonly language: Language | null;
  /** The region code, or `null` on a deleted search. */
  readonly region: Region | null;
  /** The coordinates, set only when the search had both a latitude and a longitude. */
  readonly coordinates: Coordinates | null;
  /** The search status, or `null` on a deleted search. */
  readonly status: SearchStatus | null;
  /** Whether the search was deleted. */
  readonly deleted: boolean;
  /** The depth, or `null` on a deleted search. */
  readonly depth: number | null;
  /** Whether the results came from stored results, or `null` when unknown. */
  readonly cached: boolean | null;
  /** When the search was created. */
  readonly createdAt: Date;
  /** When the search last changed; on a deleted search, when it was deleted. */
  readonly updatedAt: Date;
  /** When the stored results were made, or `null`. */
  readonly cachedAt: Date | null;
  /** The search's terms. */
  readonly terms: readonly string[];

  /** @internal */
  constructor(fields: Omit<SearchSummary, 'terms'>, terms: readonly string[]) {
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
}

/**
 * One page of the search history.
 *
 * @public
 */
export class SearchPage {
  /** The page's searches, newest first. */
  readonly results: readonly SearchSummary[];
  /** The number of searches in the history. */
  readonly total: number;
  /** The page number. */
  readonly page: number;
  /** Metadata of the response. */
  declare readonly meta: ResponseMeta;

  /** @internal */
  constructor(results: readonly SearchSummary[], total: number, page: number, meta: ResponseMeta) {
    this.results = results;
    this.total = total;
    this.page = page;
    defineMeta(this, meta);
  }
}

/**
 * The account the API key belongs to.
 *
 * @public
 */
export class Account {
  /** The account ID. */
  readonly id: string;
  /** The account's plan. */
  readonly planType: PlanType;
  /** The spendable total: `planCredits` plus `payAsYouGoCredits`. */
  readonly credits: number;
  /** The plan's credits (wire name `web_credits`). */
  readonly planCredits: number;
  /** The pay-as-you-go credits (wire name `api_credits`). */
  readonly payAsYouGoCredits: number;
  /** When the plan's credits reset. */
  readonly creditsResetAt: Date;
  /** When the account was registered. */
  readonly registeredAt: Date;
  /** Metadata of the response. */
  declare readonly meta: ResponseMeta;

  /** @internal */
  constructor(
    fields: Omit<Account, 'meta' | 'name' | 'email'> & {
      readonly name: string;
      readonly email: string;
    },
    meta: ResponseMeta,
  ) {
    this.id = fields.id;
    this.planType = fields.planType;
    this.credits = fields.credits;
    this.planCredits = fields.planCredits;
    this.payAsYouGoCredits = fields.payAsYouGoCredits;
    this.creditsResetAt = fields.creditsResetAt;
    this.registeredAt = fields.registeredAt;
    ACCOUNT_DETAILS.set(this, { name: fields.name, email: fields.email });
    defineMeta(this, meta);
  }

  /** The account's name. */
  get name(): string {
    return ACCOUNT_DETAILS.get(this)?.name ?? '';
  }

  /** The account's email address. */
  get email(): string {
    return ACCOUNT_DETAILS.get(this)?.email ?? '';
  }
}

/**
 * One rejected input of a `ValidationError`.
 *
 * @public
 */
export interface FieldError {
  /** The wire field name, or `null` for an error that isn't about one field. */
  readonly field: string | null;
  /** The server's message. */
  readonly message: string;
}

/**
 * A verified webhook event.
 *
 * @public
 */
export class WebhookEvent {
  /** The event ID, the same on every retry of a delivery. */
  readonly eventId: string;
  /** The body's format, always `v1.1`. */
  readonly format: WebhookFormat;
  /** The signed body's `event_type`, or `null` when absent; branch on `search.status` instead. */
  readonly type: WebhookEventType | null;
  /** The signed body's `environment`, or `null` when absent; ignore events from the other environment. */
  readonly environment: Environment | null;
  /** The search, the same type `getSearch` returns, with `meta` set to `null`. */
  readonly search: Search;

  /** @internal */
  constructor(
    eventId: string,
    format: WebhookFormat,
    type: WebhookEventType | null,
    environment: Environment | null,
    search: Search,
  ) {
    this.eventId = eventId;
    this.format = format;
    this.type = type;
    this.environment = environment;
    this.search = search;
  }
}
