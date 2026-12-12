/**
 * Reads a suite sends side by side, a few at a time: well under the restricted identity's
 * `max_concurrent_queries_for_user`, so a comparison never trips the cap it does not test.
 */
export const LWQL_TEST_READ_CONCURRENCY = 4;

/**
 * Runs `run` over `items` with at most `limit` in flight; results keep the items' order. After
 * the first failure no new item starts, and it rejects with that failure once the lanes settle.
 */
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
  let failure: { error: unknown } | undefined;
  let next = 0;
  const lane = async (): Promise<void> => {
    while (failure === undefined && next < items.length) {
      const index = next++;
      try {
        results[index] = await run(items[index] as T);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  if (failure !== undefined) throw failure.error;
  return results;
}

/**
 * Starts PostgreSQL and ClickHouse at once and keeps each one that started before raising the
 * first failure, so the suite's teardown still stops whichever server did start.
 */
export async function startSideBySide<Postgres, ClickHouse>({
  postgres,
  clickhouse,
  keepPostgres,
  keepClickHouse,
}: {
  postgres: Promise<Postgres>;
  clickhouse: Promise<ClickHouse>;
  keepPostgres: (started: Postgres) => void;
  keepClickHouse: (started: ClickHouse) => void;
}): Promise<void> {
  const [postgresStart, clickhouseStart] = await Promise.allSettled([postgres, clickhouse]);
  if (postgresStart.status === "fulfilled") keepPostgres(postgresStart.value);
  if (clickhouseStart.status === "fulfilled") keepClickHouse(clickhouseStart.value);
  const failedStart = [postgresStart, clickhouseStart].find(
    (started): started is PromiseRejectedResult => started.status === "rejected",
  );
  if (failedStart) throw failedStart.reason;
}
