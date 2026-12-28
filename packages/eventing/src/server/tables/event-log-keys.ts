import { ID_INDEX_RAISE_PARAM_BYTES, idIndexRaiseParamBytes } from "@langwatch/clickhouse-client";
import { z } from "zod";

import type { EventLogRetentionClient } from "./event-log-retention.ts";
import { EVENT_TABLES } from "./event-table-declarations.ts";

const EVENT_LOG_TABLE = EVENT_TABLES[0].table;

const keyRowsSchema = z.array(
  z.object({
    idempotencyKey: z.string(),
    occurredAts: z.array(z.union([z.string(), z.number()])),
  }),
);

/** The values in lists that each fit one query parameter: ClickHouse refuses a longer field. */
function listsOfOneParameter(values: readonly string[]): string[][] {
  const lists: string[][] = [];
  let bytes = Infinity;
  for (const value of new Set(values)) {
    const size = idIndexRaiseParamBytes(value);
    if (bytes + size > ID_INDEX_RAISE_PARAM_BYTES) {
      lists.push([]);
      bytes = 0;
    }
    lists.at(-1)?.push(value);
    bytes += size;
  }
  return lists;
}

/**
 * Which idempotency keys the event log already holds, without reading a payload: the table is
 * sorted by them. For a command that must not add its event to a live projection a second time.
 */
export class EventLogKeys {
  static create(options: { client: Pick<EventLogRetentionClient, "query"> }): EventLogKeys {
    return new EventLogKeys(options.client);
  }

  private constructor(private readonly client: Pick<EventLogRetentionClient, "query">) {}

  /** Per key that is there, when its stored events occurred, in milliseconds. */
  async findOccurredAts({
    tenantId,
    aggregateType,
    aggregateIds,
    idempotencyKeys,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: readonly string[];
    idempotencyKeys: readonly string[];
  }): Promise<Map<string, number[]>> {
    const found = new Map<string, number[]>();
    for (const keys of listsOfOneParameter(idempotencyKeys)) {
      for (const ids of listsOfOneParameter(aggregateIds)) {
        const rows = await this.readKeys({
          tenantId,
          aggregateType,
          aggregateIds: ids,
          idempotencyKeys: keys,
        });
        for (const { idempotencyKey, occurredAts } of rows) {
          const times = occurredAts.map(Number);
          found.set(idempotencyKey, [...(found.get(idempotencyKey) ?? []), ...times]);
        }
      }
    }
    return found;
  }

  private async readKeys(params: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: string[];
    idempotencyKeys: string[];
  }): Promise<z.infer<typeof keyRowsSchema>> {
    const { rows } = await this.client.query({
      tenantId: params.tenantId,
      table: EVENT_LOG_TABLE,
      kind: "read",
      // ID_BOUND_SKIP: the first event of a key can be of any age.
      sql:
        `SELECT IdempotencyKey AS idempotencyKey, groupUniqArray(EventOccurredAt) AS occurredAts ` +
        `FROM ${EVENT_LOG_TABLE} WHERE TenantId = {tenantId:String} ` +
        "AND AggregateType = {aggregateType:String} AND AggregateId IN {aggregateIds:Array(String)} " +
        "AND IdempotencyKey IN {idempotencyKeys:Array(String)} GROUP BY IdempotencyKey",
      params,
    });
    return keyRowsSchema.parse(rows);
  }
}
