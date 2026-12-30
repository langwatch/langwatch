/**
 * One monitor resource's platform address: the app's `publicBaseUrl`, the
 * project's slug, and the path the caller already resolved. Mirrors
 * `suite-platform-url.rules.ts` — the REST declaration has no request-scoped builder.
 */
export function monitorPlatformUrl({
  publicBaseUrl,
  projectSlug,
  path,
}: {
  publicBaseUrl: string;
  projectSlug: string;
  path: string;
}): string {
  const base = publicBaseUrl.replace(/\/+$/, "");

  return `${base}/${projectSlug}${path}`;
}

/**
 * Where a person opens the monitor. One with a query has a page of its own, with its results and
 * Edit; the drawer cannot show a query, so it opens only the ones without.
 */
export function monitorPath({ id, query }: { id: string; query?: string | null }): string {
  const encoded = encodeURIComponent(id);

  return query
    ? `/online-evaluations/${encoded}`
    : `/online-evaluations?drawer.open=onlineEvaluation&drawer.monitorId=${encoded}`;
}
