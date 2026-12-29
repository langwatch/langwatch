import { createLogger } from "@langwatch/observability";

import { ConfigurationError, EventNotFoundError } from "../../../services/errorHandling.ts";
import type { EventLogPageCursor } from "../../../stores/event-log-page-order.ts";
import {
  type EventEraseScope,
  erasesNothing,
  eventEraseScope,
} from "../../../stores/eventEraseScope.ts";
import type {
  EventKey,
  EventKeyHolder,
  EventLogProbe,
  EventOccurredAtWindow,
  EventKeyRecord,
  EventRecord,
  EventRepository,
} from "../../../stores/repositories/eventRepository.types.ts";
import type {
  EventingClickHouseClient,
  EventingClickHouseClientResolver,
} from "../../clickhouse-client-resolver.ts";
import type { EventingRetentionConfiguration } from "../../eventing-server-runtime.ts";
import {
  EVENT_LOG_ERASURE_MAX_AGGREGATES,
  EventLogErasure,
  type EventLogErasureClient,
} from "../../tables/event-log-erasure.ts";
import { type EventLogIdIndex, eventLogOccurredRange } from "../../tables/event-log-id-index.ts";
import { EventLogAppendFold, type EventLogInsert } from "./event-log-append-fold.ts";

const NUMERIC_STRING_REGEX = /^-?\d+(\.\d+)?$/;

/** Converts numeric strings to numbers, leaving JSON-encoded content as strings. */
function normalizeNumericString(value: string): unknown {
  if (value.length === 0 || value.length >= 32 || !NUMERIC_STRING_REGEX.test(value)) {
    return value;
  }
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : value;
}

function normalizePayloadValue(value: unknown): unknown {
  if (typeof value === "string") {
    // Only convert numeric strings to numbers
    // Do NOT parse JSON strings - they should remain as strings
    return normalizeNumericString(value);
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      value[i] = normalizePayloadValue(value[i]);
    }
    return value;
  }

  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      obj[key] = normalizePayloadValue(obj[key]);
    }
    return obj;
  }

  return value;
}

/** All event_log columns the row mapper reads, shared across all three query paths. */
const EVENT_LOG_COLUMNS = [
  "EventId",
  "EventTimestamp",
  "EventOccurredAt",
  "EventType",
  "EventPayload",
  "EventVersion",
  "ProcessingTraceparent",
  "IdempotencyKey",
] as const;

export const EVENT_LOG_SELECT_COLUMNS = EVENT_LOG_COLUMNS.join(",\n            ");

/** Raw `event_log` row shape shared by every read query and the mapper. */
interface EventLogRow {
  EventId: string;
  EventTimestamp: number;
  EventOccurredAt: number;
  EventType: string;
  /** Object when ClickHouse parses the JSON column, string when it does not. */
  EventPayload: unknown;
  EventVersion: string;
  ProcessingTraceparent: string;
  IdempotencyKey: string;
}

/** What names a row's stream in a read of many. */
interface AggregateColumns {
  TenantId: string;
  AggregateId: string;
}

/**
 * Rows to records, normalizing the payload so numeric fields stay numeric
 * whichever way ClickHouse serialized the JSON column.
 */
export function mapEventLogRows({
  rows,
  tenantId,
  aggregateType,
  aggregateId,
}: {
  rows: EventLogRow[];
  tenantId: string;
  aggregateType: string;
  aggregateId: string;
}): EventRecord[] {
  return rows.map((row) => ({
    TenantId: tenantId,
    AggregateType: aggregateType,
    AggregateId: String(aggregateId),
    EventId: row.EventId,
    EventTimestamp: row.EventTimestamp,
    EventOccurredAt:
      row.EventOccurredAt != null && row.EventOccurredAt > 0 ? row.EventOccurredAt : null,
    EventType: row.EventType,
    EventVersion: row.EventVersion,
    EventPayload: normalizePayloadValue(row.EventPayload),
    ProcessingTraceparent: row.ProcessingTraceparent || "",
    IdempotencyKey: row.IdempotencyKey || "",
  }));
}

/** The EventOccurredAt bound as SQL; `EventOccurredAt = 0` (unknown) rows are always kept. */
function occurredAtPredicate(window: EventOccurredAtWindow | undefined): {
  predicate: string;
  params: Record<string, number>;
} {
  if (window === undefined) return { predicate: "", params: {} };
  return {
    predicate: `AND (
            EventOccurredAt = 0
            OR (
              EventOccurredAt >= {occurredAtFromMs:UInt64}
              AND EventOccurredAt <= {occurredAtToMs:UInt64}
            )
          )`,
    params: { occurredAtFromMs: window.fromMs, occurredAtToMs: window.toMs },
  };
}

/** Inserts one organisation's appends hold at once before the rest fold into the next. */
const EVENT_LOG_FOLD_MAX_IN_FLIGHT = 4;
/** Rows one shared event log insert carries at most. */
const EVENT_LOG_FOLD_MAX_ROWS = 1_000;

