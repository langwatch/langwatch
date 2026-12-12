/**
 * Reads a suite sends side by side, a few at a time: well under the restricted identity's
 * `max_concurrent_queries_for_user`, so a comparison never trips the cap it does not test.
 */
export const LWQL_TEST_READ_CONCURRENCY = 4;

/** Runs `run` over `items` with at most `limit` in flight; results keep the items' order. */
export async function mapConcurrently<T, R>({
  items,
  run,
  limit = LWQL_TEST_READ_CONCURRENCY,
}: {
  items: readonly T[];
  run: (item: T) => Promise<R>;
  limit?: number;
}): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}