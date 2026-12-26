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

const eventCountRowsSchema = z.array(
  z.object({ aggregateId: z.string(), total: z.union([z.string(), z.number()]) }),
);

/**
 * Erases the stored events of named aggregates on one tenant for a GDPR request (ADR-217); other
 * aggregate types, the request's own record included, stay. Waits for the delete, so a caller
 * records "erased" only after it. Spec: modules/trace/specs/trace-removal.feature
 */
export class EventLogErasure {
  static create(options: { client: EventLogRetentionClient }): EventLogErasure {
    return new EventLogErasure(options.client);
  }

  /** The tables an erase touches, so a caller lists their mutations without naming them. */
  readonly tables: readonly string[] = [EVENT_LOG_TABLE, EVENT_LOG_ID_INDEX_TABLE];

  private constructor(private readonly client: EventLogRetentionClient) {}

  /** Deletes every event of these `aggregateType` aggregates on `tenantId`; answers the tables. */
  async eraseAggregates({
    tenantId,
    aggregateType,
    aggregateIds,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: readonly string[];
  }): Promise<string[]> {
    if (aggregateIds.length === 0) return [];
    assertErasable({ tenantId, aggregateType, aggregateIds });
    const params = { tenantId, aggregateType, aggregateIds: [...aggregateIds] };
    const where =
      "WHERE TenantId = {tenantId:String} AND AggregateType = {aggregateType:String} " +
      "AND AggregateId IN {aggregateIds:Array(String)}";

    await this.client.command({
      tenantId,
      table: EVENT_LOG_TABLE,
      kind: "write",
      sql: `ALTER TABLE ${EVENT_LOG_TABLE} DELETE ${where}`,
      params,
      settings: { mutations_sync: 2 },
    });
    if (!(await this.holdsIdIndex({ tenantId }))) return [EVENT_LOG_TABLE];

    await this.client.command({
      tenantId,
      table: EVENT_LOG_ID_INDEX_TABLE,
      kind: "write",
      sql: `ALTER TABLE ${EVENT_LOG_ID_INDEX_TABLE} DELETE ${where}`,
      params,
      settings: { mutations_sync: 2 },
    });
    return [EVENT_LOG_TABLE, EVENT_LOG_ID_INDEX_TABLE];
  }

  /**
   * Per aggregate that still has any, its stored events and id index rows: what an erase left or
   * missed. The index counts too, since its delete runs second and can fail alone.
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
    const tables = (await this.holdsIdIndex({ tenantId }))
      ? [EVENT_LOG_TABLE, EVENT_LOG_ID_INDEX_TABLE]
      : [EVENT_LOG_TABLE];
    const totals = new Map<string, number>();
    for (const table of tables) {
      const { rows } = await this.client.query({
        tenantId,
        table,
        kind: "read",
        // ID_BOUND_SKIP: a row left behind can be of any age.
        sql:
          `SELECT AggregateId AS aggregateId, count() AS total FROM ${table} ` +
          "WHERE TenantId = {tenantId:String} AND AggregateType = {aggregateType:String} " +
          "AND AggregateId IN {aggregateIds:Array(String)} GROUP BY AggregateId",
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
    await this.client.command({
      tenantId,
      table: EVENT_LOG_TABLE,
      kind: "write",
      sql:
        `ALTER TABLE ${EVENT_LOG_TABLE} DELETE WHERE TenantId = {tenantId:String} ` +
        "AND AggregateType = {aggregateType:String} AND AggregateId IN {aggregateIds:Array(String)} " +
        `AND JSONExtractString(EventPayload, ${pathArgs}) IN {traceIds:Array(String)}`,
      params: {
        tenantId,
        aggregateType,
        aggregateIds: [...aggregateIds],
        traceIds: [...traceIds],
        ...pathParams,
      },
      settings: { mutations_sync: 2 },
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
    for (let at = 0; at < eventIds.length; at += EVENT_IDS_PER_ERASE) {
      await this.client.command({
        tenantId,
        table: EVENT_LOG_TABLE,
        kind: "write",
        sql:
          `ALTER TABLE ${EVENT_LOG_TABLE} DELETE WHERE TenantId = {tenantId:String} ` +
          "AND AggregateType = {aggregateType:String} AND AggregateId IN {aggregateIds:Array(String)} " +
          "AND EventId IN {eventIds:Array(String)}",
        params: {
          tenantId,
          aggregateType,
          aggregateIds: [...aggregateIds],
          eventIds: eventIds.slice(at, at + EVENT_IDS_PER_ERASE),
        },
        settings: { mutations_sync: 2 },
      });
    }
    return [EVENT_LOG_TABLE];
  }

  private async holdsIdIndex({ tenantId }: { tenantId: string }): Promise<boolean> {
    const { rows } = await this.client.query({
      tenantId,
      table: "system.tables",
      kind: "read",
      sql: "SELECT name FROM system.tables WHERE database = currentDatabase() AND name = {table:String}",
      params: { table: EVENT_LOG_ID_INDEX_TABLE },
      // System.tables carries no tenant column: this asks what the routed server holds.
      SKIP_TENANT_CHECK: true,
    });
    return rows.length > 0;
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