/**
 * ClickHouse implementation of EventRepository: raw data access without
 * business logic. Schema in
 * /server/clickhouse/migrations/00002_create_event_log.sql.
 */
export class EventingClickHouseEventRepository implements EventRepository {
  private readonly logger = createLogger("langwatch:trace-processing:event-repository:clickhouse");

  private readonly appendFold: EventLogAppendFold;

  private readonly resolveClient: EventingClickHouseClientResolver;
  /** Absent on a reads-only repository, which refuses to insert. */
  private readonly retention: EventingRetentionConfiguration | undefined;
  /** The organisation a tenant's rows are written for; absent, every append inserts alone. */
  private readonly organizationOf: ((tenantId: string) => Promise<string | null>) | undefined;
  /** Bounds an aggregate's reads once its pipeline's flag is on; absent, reads stay as today. */
  private readonly eventLogIndex: EventLogIdIndex | undefined;
  /** The event-log erasure a GDPR erase runs through (ADR-217); absent, the store cannot erase. */
  private readonly erasure: EventLogErasure | undefined;

  private constructor(options: {
    resolveClient: EventingClickHouseClientResolver;
    retention?: EventingRetentionConfiguration;
    organizationOf?: (tenantId: string) => Promise<string | null>;
    eventLogIndex?: EventLogIdIndex;
    erasureClient?: EventLogErasureClient;
  }) {
    this.resolveClient = options.resolveClient;
    this.erasure =
      options.erasureClient === undefined
        ? undefined
        : EventLogErasure.create({ client: options.erasureClient });
    this.retention = options.retention;
    this.organizationOf = options.organizationOf;
    this.eventLogIndex = options.eventLogIndex;
    this.appendFold = new EventLogAppendFold({
      insert: (insert) => this.insertEventLog(insert),
      maxInFlight: EVENT_LOG_FOLD_MAX_IN_FLIGHT,
      maxRows: EVENT_LOG_FOLD_MAX_ROWS,
    });
  }

  /** Reads only, for a read seat: a process that appends nothing states no retention. */
  static createForEventReads(options: {
    resolveClient: EventingClickHouseClientResolver;
    eventLogIndex?: EventLogIdIndex;
  }): Pick<EventRepository, "getEventRecord" | "getEventRecords" | "findEventRecordsOfAggregates"> {
    return new EventingClickHouseEventRepository({
      resolveClient: options.resolveClient,
      ...(options.eventLogIndex === undefined ? {} : { eventLogIndex: options.eventLogIndex }),
    });
  }

  static create(options: {
    resolveClient: EventingClickHouseClientResolver;
    retention: EventingRetentionConfiguration;
    /** The directory the routed member places tenants with; folds appends per organisation. */
    organizationOf?: (tenantId: string) => Promise<string | null>;
    eventLogIndex?: EventLogIdIndex;
    /** The routed member's write client; with it the store can erase its aggregates. */
    erasureClient?: EventLogErasureClient;
  }): EventingClickHouseEventRepository {
    return new EventingClickHouseEventRepository(options);
  }

  /**
   * The lower bound an aggregate's read takes: the caller's own, else the index's earliest
   * occurred time. A miss keeps today's unbounded read: a fold reads its whole history, and rows
   * with no occurred time are not in the index (the `EventOccurredAt = 0` arm keeps them).
   */
  private async occurredAtFloor({
    tenantId,
    aggregateType,
    aggregateId,
    occurredAtFromMs,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    occurredAtFromMs: number | undefined;
  }): Promise<number | undefined> {
    // The caller's own lower bound already prunes: no index round trip on the fold's hot path.
    if (occurredAtFromMs !== undefined && occurredAtFromMs > 0) return occurredAtFromMs;
    const range = await eventLogOccurredRange({
      index: this.eventLogIndex,
      read: "aggregate",
      tenantId,
      aggregateTypes: [aggregateType],
      aggregateIds: [String(aggregateId)],
    });
    if (range === null) return occurredAtFromMs;
    return Math.max(range.fromMs, occurredAtFromMs ?? 0);
  }

  /**
   * The earliest occurred time across the asked aggregates, read per tenant because the index
   * is tenant-scoped. Any tenant the index misses keeps today's unbounded read for the lot.
   */
  private async occurredAtFloorOfAggregates({
    aggregates,
    aggregateType,
  }: {
    aggregates: readonly { tenantId: string; aggregateId: string }[];
    aggregateType: string;
  }): Promise<number | undefined> {
    const idsByTenant = new Map<string, Set<string>>();
    for (const { tenantId, aggregateId } of aggregates) {
      const ids = idsByTenant.get(tenantId) ?? new Set<string>();
      ids.add(String(aggregateId));
      idsByTenant.set(tenantId, ids);
    }
    const ranges = await Promise.all(
      [...idsByTenant].map(([tenantId, ids]) =>
        eventLogOccurredRange({
          index: this.eventLogIndex,
          read: "aggregate",
          tenantId,
          aggregateTypes: [aggregateType],
          aggregateIds: [...ids],
        }),
      ),
    );
    if (ranges.length === 0 || ranges.some((range) => range === null)) return undefined;
    return Math.min(...ranges.flatMap((range) => (range === null ? [] : [range.fromMs])));
  }

