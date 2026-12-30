import { z } from "zod";

import { ValidationError } from "../../services/errorHandling.ts";
import type { EventLogRetentionClient } from "./event-log-retention.ts";
import { EVENT_TABLES } from "./event-table-declarations.ts";

const EVENT_LOG_TABLE = EVENT_TABLES[0].table;
const EVENT_LOG_ID_INDEX_TABLE = EVENT_TABLES[1].table;
/** The most aggregate ids one erase statement names. */
export const EVENT_LOG_ERASURE_MAX_AGGREGATES = 1000;
/** The most event ids one erase statement names: they travel as one query parameter. */
const EVENT_IDS_PER_ERASE = 1000;
const OF_AGGREGATES =
  "TenantId = {tenantId:String} AND AggregateType = {aggregateType:String} " +
  "AND AggregateId IN {aggregateIds:Array(String)}";

interface EventLogMutations {
  mutations: readonly {
    tenantId: string;
    table: string;
    change: string;
    where: string;
    params: Record<string, string | readonly string[]>;
  }[];
}

/** What an erase runs on: the routed client, which sends each delete once and waits for it. */
export interface EventLogErasureClient extends EventLogRetentionClient {
  mutate(input: EventLogMutations): Promise<void>;
  /** Sends deletes of rows stored just now, without looking for earlier ones or waiting. */
  sendMutations(input: EventLogMutations): Promise<void>;
}

const eventCountRowsSchema = z.array(
  z.object({ aggregateId: z.string(), total: z.union([z.string(), z.number()]) }),
);

/**
 * Erases the stored events of named aggregates on one tenant for a GDPR request (ADR-217); other
 * aggregate types stay. Returns once the delete is done, or throws that it still runs: called
 * again, it waits for that delete. Spec: modules/trace/specs/trace-removal.feature
 */
export class EventLogErasure {
  static create(options: { client: EventLogErasureClient }): EventLogErasure {
    return new EventLogErasure(options.client);
  }

  /** The tables an erase touches, so a caller lists their mutations without naming them. */
  readonly tables: readonly string[] = [EVENT_LOG_TABLE, EVENT_LOG_ID_INDEX_TABLE];

  private constructor(private readonly client: EventLogErasureClient) {}

  /**
   * Deletes every event of these `aggregateType` aggregates on `tenantId`; answers the tables.
   * `isJustStored` sends the delete whatever was sent before, and does not wait for it.
   */
  async eraseAggregates({
    tenantId,
    aggregateType,
    aggregateIds,
    isJustStored = false,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: readonly string[];
    isJustStored?: boolean;
  }): Promise<string[]> {
    if (aggregateIds.length === 0) return [];
    assertErasable({ tenantId, aggregateType, aggregateIds });
    const tables = await this.heldTables({ tenantId });
    const mutations = tables.map((table) => ({
      tenantId,
      table,
      change: "DELETE",
      where: OF_AGGREGATES,
      params: { tenantId, aggregateType, aggregateIds: [...aggregateIds] },
    }));
    await (isJustStored
      ? this.client.sendMutations({ mutations })
      : this.client.mutate({ mutations }));
    return tables;
  }

  /**
   * Per aggregate that still has any, its stored events and id index rows: what an erase left or
   * missed. The index counts too, since its delete can fail alone.
   */
  async countEvents({
    tenantId,
    aggregateType,
    aggregateIds,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: readonly string[];
  }): Promise<Map<string, number>> {
    if (aggregateIds.length === 0) return new Map();
    assertErasable({ tenantId, aggregateType, aggregateIds });
    const tables = await this.heldTables({ tenantId });
    const totals = new Map<string, number>();
    for (const table of tables) {
      const { rows } = await this.client.query({
        tenantId,
        table,
        kind: "read",
        // ID_BOUND_SKIP: a row left behind can be of any age.
        sql:
          `SELECT AggregateId AS aggregateId, count() AS total FROM ${table} ` +
          `WHERE ${OF_AGGREGATES} GROUP BY AggregateId`,
        params: { tenantId, aggregateType, aggregateIds: [...aggregateIds] },
      });
      for (const { aggregateId, total } of eventCountRowsSchema.parse(rows)) {
        totals.set(aggregateId, (totals.get(aggregateId) ?? 0) + Number(total));
      }
    }
    return totals;
  }

