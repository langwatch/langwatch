/**
 * How a stored row's days and setting read in SQL, for the count and the repair alike.
 * Spec: modules/data-retention/specs/stored-retention-count.feature
 */
import { ID_INDEX_KEPT_FOREVER_DAYS } from "@langwatch/clickhouse-client";
import type { EventLogRetention } from "@langwatch/eventing/server";

import { EVENT_LOG_RETENTION_CLASSIFICATION } from "../../rules/event-log-retention.rules.ts";
import { isIdIndex } from "../../rules/stored-retention-count.rules.ts";

/** A row's days, 0 for one kept forever: an id index marks that with its highest value. */
export function storedDaysSql({ table }: { table: string }): string {
  return isIdIndex(table)
    ? `if(_retention_days = ${ID_INDEX_KEPT_FOREVER_DAYS}, 0, _retention_days)`
    : "_retention_days";
}

/** Which setting a row follows, or '' where the whole table follows one. */
export function storedClassSql({
  table,
  eventLogRetention,
}: {
  table: string;
  eventLogRetention: Pick<
    EventLogRetention,
    "tables" | "idIndexTable" | "retentionClassSql" | "idIndexRetentionClassSql"
  >;
}): string {
  if (!eventLogRetention.tables.includes(table)) return "''";
  // The event log mixes kinds of row in one table, so eventing names each row's own.
  const classSql =
    table === eventLogRetention.idIndexTable
      ? eventLogRetention.idIndexRetentionClassSql()
      : eventLogRetention.retentionClassSql();
  return `replaceOne(${classSql}, '${EVENT_LOG_RETENTION_CLASSIFICATION.indefiniteClass}', 'forever')`;
}
