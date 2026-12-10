// One branch per error class (CONTRACT.md: Errors), most specific first, plus a default branch, printing the
// request ID, Ray ID and whether the same call can safely be sent again.
// snippet:start handle_errors op.performSearch helper.isAlsoAskedError
import {
  AlsoAskedClient,
  APIConnectionError,
  APIError,
  APITimeoutError,
  AuthenticationError,
  BadRequestError,
  ConfigurationError,
  IdempotencyKeyMismatchError,
  InsufficientCreditsError,
  InsufficientPlanError,
  InvalidArgumentError,
  isAlsoAskedError,
  MethodNotAllowedError,
  NotFoundError,
  RateLimitError,
  SearchDeletedError,
  SearchOutcomeUnknownError,
  SearchWaitTimeoutError,
  ServerError,
  UnexpectedResponseError,
  UnknownEndpointError,
  ValidationError,
  WebhookBodyTooLargeError,
  WebhookMalformedBodyError,
  WebhookVerificationError,
} from 'alsoasked';

function explain(error: unknown): string {
  if (error instanceof AuthenticationError) {
    return 'Check ALSOASKED_API_KEY.';
  }
  if (error instanceof InsufficientPlanError) {
    return 'The plan has no API access.';
  }
  if (error instanceof InsufficientCreditsError) {
    return 'Not enough credits.';
  }
  if (error instanceof BadRequestError) {
    return 'The request body was not valid JSON.';
  }
  if (error instanceof NotFoundError) {
    return 'The search is not in the search history.';
  }
  if (error instanceof UnknownEndpointError) {
    return 'Check the base URL ends with /v1.1.';
  }
  if (error instanceof MethodNotAllowedError) {
    return `Allowed: ${error.allow ?? 'unknown'}.`;
  }
  if (error instanceof ValidationError) {
    return error.fieldErrors
      .map((fieldError) => `${fieldError.field}: ${fieldError.message}`)
      .join('; ');
  }
  if (error instanceof IdempotencyKeyMismatchError) {
    return 'The key was used for another search.';
  }
  if (error instanceof RateLimitError) {
    return `Retry after ${error.retryAfter ?? 0} ms.`;
  }
  if (error instanceof ServerError) {
    return 'Server error; no search was charged.';
  }
  if (error instanceof APIError) {
    return `HTTP ${error.statusCode} (${error.type ?? 'untyped'}).`;
  }
  if (error instanceof UnexpectedResponseError) {
    return `Unexpected HTTP ${error.statusCode}.`;
  }
  if (error instanceof APITimeoutError) {
    return 'Timed out.';
  }
  if (error instanceof APIConnectionError) {
    return 'No response.';
  }
  if (error instanceof SearchOutcomeUnknownError) {
    return `Resend with idempotencyKey ${error.idempotencyKey} before ${error.retryBefore.toISOString()}.`;
  }
  if (error instanceof SearchWaitTimeoutError) {
    return `Still running: wait for ${error.searchId ?? '?'}.`;
  }
  if (error instanceof SearchDeletedError) {
    return 'The search was deleted.';
  }
  if (error instanceof WebhookVerificationError) {
    return `Webhook refused: ${error.reason}.`;
  }
  if (error instanceof WebhookMalformedBodyError) {
    return 'Authentic webhook body that cannot be used.';
  }
  if (error instanceof WebhookBodyTooLargeError) {
    return `Webhook body over ${error.maxBodyBytes} bytes.`;
  }
  if (error instanceof InvalidArgumentError) {
    return `Invalid argument ${error.argument}.`;
  }
  if (error instanceof ConfigurationError) {
    return 'Check the client configuration.';
  }
  return 'An error this SDK version does not know.';
}

try {
  const search = await AlsoAskedClient.fromEnv().performSearch(['how to grow broad beans', '']);
  console.log(`Search ${search.id} is ${search.status}`);
} catch (error) {
  if (!isAlsoAskedError(error)) {
    throw error;
  }
  console.log(explain(error));
  console.log(
    `requestId=${error.requestId ?? '-'} rayId=${error.rayId ?? '-'} retryable=${error.retryable}`,
  );
}
// snippet:end