  /**
   * Deletes only the events of these aggregates whose payload names one of `traceIds` at
   * `traceIdPath` (JSON keys from the payload root); the aggregates' other events stay. The id
   * index keeps its rows: it holds no payload, and its time bounds stay a valid superset.
   */
  async eraseEventsOfTraces({
    tenantId,
    aggregateType,
    aggregateIds,
    traceIdPath,
    traceIds,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: readonly string[];
    traceIdPath: readonly string[];
    traceIds: readonly string[];
  }): Promise<string[]> {
    if (aggregateIds.length === 0 || traceIds.length === 0) return [];
    assertErasable({ tenantId, aggregateType, aggregateIds });
    if (traceIdPath.length === 0 || traceIdPath.some((key) => key.length === 0)) {
      throw new ValidationError({
        reason: "An event-log trace erase names the payload path of its trace id",
        field: "traceIdPath",
      });
    }
    const pathParams = Object.fromEntries(traceIdPath.map((key, i) => [`path${i}`, key]));
    const pathArgs = traceIdPath.map((_, i) => `{path${i}:String}`).join(", ");
    await this.client.mutate({
      mutations: [
        {
          tenantId,
          table: EVENT_LOG_TABLE,
          change: "DELETE",
          where: `${OF_AGGREGATES} AND JSONExtractString(EventPayload, ${pathArgs}) IN {traceIds:Array(String)}`,
          params: {
            tenantId,
            aggregateType,
            aggregateIds: [...aggregateIds],
            traceIds: [...traceIds],
            ...pathParams,
          },
        },
      ],
    });
    return [EVENT_LOG_TABLE];
  }

  /** Deletes only these aggregates' events with one of `eventIds`; the id index keeps its rows. */
  async eraseEvents({
    tenantId,
    aggregateType,
    aggregateIds,
    eventIds,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: readonly string[];
    eventIds: readonly string[];
  }): Promise<string[]> {
    if (aggregateIds.length === 0 || eventIds.length === 0) return [];
    assertErasable({ tenantId, aggregateType, aggregateIds });
    const ordered = eventIds.toSorted();
    const statements = Math.ceil(ordered.length / EVENT_IDS_PER_ERASE);
    await this.client.mutate({
      mutations: Array.from({ length: statements }, (_, i) => ({
        tenantId,
        table: EVENT_LOG_TABLE,
        change: "DELETE",
        where: `${OF_AGGREGATES} AND EventId IN {eventIds:Array(String)}`,
        params: {
          tenantId,
          aggregateType,
          aggregateIds: [...aggregateIds],
          eventIds: ordered.slice(i * EVENT_IDS_PER_ERASE, (i + 1) * EVENT_IDS_PER_ERASE),
        },
      })),
    });
    return [EVENT_LOG_TABLE];
  }

  /** The event log, and its id index where the routed server holds one. */
  private async heldTables({ tenantId }: { tenantId: string }): Promise<string[]> {
    const { rows } = await this.client.query({
      tenantId,
      table: "system.tables",
      kind: "read",
      sql: "SELECT name FROM system.tables WHERE database = currentDatabase() AND name = {table:String}",
      params: { table: EVENT_LOG_ID_INDEX_TABLE },
      // System.tables carries no tenant column: this asks what the routed server holds.
      SKIP_TENANT_CHECK: true,
    });
    return rows.length > 0 ? [EVENT_LOG_TABLE, EVENT_LOG_ID_INDEX_TABLE] : [EVENT_LOG_TABLE];
  }
}

/** Every erase names its tenant and type, and no more aggregates than one statement carries. */
function assertErasable({
  tenantId,
  aggregateType,
  aggregateIds,
}: {
  tenantId: string;
  aggregateType: string;
  aggregateIds: readonly string[];
}): void {
  if (!tenantId || !aggregateType) {
    throw new ValidationError({
      reason: "An event-log erase names its tenant and aggregate type",
      field: "tenantId",
    });
  }
  if (aggregateIds.length > EVENT_LOG_ERASURE_MAX_AGGREGATES) {
    throw new ValidationError({
      reason: `An event-log erase names at most ${EVENT_LOG_ERASURE_MAX_AGGREGATES} aggregates`,
      field: "aggregateIds",
    });
  }
}
