/**
 * Table settings a managed server needs from us. Self-run servers take the first from their own
 * configuration, which a managed service does not let us write.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:clickhouse:ttl-reconciler");

/**
 * How often a part may be rewritten only to drop its expired rows. The server's own default is
 * four hours: each such merge rewrites whole parts, and an incremental backup stores them again.
 */
export const TTL_MERGE_EVERY_SECONDS = 86_400;

/**
 * How many ended deletes and updates each table remembers. A move away from the server repeats the
 * ones since the switch, and copies a table in full where some are forgotten. ClickHouse's own
 * default is 100; a managed service was seen to keep 10.
 */
export const FINISHED_MUTATIONS_KEPT = 1_000;

interface TableSetting {
  readonly assignment: string;
  /** What else has to hold for a table that takes the setting. */
  readonly where: string;
}

const SETTINGS: readonly TableSetting[] = [
  {
    assignment: `merge_with_ttl_timeout = ${TTL_MERGE_EVERY_SECONDS}`,
    where: "position(engine_full, ' TTL ') > 0",
  },
  { assignment: `finished_mutations_to_keep = ${FINISHED_MUTATIONS_KEPT}`, where: "1" },
];

/** Sets each one on the tables that say otherwise; returns the tables it changed. */
export async function setManagedTableSettings({
  client,
  database,
}: {
  client: Pick<ClickHouseClient, "query" | "command">;
  database: string;
}): Promise<string[]> {
  const changed = new Set<string>();
  for (const { assignment, where } of SETTINGS) {
    const result = await client.query({
      query: `SELECT name FROM system.tables
        WHERE database = {database:String} AND engine LIKE '%MergeTree' AND ${where}
          AND NOT match(engine_full, {setting:String})
        ORDER BY name`,
      query_params: { database, setting: `${assignment}(,|$)` },
      format: "JSONEachRow",
    });
    for (const { name } of await result.json<{ name: string }>()) {
      // No ON CLUSTER: a managed server's database is Replicated and takes DDL to every replica.
      await client.command({
        query: `ALTER TABLE \`${database}\`.\`${name}\` MODIFY SETTING ${assignment}`,
      });
      changed.add(name);
    }
  }
  if (changed.size > 0) {
    logger.info({ tables: changed.size }, "Set the table settings of a managed ClickHouse");
  }
  return [...changed];
}
