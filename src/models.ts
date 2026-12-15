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

/**
 * One question in the results tree.
 *
 * @public
 */
export interface Result {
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
  resultsDepthFirst(): IterableIterator<Result>;
}

/**
 * The results of one term.
 *
 * @public
 */
export interface Query {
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
  readonly isSuccess: boolean;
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
  resultsDepthFirst(): IterableIterator<Result>;
}

/**
 * A search, as `getSearch`, `performSearch`, `startSearch` and `waitForSearch` return it.
 *
 * @public
 */
export interface Search {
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
  readonly meta: ResponseMeta | null;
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
  readonly isComplete: boolean;
  /**
   * Whether the search was deleted.
   *
   * @example
   * ```ts
   * if (search.isDeleted) {
   *   console.log(`${search.id} was deleted`);
   * }
   * ```
   */
  readonly isDeleted: boolean;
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
  resultsDepthFirst(): IterableIterator<Result>;
}

/**
 * A search history item. The API reference calls this schema `Search`.
 *
 * @public
 */
export interface SearchSummary {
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
  /**
   * Whether the search was deleted.
   *
   * @example
   * ```ts
   * for await (const summary of client.iterateSearches()) {
   *   if (summary.isDeleted) {
   *     console.log(`${summary.id} was deleted`);
   *   }
   * }
   * ```
   */
  readonly isDeleted: boolean;
}

/**
 * One page of the search history.
 *
 * @public
 */
export interface SearchPage {
  /** The page's searches, newest first. */
  readonly results: readonly SearchSummary[];
  /** The number of searches in the history. */
  readonly total: number;
  /** The page number. */
  readonly page: number;
  /** Metadata of the response. */
  readonly meta: ResponseMeta;
}

/**
 * The account the API key belongs to.
 *
 * @public
 */
export interface Account {
  /** The account ID. */
  readonly id: string;
  /** The account's name. */
  readonly name: string;
  /** The account's email address. */
  readonly email: string;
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
  readonly meta: ResponseMeta;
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
export interface WebhookEvent {
  /** The event ID, the same on every retry of a delivery; `null` for a v1 body. */
  readonly eventId: string | null;
  /** The body's format, derived from whether it has an `event_id`. */
  readonly format: WebhookFormat;
  /** The signed body's `event_type`, or `null` for a v1 body; branch on `search.status` instead. */
  readonly type: WebhookEventType | null;
  /** The signed body's `environment`, or `null` for a v1 body; ignore events from the other environment. */
  readonly environment: Environment | null;
  /** The search, the same type `getSearch` returns, with `meta` set to `null`. */
  readonly search: Search;
}
