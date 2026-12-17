// A consumer of both entry points. tests/consumer/run.ts copies this file to .mts, .cts or .ts and type-checks it
// on each TypeScript version, module mode and set of runtime types, with strict, exactOptionalPropertyTypes and
// noUncheckedIndexedAccess on. It is type-checked only, never run.
import {
  type Account,
  AlsoAskedClient,
  APIConnectionError,
  APIError,
  type ClientOptions,
  Environment,
  isAlsoAskedError,
  Language,
  RateLimitError,
  Region,
  type Result,
  type Search,
  type SearchOptions,
  SearchOutcomeUnknownError,
  SearchStatus,
  ServerError,
  ValidationError,
  verifyWebhook,
  type WebhookEvent,
  type WebhookRequest,
  WebhookVerificationError,
} from 'alsoasked';
import { sampleWebhookBody, signWebhookForTesting } from 'alsoasked/testing';

declare const client: AlsoAskedClient;
declare const request: Request;
declare const caught: unknown;
declare const latitude: number;
declare const timeout: number;

// Every optional input passed as undefined, which the SDK treats exactly as absent.
const options: ClientOptions = {
  environment: undefined,
  baseUrl: undefined,
  requestTimeout: undefined,
  maxRetries: undefined,
  maxRetryWait: undefined,
  httpClient: undefined,
  fetch: undefined,
  logger: undefined,
  userAgentSuffix: undefined,
};
const searchOptions: SearchOptions = {
  language: undefined,
  region: undefined,
  depth: undefined,
  fresh: undefined,
  notifyWebhooks: undefined,
  coordinates: undefined,
  idempotencyKey: undefined,
};
export const fromOptions: AlsoAskedClient = new AlsoAskedClient('aa-sandbox-example', options);
export const fromEnv: AlsoAskedClient = AlsoAskedClient.fromEnv(undefined);
export const withFetch: AlsoAskedClient = new AlsoAskedClient('aa-sandbox-example', {
  httpClient: fetch,
  environment: Environment.SANDBOX,
});
export const withFetchAlias: AlsoAskedClient = new AlsoAskedClient('aa-sandbox-example', {
  fetch,
  logger: (message) => {
    void message;
  },
});
// A custom wrapper with no runtime-specific properties fits the SDK's own fetch signature.
const customFetch = (url: string, init?: RequestInit): Promise<Response> => fetch(url, init);
export const withCustomFetch: AlsoAskedClient = new AlsoAskedClient('aa-sandbox-example', {
  httpClient: customFetch,
});
export const withBrowserOptOut: AlsoAskedClient = new AlsoAskedClient('aa-sandbox-example', {
  dangerouslyAllowBrowser: true,
});
// @ts-expect-error close() was removed from the client.
export const noClose: unknown = client.close();

export const calls: readonly Promise<unknown>[] = [
  client.getAccount(undefined),
  client.getAccount({
    signal: undefined,
    requestTimeout: undefined,
    maxRetries: undefined,
    maxRetryWait: undefined,
  }),
  client.listSearches({
    page: undefined,
    count: undefined,
    signal: undefined,
    requestTimeout: undefined,
    maxRetries: undefined,
    maxRetryWait: undefined,
  }),
  client.getSearch('abc', {
    signal: AbortSignal.timeout(timeout),
    requestTimeout: timeout,
    maxRetries: 0,
    maxRetryWait: 0,
  }),
  client.deleteSearch('abc', undefined),
  client.performSearch('one term', {
    ...searchOptions,
    waitTimeout: undefined,
    signal: undefined,
    requestTimeout: undefined,
    maxRetries: undefined,
    maxRetryWait: undefined,
  }),
  client.performSearch(['a', 'b'], {
    language: Language.ZH_CN,
    region: Region.GB,
    depth: 2,
    coordinates: { latitude, longitude: 0 },
    idempotencyKey: client.newIdempotencyKey(),
  }),
  client.performSearch('raw codes', {
    language: 'iw',
    region: 'us',
    requestTimeout: timeout,
    maxRetries: 1,
    maxRetryWait: timeout,
  }),
  client.startSearch('a', {
    ...searchOptions,
    signal: undefined,
    requestTimeout: undefined,
    maxRetries: undefined,
    maxRetryWait: undefined,
  }),
  client.waitForSearch('abc', {
    waitTimeout: undefined,
    signal: undefined,
    requestTimeout: undefined,
    maxRetries: undefined,
    maxRetryWait: undefined,
  }),
  verifyWebhook(new Uint8Array(), { 'x-alsoasked-signature': 'a' }, 'key'),
  verifyWebhook(request, 'key', { maxBodyBytes: undefined }),
  verifyWebhook(request, 'key'),
  signWebhookForTesting(sampleWebhookBody(), 'key', undefined),
];

// The platform's Request fits the structural request type.
export const webhookRequest: WebhookRequest = request;

export async function walk(): Promise<number> {
  let count = 0;
  for await (const summary of client.iterateSearches({
    page: undefined,
    count: undefined,
    requestTimeout: undefined,
    maxRetries: undefined,
    maxRetryWait: undefined,
  })) {
    if (!summary.deleted) {
      count += summary.terms.length;
    }
  }
  return count;
}

export function describe(search: Search, account: Account, event: WebhookEvent): string {
  const first: Result | undefined = search.queries[0]?.results[0];
  const questions: string[] = [];
  for (const result of search.resultsDepthFirst()) {
    questions.push(result.question);
  }
  let status: string = search.status ?? 'deleted';
  if (search.status === SearchStatus.SUCCESS) {
    status = 'done';
  }
  return [
    first?.question ?? '',
    String(search.isComplete),
    String(account.credits),
    String(account.meta.rateLimit?.remaining),
    event.environment ?? 'v1',
    status,
    ...questions,
  ].join(',');
}

// instanceof narrows to each class, through its static Symbol.hasInstance.
export function classify(error: unknown): string {
  if (error instanceof RateLimitError) {
    const wait: number | undefined = error.retryAfter;
    const page: number | undefined = error.page;
    return `rate limited ${String(wait)} ${String(page)} ${error.statusCode}`;
  }
  if (error instanceof ValidationError) {
    return error.fieldErrors.map((fieldError) => fieldError.field ?? '').join(',');
  }
  if (error instanceof ServerError || error instanceof APIError) {
    return `${error.statusCode} ${error.type ?? 'untyped'} ${error.requestIds.join(',')}`;
  }
  if (error instanceof SearchOutcomeUnknownError) {
    return `${error.idempotencyKey} ${error.retryBefore.toISOString()} ${error.searchInputs.terms.join(',')}`;
  }
  if (error instanceof APIConnectionError) {
    return `${error.attempts} ${String(error.cause)}`;
  }
  if (error instanceof WebhookVerificationError) {
    return error.reason;
  }
  if (isAlsoAskedError(error)) {
    return `${error.message} ${String(error.retryable)} ${error.requestId ?? ''}`;
  }
  return 'other';
}

export const classified: string = classify(caught);

// The checks above are real: these misuses must fail to type-check.
// @ts-expect-error A string body isn't a web request body.
export const notARequest: WebhookRequest = { headers: request.headers, body: 'text' };
// @ts-expect-error maxRetries is a number.
export const wrongOption: ClientOptions = { maxRetries: 'two' };
// @ts-expect-error verifyWebhook's raw form takes bytes, not a parsed object.
export const parsedBody: Promise<WebhookEvent> = verifyWebhook({ status: 'success' }, {}, 'key');
