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
    if (idempotencyKeys.length === 0) return new Map();
    const { rows } = await this.client.query({
      tenantId,
      table: EVENT_LOG_TABLE,
      kind: "read",
      // ID_BOUND_SKIP: the first event of a key can be of any age.
      sql:
        `SELECT IdempotencyKey AS idempotencyKey, groupUniqArray(EventOccurredAt) AS occurredAts ` +
        `FROM ${EVENT_LOG_TABLE} WHERE TenantId = {tenantId:String} ` +
        "AND AggregateType = {aggregateType:String} AND AggregateId IN {aggregateIds:Array(String)} " +
        "AND IdempotencyKey IN {idempotencyKeys:Array(String)} GROUP BY IdempotencyKey",
      params: {
        tenantId,
        aggregateType,
        aggregateIds: [...aggregateIds],
        idempotencyKeys: [...idempotencyKeys],
      },
    });
    return new Map(
      keyRowsSchema
        .parse(rows)
        .map(({ idempotencyKey, occurredAts }) => [idempotencyKey, occurredAts.map(Number)]),
    );
  }
}
