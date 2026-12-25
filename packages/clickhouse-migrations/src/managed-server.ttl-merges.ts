/**
 * How often a managed server may rewrite a part only to drop its expired rows. Self-run servers
 * take this from their own configuration, which a managed service does not let us write.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:clickhouse:ttl-reconciler");

/**
 * One day, where the server's own default is four hours: each such merge rewrites whole parts, and
 * an incremental backup then stores them again.
 */
export const TTL_MERGE_EVERY_SECONDS = 86_400;

const SETTING = `merge_with_ttl_timeout = ${TTL_MERGE_EVERY_SECONDS}`;

/** Sets it on each table that has a TTL and says otherwise; returns the tables it changed. */
export async function spaceTtlMerges({
  client,
  database,
}: {
  client: Pick<ClickHouseClient, "query" | "command">;
  database: string;
}): Promise<string[]> {
  const result = await client.query({
    query: `SELECT name FROM system.tables
      WHERE database = {database:String} AND engine LIKE '%MergeTree'
        AND position(engine_full, ' TTL ') > 0
        AND NOT match(engine_full, {setting:String})
      ORDER BY name`,
    query_params: { database, setting: `${SETTING}(,|$)` },
    format: "JSONEachRow",
  });
  const tables = (await result.json<{ name: string }>()).map(({ name }) => name);
  for (const table of tables) {
    // No ON CLUSTER: a managed server's database is Replicated and takes its DDL to every replica.
    await client.command({
      query: `ALTER TABLE \`${database}\`.\`${table}\` MODIFY SETTING ${SETTING}`,
    });
  }
  if (tables.length > 0) {
    logger.info(
      { tables: tables.length, everySeconds: TTL_MERGE_EVERY_SECONDS },
      "Spaced out the merges that only drop expired rows on a managed ClickHouse",
    );
  }
  return tables;
}