  private async getClient(tenantId: string): Promise<EventingClickHouseClient> {
    return this.resolveClient(tenantId);
  }

  async getEventRecord(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    eventId: string;
    occurredAt?: EventOccurredAtWindow;
  }): Promise<EventRecord> {
    const { tenantId, aggregateType, aggregateId, eventId } = request;
    // The aggregate's indexed span first (Alex, Q6, 2026-10-11); else the caller's window.
    const indexed = await eventLogOccurredRange({
      index: this.eventLogIndex,
      read: "event",
      tenantId,
      aggregateTypes: [aggregateType],
      aggregateIds: [String(aggregateId)],
    });
    const window = occurredAtPredicate(indexed ?? request.occurredAt);
    const client = await this.getClient(tenantId);
    const result = await client.query({
      query: `
        SELECT
          ${EVENT_LOG_SELECT_COLUMNS}
        FROM event_log
        WHERE TenantId = {tenantId:String}
          AND AggregateType = {aggregateType:String}
          AND AggregateId = {aggregateId:String}
          AND EventId = {eventId:String}
          ${window.predicate}
        ORDER BY EventTimestamp DESC
        LIMIT 1
      `,
      query_params: {
        tenantId,
        aggregateType,
        aggregateId,
        eventId,
        ...window.params,
      },
      format: "JSONEachRow",
    });
    const rows = await result.json<EventLogRow>();
    const records = mapEventLogRows({
      rows,
      tenantId,
      aggregateType,
      aggregateId,
    });

    const record = records[0];
    if (!record) {
      // The indexed span holds every event of the aggregate, so the caller's fallback is moot.
      throw new EventNotFoundError({
        eventId,
        aggregateId,
        aggregateType,
        wholeStream: indexed !== null,
      });
    }

    return record;
  }

  async getEventRecords({
    tenantId,
    aggregateType,
    aggregateId,
    occurredAtFromMs: requestedFromMs,
    shouldApplyDeletes = false,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    occurredAtFromMs?: number;
    shouldApplyDeletes?: boolean;
  }): Promise<EventRecord[]> {
    try {
      const occurredAtFromMs = await this.occurredAtFloor({
        tenantId,
        aggregateType,
        aggregateId,
        occurredAtFromMs: requestedFromMs,
      });
      const client = await this.getClient(tenantId);
      // When a lower bound is supplied, add a predicate on EventOccurredAt so
      // ClickHouse can prune weekly partitions older than the bound instead of
      // cold-scanning S3. Rows with unknown occurred time (0) are always kept
      // so the bound can never drop an event; the partition key is monotonic
      // in EventOccurredAt so the predicate actually prunes.
      const hasLowerBound = typeof occurredAtFromMs === "number" && occurredAtFromMs > 0;
      const occurredAtFilter = hasLowerBound
        ? "AND (EventOccurredAt = 0 OR EventOccurredAt >= {occurredAtFromMs:UInt64})"
        : "";
      const result = await client.query({
        query: `
          SELECT
            ${EVENT_LOG_SELECT_COLUMNS}
          FROM event_log
          WHERE TenantId = {tenantId:String}
            AND AggregateType = {aggregateType:String}
            AND AggregateId = {aggregateId:String}
            ${occurredAtFilter}
          ORDER BY EventTimestamp ASC, EventId ASC
          ${shouldApplyDeletes ? "SETTINGS apply_mutations_on_fly = 1" : ""}
        `,
        query_params: {
          tenantId,
          aggregateType,
          aggregateId: String(aggregateId),
          ...(hasLowerBound ? { occurredAtFromMs } : {}),
        },
        format: "JSONEachRow",
        // Unbounded, this is one aggregate's whole history by its key: a fold needs all of it.
        ...(hasLowerBound ? {} : { SKIP_COLD_SCAN_CHECK: true as const }),
      });

      const rows = await result.json<EventLogRow>();

      return mapEventLogRows({ rows, tenantId, aggregateType, aggregateId });
    } catch (error) {
      this.logger.warn(
        {
          tenantId,
          aggregateType,
          aggregateId: String(aggregateId),
          error,
        },
        "Failed to get event records from ClickHouse",
      );
      throw error;
    }
  }

  async findEventRecordsOfAggregates({
    aggregates,
    aggregateType,
  }: {
    aggregates: readonly { tenantId: string; aggregateId: string }[];
    aggregateType: string;
  }): Promise<EventRecord[]> {
    const rows = await this.rowsOfAggregates<EventLogRow & AggregateColumns>({
      aggregates,
      aggregateType,
      columns: EVENT_LOG_SELECT_COLUMNS,
    });
    return rows.flatMap((row) =>
      mapEventLogRows({
        rows: [row],
        tenantId: row.TenantId,
        aggregateType,
        aggregateId: row.AggregateId,
      }),
    );
  }

  async findEventKeysOfAggregates(request: {
    aggregates: readonly { tenantId: string; aggregateId: string }[];
    aggregateType: string;
  }): Promise<EventKeyRecord[]> {
    return this.rowsOfAggregates<EventKeyRecord & AggregateColumns>({
      ...request,
      columns: "EventId, IdempotencyKey, EventOccurredAt",
    });
  }

  /** The asked columns of every stored event of many aggregates, in log order per aggregate. */
  private async rowsOfAggregates<Row extends AggregateColumns>({
    aggregates,
    aggregateType,
    columns,
  }: {
    aggregates: readonly { tenantId: string; aggregateId: string }[];
    aggregateType: string;
    columns: string;
  }): Promise<Row[]> {
    const tenantIds = [...new Set(aggregates.map(({ tenantId }) => tenantId))];
    const aggregateIds = [...new Set(aggregates.map(({ aggregateId }) => String(aggregateId)))];
    const [resolvingTenantId] = tenantIds;
    if (resolvingTenantId === void 0) return [];
    try {
      const occurredAtFromMs = await this.occurredAtFloorOfAggregates({
        aggregates,
        aggregateType,
      });
      const hasLowerBound = typeof occurredAtFromMs === "number" && occurredAtFromMs > 0;
      const occurredAtFilter = hasLowerBound
        ? "AND (EventOccurredAt = 0 OR EventOccurredAt >= {occurredAtFromMs:UInt64})"
        : "";
      const client = await this.getClient(resolvingTenantId);
      const result = await client.query({
        query: `
          SELECT
            TenantId,
            AggregateId,
            ${columns}
          FROM event_log
          WHERE TenantId IN ({tenantIds:Array(String)})
            AND AggregateType = {aggregateType:String}
            AND AggregateId IN ({aggregateIds:Array(String)})
            ${occurredAtFilter}
          ORDER BY TenantId ASC, AggregateId ASC, EventTimestamp ASC, EventId ASC
        `,
        query_params: {
          tenantIds,
          aggregateType,
          aggregateIds,
          ...(hasLowerBound ? { occurredAtFromMs } : {}),
        },
        format: "JSONEachRow",
        tenantIds,
        // Unbounded, each aggregate's whole history by its key, as in `getEventRecords`.
        ...(hasLowerBound ? {} : { SKIP_COLD_SCAN_CHECK: true as const }),
      });
      const rows = await result.json<Row>();
      const asked = new Set(
        aggregates.map(({ tenantId, aggregateId }) => `${tenantId}\n${aggregateId}`),
      );
      return rows.filter((row) => asked.has(`${row.TenantId}\n${row.AggregateId}`));
    } catch (error) {
      this.logger.warn(
        {
          tenantCount: tenantIds.length,
          aggregateType,
          aggregateCount: aggregateIds.length,
          error,
        },
        "Failed to get event records of many aggregates from ClickHouse",
      );
      throw error;
    }
  }

  /**
   * Reads the payloads of the tenant's events of this type, from the earliest time the id index
   * holds. The caller's floor is on the time the event was received: a caller can backdate the
   * occurred time, never that one.
   */
  async findAggregateIdsOfTraces({
    tenantId,
    aggregateType,
    traceIdPath,
    traceIds,
    receivedAtFromMs,
  }: {
    tenantId: string;
    aggregateType: string;
    traceIdPath: readonly string[];
    traceIds: readonly string[];
    receivedAtFromMs?: number | undefined;
  }): Promise<string[]> {
    const range = await eventLogOccurredRange({
      index: this.eventLogIndex,
      read: "trace",
      tenantId,
      aggregateTypes: [aggregateType],
    });
    const fromMs = range?.fromMs ?? 0;
    const hasLowerBound = fromMs > 0;
    const occurredAtFilter = hasLowerBound
      ? "AND (EventOccurredAt = 0 OR EventOccurredAt >= {occurredAtFromMs:UInt64})"
      : "";
    const receivedAtFilter = receivedAtFromMs
      ? "AND EventTimestamp >= {receivedAtFromMs:UInt64}"
      : "";
    const pathParams = Object.fromEntries(traceIdPath.map((key, i) => [`path${i}`, key]));
    const pathArgs = traceIdPath.map((_, i) => `{path${i}:String}`).join(", ");
    const client = await this.getClient(tenantId);
    const result = await client.query({
      query: `
        SELECT DISTINCT AggregateId
        FROM event_log
        WHERE TenantId = {tenantId:String}
          AND AggregateType = {aggregateType:String}
          ${occurredAtFilter}
          ${receivedAtFilter}
          AND (
            JSONExtractString(EventPayload, ${pathArgs}) IN ({traceIds:Array(String)})
            OR hasAny(
              JSONExtract(EventPayload, ${pathArgs}, 'Array(String)'),
              {traceIds:Array(String)}
            )
          )
        ORDER BY AggregateId ASC
      `,
      query_params: {
        tenantId,
        aggregateType,
        traceIds: [...traceIds],
        ...pathParams,
        ...(hasLowerBound ? { occurredAtFromMs: fromMs } : {}),
        ...(receivedAtFromMs ? { receivedAtFromMs } : {}),
      },
      format: "JSONEachRow",
      // Unbounded, the tenant's events of one type by key, as in `getEventRecords`.
      ...(hasLowerBound ? {} : { SKIP_COLD_SCAN_CHECK: true as const }),
    });
    const rows = await result.json<{ AggregateId: string }>();
    return rows.map((row) => row.AggregateId);
  }

  /**
   * Deletes the aggregates' events and id-index rows through the event-log erasure (ADR-217), or
   * with a scope only their events naming those traces or ids.
   */
  async eraseEventRecordsOfAggregates({
    tenantId,
    aggregateType,
    aggregateIds,
    ...scoped
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: readonly string[];
  } & EventEraseScope): Promise<void> {
    const scope = eventEraseScope(scoped);
    if (aggregateIds.length === 0 || erasesNothing(scope)) return;
    const erasure = this.erasure;
    if (!erasure) {
      throw new ConfigurationError(
        "EventingClickHouseEventRepository.eraseEventRecordsOfAggregates",
        "This event log was composed without an erasure client, so it cannot erase.",
        { aggregateType },
      );
    }
    // In one order, so a retry asks for the same chunks and finds their deletes.
    const ordered = aggregateIds.toSorted();
    for (let at = 0; at < ordered.length; at += EVENT_LOG_ERASURE_MAX_AGGREGATES) {
      const chunk = ordered.slice(at, at + EVENT_LOG_ERASURE_MAX_AGGREGATES);
      if (scope.kind === "traces") {
        await erasure.eraseEventsOfTraces({
          tenantId,
          aggregateType,
          aggregateIds: chunk,
          traceIdPath: scope.traceIdPath,
          traceIds: scope.traceIds,
        });
      } else if (scope.kind === "events") {
        await erasure.eraseEvents({
          tenantId,
          aggregateType,
          aggregateIds: chunk,
          eventIds: scope.eventIds,
        });
      } else {
        await erasure.eraseAggregates({ tenantId, aggregateType, aggregateIds: chunk });
      }
    }
  }

  async getEventRecordsUpTo(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    upToTimestamp: number;
    upToEventId: string;
    occurredAtFromMs?: number;
  }): Promise<EventRecord[]> {
    const { tenantId, aggregateType, aggregateId, upToTimestamp, upToEventId } = request;
    try {
      const occurredAtFromMs = await this.occurredAtFloor({
        tenantId,
        aggregateType,
        aggregateId,
        occurredAtFromMs: request.occurredAtFromMs,
      });
      const client = await this.getClient(tenantId);
      // Same partition-pruning bound as `getEventRecords`, and for the same
      // reason: the upper bound is on EventTimestamp (acceptance order), but the
      // table is PARTITION BY toYearWeek(EventOccurredAt), so ONLY an
      // EventOccurredAt predicate prunes. Without one this walks every weekly
      // partition ever written, including the cold tier on S3.
      const hasLowerBound = typeof occurredAtFromMs === "number" && occurredAtFromMs > 0;
      const occurredAtFilter = hasLowerBound
        ? "AND (EventOccurredAt = 0 OR EventOccurredAt >= {occurredAtFromMs:UInt64})"
        : "";
      const result = await client.query({
        query: `
          SELECT
            ${EVENT_LOG_SELECT_COLUMNS}
          FROM event_log
          WHERE TenantId = {tenantId:String}
            AND AggregateType = {aggregateType:String}
            AND AggregateId = {aggregateId:String}
            ${occurredAtFilter}
            AND (
              EventTimestamp < {upToTimestamp:UInt64}
              OR (
                EventTimestamp = {upToTimestamp:UInt64}
                AND EventId <= {upToEventId:String}
              )
            )
          ORDER BY EventTimestamp ASC, EventId ASC
        `,
        query_params: {
          tenantId,
          aggregateType,
          aggregateId: String(aggregateId),
          upToTimestamp,
          upToEventId,
          ...(hasLowerBound ? { occurredAtFromMs } : {}),
        },
        format: "JSONEachRow",
        // Unbounded, as in `getEventRecords`: a long-lived aggregate's history by its key.
        ...(hasLowerBound ? {} : { SKIP_COLD_SCAN_CHECK: true as const }),
      });

      const rows = await result.json<EventLogRow>();

      return mapEventLogRows({ rows, tenantId, aggregateType, aggregateId });
    } catch (error) {
      this.logger.warn(
        {
          tenantId,
          aggregateType,
          aggregateId: String(aggregateId),
          upToTimestamp,
          upToEventId,
          error,
        },
        "Failed to get event records up to event from ClickHouse",
      );
      throw error;
    }
  }

  /**
   * Cursor-paginated `getEventRecordsUpTo` in page order (see {@link EventLogPageCursor}), so
   * a re-fold of a huge aggregate streams history a page at a time instead of running out of
   * memory on every EventPayload blob at once.
   */
  async getEventRecordsUpToPaged(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    upToTimestamp: number;
    upToEventId: string;
    after: EventLogPageCursor | undefined;
    limit: number;
    occurredAtFromMs?: number;
  }): Promise<EventRecord[]> {
    const { tenantId, aggregateType, aggregateId } = request;
    try {
      const occurredAtFromMs = await this.occurredAtFloor({
        tenantId,
        aggregateType,
        aggregateId,
        occurredAtFromMs: request.occurredAtFromMs,
      });
      const client = await this.getClient(tenantId);
      const { query, query_params, declaresFullScan } = this.buildPagedQuery({
        ...request,
        occurredAtFromMs,
      });
      const result = await client.query({
        query,
        query_params,
        format: "JSONEachRow",
        // Unbounded, as in `getEventRecords`: a long-lived aggregate's history by its key.
        ...(declaresFullScan ? { SKIP_COLD_SCAN_CHECK: true as const } : {}),
      });
      const rows = await result.json<EventLogRow>();
      return mapEventLogRows({ rows, tenantId, aggregateType, aggregateId });
    } catch (error) {
      this.logger.warn(
        { ...request, aggregateId: String(aggregateId), error },
        "Failed to get paged event records up to event from ClickHouse",
      );
      throw error;
    }
  }

  /** Query + params for {@link getEventRecordsUpToPaged}. */
  private buildPagedQuery(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    upToTimestamp: number;
    upToEventId: string;
    after: EventLogPageCursor | undefined;
    limit: number;
    occurredAtFromMs?: number;
  }): {
    query: string;
    query_params: Record<string, unknown>;
    declaresFullScan: boolean;
  } {
    const {
      tenantId,
      aggregateType,
      aggregateId,
      upToTimestamp,
      upToEventId,
      after,
      limit,
      occurredAtFromMs,
    } = request;
    // event_log is ORDER BY (TenantId, AggregateType, AggregateId, IdempotencyKey) and the WHERE
    // fixes the first three, so the primary index seeks to the cursor's key with the `>=`
    // conjunct. Arrival and id only order copies of one key that are not merged yet, so none is
    // skipped.
    const afterClause = after
      ? `AND IdempotencyKey >= {afterKey:String}
          AND (
            IdempotencyKey > {afterKey:String}
            OR EventTimestamp > {afterTimestamp:UInt64}
            OR (
              EventTimestamp = {afterTimestamp:UInt64}
              AND EventId > {afterEventId:String}
            )
          )`
      : "";
    // The upper bound is on EventTimestamp, which is NOT the partition key, so it
    // only filters. Only EventOccurredAt prunes partitions.
    const hasLowerBound = typeof occurredAtFromMs === "number" && occurredAtFromMs > 0;
    const occurredAtFilter = hasLowerBound
      ? "AND (EventOccurredAt = 0 OR EventOccurredAt >= {occurredAtFromMs:UInt64})"
      : "";
    const pageFilter = `TenantId = {tenantId:String}
          AND AggregateType = {aggregateType:String}
          AND AggregateId = {aggregateId:String}
          ${occurredAtFilter}
          AND (
            EventTimestamp < {upToTimestamp:UInt64}
            OR (
              EventTimestamp = {upToTimestamp:UInt64}
              AND EventId <= {upToEventId:String}
            )
          )
          ${afterClause}`;
    // Ordered past the sort key, the LIMIT alone does not stop the read: every part would stream
    // the rest of the history, EventPayload included. So the page's last key, found from keys
    // alone in sort-key order where the LIMIT does stop the read, bounds the page to its own
    // rows. One parts snapshot for both reads, so a row stored mid-read cannot lower that key.
    return {
      query: `
        SELECT
          ${EVENT_LOG_SELECT_COLUMNS}
        FROM event_log
        WHERE ${pageFilter}
          AND IdempotencyKey <= (
            SELECT max(IdempotencyKey) FROM (
              SELECT IdempotencyKey
              FROM event_log
              WHERE ${pageFilter}
              ORDER BY IdempotencyKey ASC
              LIMIT {limit:UInt32}
            )
          )
        ORDER BY IdempotencyKey ASC, EventTimestamp ASC, EventId ASC
        LIMIT {limit:UInt32}
        SETTINGS enable_shared_storage_snapshot_in_query = 1
      `,
      query_params: {
        tenantId,
        aggregateType,
        aggregateId: String(aggregateId),
        upToTimestamp,
        upToEventId,
        ...(hasLowerBound ? { occurredAtFromMs } : {}),
        ...(after
          ? {
              afterKey: after.idempotencyKey,
              afterTimestamp: after.timestamp,
              afterEventId: after.eventId,
            }
          : {}),
        limit,
      },
      declaresFullScan: !hasLowerBound,
    };
  }

  async countEventRecords({
    tenantId,
    aggregateType,
    aggregateId,
    beforeTimestamp,
    beforeEventId,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    beforeTimestamp: number;
    beforeEventId: string;
  }): Promise<number> {
    try {
      const occurredAtFromMs = await this.occurredAtFloor({
        tenantId,
        aggregateType,
        aggregateId,
        occurredAtFromMs: undefined,
      });
      const hasLowerBound = occurredAtFromMs !== undefined;
      const client = await this.getClient(tenantId);
      const result = await client.query({
        query: `
          SELECT COUNT(DISTINCT EventId) as count
          FROM event_log
          WHERE TenantId = {tenantId:String}
            AND AggregateType = {aggregateType:String}
            AND AggregateId = {aggregateId:String}
            ${hasLowerBound ? "AND (EventOccurredAt = 0 OR EventOccurredAt >= {occurredAtFromMs:UInt64})" : ""}
            AND (
              EventTimestamp < {beforeTimestamp:UInt64}
              OR (EventTimestamp = {beforeTimestamp:UInt64} AND EventId < {beforeEventId:String})
            )
            AND EventId != {beforeEventId:String}
        `,
        query_params: {
          tenantId,
          aggregateType,
          aggregateId: String(aggregateId),
          beforeTimestamp,
          beforeEventId,
          ...(hasLowerBound ? { occurredAtFromMs } : {}),
        },
        format: "JSONEachRow",
      });

      const rows = await result.json<{ count: string }>();
      const count = Number(rows[0]?.count ?? 0);

      return count;
    } catch (error) {
      this.logger.warn(
        {
          tenantId,
          aggregateType,
          aggregateId: String(aggregateId),
          beforeTimestamp,
          beforeEventId,
          error,
        },
        "Failed to count event records from ClickHouse",
      );
      throw error;
    }
  }

  async findFirstKeyHolders({
    tenantId,
    aggregateType,
    keys,
    occurredAtFromMs,
  }: {
    tenantId: string;
    aggregateType: string;
    keys: readonly EventKey[];
    occurredAtFromMs?: number;
  }): Promise<EventKeyHolder[]> {
    if (keys.length === 0) return [];
    const hasLowerBound = occurredAtFromMs !== undefined && occurredAtFromMs > 0;
    try {
      const client = await this.getClient(tenantId);
      // The four columns filtered are the sort key, so each key is a seek and no payload is read.
      // One seek per thread start costs more than the read, so it runs on one.
      const result = await client.query({
        query: `
          SELECT
            AggregateId AS aggregateId,
            IdempotencyKey AS idempotencyKey,
            argMin(EventId, (EventTimestamp, EventId)) AS eventId,
            min(EventTimestamp) AS eventTimestamp
          FROM event_log
          WHERE TenantId = {tenantId:String}
            AND AggregateType = {aggregateType:String}
            AND AggregateId IN {aggregateIds:Array(String)}
            AND IdempotencyKey IN {idempotencyKeys:Array(String)}
            ${hasLowerBound ? "AND (EventOccurredAt = 0 OR EventOccurredAt >= {occurredAtFromMs:UInt64})" : ""}
          GROUP BY AggregateId, IdempotencyKey
          SETTINGS max_threads = 1
        `,
        query_params: {
          tenantId,
          aggregateType,
          aggregateIds: [...new Set(keys.map(({ aggregateId }) => String(aggregateId)))],
          idempotencyKeys: [...new Set(keys.map(({ idempotencyKey }) => idempotencyKey))],
          ...(hasLowerBound ? { occurredAtFromMs } : {}),
        },
        format: "JSONEachRow",
        ...(hasLowerBound ? {} : { SKIP_COLD_SCAN_CHECK: true as const }),
      });
      const rows = await result.json<
        EventKey & { eventId: string; eventTimestamp: string | number }
      >();
      // The two lists are filtered apart, so a key asked for one aggregate can match another's.
      const pairOf = (key: EventKey) => JSON.stringify([key.aggregateId, key.idempotencyKey]);
      const asked = new Set(keys.map(pairOf));
      return rows
        .filter((row) => asked.has(pairOf(row)))
        .map((row) => ({ ...row, eventTimestamp: Number(row.eventTimestamp) }));
    } catch (error) {
      this.logger.warn(
        { tenantId, aggregateType, keyCount: keys.length, error },
        "Failed to read event key holders from ClickHouse",
      );
      throw error;
    }
  }

  async probeEventRecordsBefore(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    eventTimestamp: number;
    eventId: string;
    occurredAtFromMs?: number;
    ignoreEventIds?: readonly string[];
  }): Promise<EventLogProbe> {
    const { tenantId, aggregateType, aggregateId, eventTimestamp, eventId } = request;
    const ignoreEventIds = [...(request.ignoreEventIds ?? [])];
    const hasIgnored = ignoreEventIds.length > 0;
    try {
      const occurredAtFromMs = await this.occurredAtFloor({
        tenantId,
        aggregateType,
        aggregateId,
        occurredAtFromMs: request.occurredAtFromMs,
      });
      const hasLowerBound = typeof occurredAtFromMs === "number" && occurredAtFromMs > 0;
      const aggregateRows = `
        FROM event_log
        WHERE TenantId = {tenantId:String}
          AND AggregateType = {aggregateType:String}
          AND AggregateId = {aggregateId:String}
          ${hasLowerBound ? "AND (EventOccurredAt = 0 OR EventOccurredAt >= {occurredAtFromMs:UInt64})" : ""}`;
      const client = await this.getClient(tenantId);
      // Two existence checks in one statement, each stopping at its first row: the WHERE fixes
      // the sort key's prefix, so neither reads past the aggregate's own granules.
      const result = await client.query({
        query: `
          SELECT
            (SELECT count() FROM (
              SELECT 1 ${aggregateRows}
                AND EventId = {eventId:String}
              LIMIT 1
            )) AS hasEvent,
            (SELECT count() FROM (
              SELECT 1 ${aggregateRows}
                AND (
                  EventTimestamp < {eventTimestamp:UInt64}
                  OR (EventTimestamp = {eventTimestamp:UInt64} AND EventId < {eventId:String})
                )
                AND EventId != {eventId:String}
                ${hasIgnored ? "AND EventId NOT IN {ignoreEventIds:Array(String)}" : ""}
              LIMIT 1
            )) AS hasEarlierEvents
        `,
        query_params: {
          tenantId,
          aggregateType,
          aggregateId: String(aggregateId),
          eventTimestamp,
          eventId,
          ...(hasLowerBound ? { occurredAtFromMs } : {}),
          ...(hasIgnored ? { ignoreEventIds } : {}),
        },
        format: "JSONEachRow",
        ...(hasLowerBound ? {} : { SKIP_COLD_SCAN_CHECK: true as const }),
      });
      const rows = await result.json<{
        hasEvent: string | number;
        hasEarlierEvents: string | number;
      }>();
      const row = rows[0];
      return {
        hasEvent: Number(row?.hasEvent ?? 0) > 0,
        hasEarlierEvents: Number(row?.hasEarlierEvents ?? 0) > 0,
      };
    } catch (error) {
      this.logger.warn(
        {
          tenantId,
          aggregateType,
          aggregateId: String(aggregateId),
          eventTimestamp,
          eventId,
          error,
        },
        "Failed to probe event records from ClickHouse",
      );
      throw error;
    }
  }

  async insertEventRecords(records: EventRecord[]): Promise<void> {
    if (records.length === 0) {
      return;
    }

    const retention = this.retention;
    if (retention === undefined) {
      throw new ConfigurationError(
        "EventingClickHouseEventRepository",
        "This repository was built for event reads and states no retention, so it cannot insert.",
        { operation: "insertEventRecords" },
      );
    }

    try {
      const tenantId = records[0]!.TenantId;
      const stampedRecords = records.map((r) => ({
        ...r,
        // Default-on: stamp the process-injected fallback when the store did
        // not resolve a tenant policy, never leave it to the column default.
        _retention_days: r._retention_days ?? retention.defaultRetentionDays,
      }));
      const organizationId = await this.organizationOf?.(tenantId);
      if (organizationId === undefined || organizationId === null) {
        await this.insertEventLog({ tenantId, rows: stampedRecords });
      } else {
        await this.appendFold.append({
          organizationId,
          tenantId,
          rows: stampedRecords,
        });
      }
    } catch (error) {
      this.logger.debug(
        {
          recordCount: records.length,
          tenantIds: [...new Set(records.map((r) => r.TenantId))],
          aggregateIds: [...new Set(records.map((r) => String(r.AggregateId)))],
          error,
        },
        "Failed to insert event records to ClickHouse",
      );
      throw error;
    }
  }

  /**
   * One insert, flushed before it answers; a folded one declares its tenant set. Async
   * deduplication is off, as the server's default before 26.2 has it: the log collapses repeats
   * by IdempotencyKey itself, and an insert with it off may share a statement (ADR-187).
   */
  private async insertEventLog({ tenantId, rows, tenantIds }: EventLogInsert): Promise<void> {
    const client = await this.getClient(tenantId);
    await client.insert({
      table: "event_log",
      values: rows,
      format: "JSONEachRow",
      clickhouse_settings: {
        async_insert: 1,
        wait_for_async_insert: 1,
        async_insert_deduplicate: 0,
        // A lone surrogate is kept as text: refused, its job retries until the group blocks.
        input_format_json_throw_on_bad_escape_sequence: 0,
      },
      ...(tenantIds === undefined ? {} : { tenantIds }),
    });
  }
}
