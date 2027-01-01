import { parseOrigin } from "@langwatch/api/rest";

/**
 * Whether a report came from the app's own pages: Origin, else Referer, against the session URL,
 * else `Sec-Fetch-Site`. Order and reasons: modules/rum/adrs/001-rum-package-boundary.md.
 */
export function isFromAppPages({
  origin,
  referer,
  fetchSite,
  appBaseUrl,
}: Readonly<{
  origin: string | undefined;
  referer: string | undefined;
  fetchSite: string | undefined;
  appBaseUrl: string | undefined;
}>): boolean {
  const expected = parseOrigin(appBaseUrl);
  if (expected === null) return false;

  const named = parseOrigin(origin) ?? parseOrigin(referer);
  if (named !== null) return named === expected;

  if (fetchSite !== undefined) return fetchSite === "same-origin";

  return expected.startsWith("http:");
}
