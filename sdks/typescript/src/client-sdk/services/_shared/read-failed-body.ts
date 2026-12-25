/**
 * The body of a failed response: parsed JSON when it parses, the raw text otherwise.
 * Read once, because a body consumed by a failed `json()` cannot be read again and
 * the second read would throw past the caller's error handling.
 */
export async function readFailedBody(response: Response): Promise<unknown> {
  const rawBody = await response.text();
  try {
    return JSON.parse(rawBody);
  } catch {
    return rawBody;
  }
}
