/** The slice of a fetch `Response` that says whether the platform refused the request. */
export interface ResponseStatus {
  ok?: boolean;
  status?: number;
}

/**
 * Whether an openapi-fetch result is a failure. A non-2xx with no body (a bare 403) comes back with
 * `error` undefined, or "" without a Content-Length, so the response decides and not `error` alone.
 */
export function isFailedResponse({
  error,
  response,
}: {
  error: unknown;
  response?: ResponseStatus;
}): boolean {
  return Boolean(error) || response?.ok === false || (response?.status ?? 0) >= 400;
}
