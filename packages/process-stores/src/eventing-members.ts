/**
 * The event-sourcing member, and the role factories a process states one with.
 * A role says which half of event sourcing it runs; the queue underneath is
 * the same everywhere and is settled here, over this process's one Redis.
 */
import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import {
  createEventingGroupQueueFactory,
  type EventingParticipation,
  EventLogReadSeat,
  type EventReadSeat,
  EventSourcing,
  type EventSourcingOptions,
  type EventStore,
  EventStoreProducerOnly,
  EventUpcastReader,
  eventSourcingClaimsIndex,
  pipelineRetentionOf,
  pipelineUpcastsOf,
  type ProcessStore,
  RedisReplayMarkerChecker,
  replayLeanOf,
  ReplayService,
  unionReplayTenants,
  upcastReplayEventSource,
} from "@langwatch/eventing";
import {
  createBlobMaintenancePipeline,
  createEventingRetentionConfiguration,
  createProcessManagerMaintenancePipeline,
  createReadHintsPipeline,
  EventingClickHouseEventRepository,
  EventingClickHouseEventStore,
  EventingClickHouseReplayEventSource,
  OtelProcessRetentionMetricsAdapter,
  PrismaProcessStore,
  type EventingClickHouseClientResolver,
  type EventLogIdIndex,
  type EventLogIndexReadiness,
  type EventLogRetentionPolicyLookup,
} from "@langwatch/eventing/server";
import {
  GroupQueueDependenciesAdapter,
  type GroupQueueContext,
  type GroupQueueContextMetadata,
} from "@langwatch/group-queue";
import { BlobSweeper } from "@langwatch/group-queue/operational";
import type { Logger } from "@langwatch/observability";
import {
  createContextFromJobData,
  getJobContextMetadata,
  runWithContext,
} from "@langwatch/observability/context";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import type { RedisConnection } from "@langwatch/redis-client";

import type {
  DatabaseConfig,
  EventingConfig,
  EventingGroupQueueConfig,
  EventingStoreConfig,
} from "./config.ts";
import { buildPrisma, type BuiltMember } from "./datastore-members.ts";

/** The event log a draining role reads. */
export interface EventingEventLogMembers {
  readonly clickhouse: ClickHouseQueryClient;
  /** The organisation the routed member places a tenant in; appends fold per organisation. */
  readonly organizationOf?: (tenantId: string) => Promise<string | null>;
}

/**
 * The runtime, over the store and queue the role named. Built with the clients
 * this process already opened, so the reverse close order drains the queue
 * before the connection under it goes away.
 */
export function buildEventing(options: {
  readonly config: EventingConfig;
  /** Names this process in a producer-only store's refusals. */
  readonly processName: string;
  /** Holds the process store every role reads and writes, the producer too. */
  readonly prisma: PrismaClient;
  /** Absent where the role states no queue, which runs projections inline. */
  readonly redis?: RedisConnection;
  /**
   * The event log's ClickHouse. A draining role appends through it; any role given it reads one
   * event by id through a seat beside its store, which a producer's store still refuses (Q209).
   */
  readonly eventLog?: EventingEventLogMembers;
  /** Overrides the half this process's role would otherwise install. */
  readonly participation?: EventingParticipation;
  /** The tenant directory's privately routed tenants, which a replay lists beside the log's. */
  readonly privateTenants?: () => AsyncIterable<string>;
  /** Whether the event log's aggregate index may bound reads; none keeps them unbounded. */
  readonly eventLogIndexReadiness?: EventLogIndexReadiness;
  /** Where the outbox gate's probe opens its own connection; absent probes on the shared pool. */
  readonly probeDatabase?: { readonly config: DatabaseConfig; readonly logger: Logger };
}): BuiltMember<EventSourcing> {
  const { config } = options;
  const eventLogIndex = eventLogIndexOf(options);
  const processStore = PrismaProcessStore.create({ database: options.prisma });
  // Read at append, after registration: each row takes its own pipeline's tenant retention.
  const retentionPolicyFor = (aggregateType: string) =>
    pipelineRetentionOf({ definitions: eventing.definitions, aggregateType });
  const eventStore = eventingEventStore({
    store: config.store,
    processName: options.processName,
    retentionPolicyFor,
    ...(options.eventLog === undefined ? {} : { eventLog: options.eventLog }),
    eventLogIndex,
  });
  const eventReadSeat =
    options.eventLog === undefined
      ? undefined
      : eventingReadSeat({ eventLog: options.eventLog, eventLogIndex });
  const queueFactory =
    config.groupQueue === undefined || options.redis === undefined
      ? undefined
      : eventingQueueFactory({
          queue: config.groupQueue,
          redis: options.redis,
          consumersEnabled: config.consumersEnabled,
        });

  const ownProbe = outboxGateProbe({ config, probeDatabase: options.probeDatabase });

  const eventing = new EventSourcing({
    enabled: true,
    eventStore,
    ...(eventReadSeat === undefined ? {} : { eventReadSeat }),
    consumersEnabled: config.consumersEnabled,
    executionTarget: config.executionTarget,
    processManagerMode: config.processManagerMode ?? "run",
    ...pressureOptions({ config, ownProbe }),
    warnWhenProjectionsRunInline: false,
    ...(options.participation === undefined ? {} : { participation: options.participation }),
    ...(queueFactory === undefined ? {} : { queueFactory }),
    processStore,
    ...(options.redis === undefined
      ? {}
      : {
          maintenance: eventingMaintenance({ redis: options.redis, processStore }),
          readHints: readHintsOver(options.redis),
          // A live fold waits out a replay of its aggregate, then skips what the replay wrote.
          // A Cluster runs no replay, and its marker keys span slots one pipeline cannot read.
          ...(options.redis.isCluster
            ? {}
            : { replayMarkerChecker: new RedisReplayMarkerChecker(options.redis) }),
        }),
    ...(options.redis === undefined || options.eventLog === undefined
      ? {}
      : {
          replayEngine: replayEngineOver({
            redis: options.redis,
            clickhouse: options.eventLog.clickhouse,
            privateTenants: options.privateTenants,
            eventLogIndex,
          }),
        }),
  });

  const eventLogMembers = options.eventLog;
  // The kernel's eventing host reads it by name; the tasks role hands it to the upgrade (§9).
  const value =
    eventLogMembers === undefined
      ? eventing
      : Object.assign(eventing, {
          upcastReader: () =>
            upcastReaderOver({
              clickhouse: eventLogMembers.clickhouse,
              definitions: eventing.definitions,
            }),
        });
  return {
    value,
    close: async () => {
      try {
        await eventing.close();
      } finally {
        await ownProbe?.close();
      }
    },
  };
}

/** The gate's settings as the runtime takes them, with the probe's own connection if any. */
function pressureOptions({
  config,
  ownProbe,
}: {
  config: EventingConfig;
  ownProbe: { probe: () => Promise<void> } | undefined;
}): Pick<EventSourcingOptions, "outboxDatabasePressure"> {
  if (config.outboxDatabasePressure === undefined) return {};
  if (ownProbe === undefined) return { outboxDatabasePressure: config.outboxDatabasePressure };
  return {
    outboxDatabasePressure: { ...config.outboxDatabasePressure, probe: ownProbe.probe },
  };
}

/** The gate's own-connection probe, for a role whose gate runs and whose database is stated. */
export function outboxGateProbe({
  config,
  probeDatabase,
}: {
  config: EventingConfig;
  probeDatabase: { readonly config: DatabaseConfig; readonly logger: Logger } | undefined;
}): { probe: () => Promise<void>; close: () => Promise<void> } | undefined {
  if (probeDatabase === undefined || !gateRuns(config)) return undefined;
  if (!urlParses(probeDatabase)) return undefined;
  return outboxProbeOver(probeDatabase);
}

/** A socket-path URL the driver accepts is not one `URL` reads: the probe stays on the pool. */
function urlParses({ config, logger }: { config: DatabaseConfig; logger: Logger }): boolean {
  if (URL.canParse(config.url.trim())) return true;
  logger.warn("The outbox gate cannot open its own connection; it probes on the shared pool");
  return false;
}

/** Only a role that runs process managers, with the gate on, ever reads the probe. */
function gateRuns(config: EventingConfig): boolean {
  const mode = config.outboxDatabasePressure?.mode;
  return (
    config.consumersEnabled &&
    config.processManagerMode !== "producer-only" &&
    mode !== undefined &&
    mode !== "off"
  );
}

/**
 * The gate's probe on a connection nothing else uses, opened at the first reading. A probe on
 * the shared pool rides a session that just ran, and reads a busy database as calm (ADR-279).
 */
function outboxProbeOver({ config, logger }: { config: DatabaseConfig; logger: Logger }): {
  probe: () => Promise<void>;
  close: () => Promise<void>;
} {
  type Opened = {
    member: ReturnType<typeof buildPrisma>;
    store: PrismaProcessStore;
    /** When a probe last answered on it, by the monotonic clock. */
    answeredAt: number;
  };
  let opened: Opened | undefined;
  /** The last connection given up, until it has closed: two at the most are ever held. */
  let closing: Promise<void> | undefined;
  const open = (): Opened => {
    const url = new URL(config.url.trim());
    url.searchParams.set("connection_limit", "1");
    const member = buildPrisma({ config: { ...config, url: url.toString() }, logger });
    const store = PrismaProcessStore.create({ database: member.value });
    return { member, store, answeredAt: Number.NEGATIVE_INFINITY };
  };
  const drop = (stale: Opened): void => {
    opened = undefined;
    closing = Promise.resolve(stale.member.close?.())
      .catch(() => undefined)
      .finally(() => (closing = undefined));
  };
  return {
    probe: async () => {
      // Rejects, which reads as busy, rather than open one more connection beside a stuck one.
      if (closing !== undefined) throw new Error("the last probe's connection is still closing");
      opened ??= open();
      const using = opened;
      try {
        await within({ ms: probeLimitMs(using), work: using.store.probe() });
        using.answeredAt = performance.now();
      } catch (error) {
        // A probe that did not answer still holds its session: a later one takes a new one.
        if (opened === using) drop(using);
        throw error;
      }
    },
    close: async () => {
      if (opened) drop(opened);
      // Bounded, so a session stuck behind an unanswered probe never holds up a shutdown.
      await within({ ms: PROBE_CLOSE_MS, work: closing }).catch(() => undefined);
    },
  };
}

const PROBE_ANSWER_MS = 1_500;
/** For a probe that may have to open the session first, which a far database makes slow. */
const PROBE_CONNECT_MS = 10_000;
/** The pool closes a session idle for ten seconds, so a probe this late may open one again. */
const PROBE_SESSION_FRESH_MS = 5_000;
const PROBE_CLOSE_MS = 2_000;

/** Dropping a session that is still opening would start the next one from nothing, for good. */
function probeLimitMs({ answeredAt }: { answeredAt: number }): number {
  const isFresh = performance.now() - answeredAt <= PROBE_SESSION_FRESH_MS;
  return isFresh ? PROBE_ANSWER_MS : PROBE_CONNECT_MS;
}

/** The work, or a rejection once the time is up; the work itself is not cancelled. */
async function within<T>({ ms, work }: { ms: number; work: Promise<T> | undefined }): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([Promise.resolve(work) as Promise<T>, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The queue's blob sweep and the process managers' inbox/outbox retention. The
 * retention reaps by predicate across every process name, so it covers ones added later.
 */
function eventingMaintenance({
  redis,
  processStore,
}: {
  readonly redis: RedisConnection;
  readonly processStore: ProcessStore;
}): NonNullable<EventSourcingOptions["maintenance"]> {
  const sweeper = new BlobSweeper({ redis });
  return () => [
    createBlobMaintenancePipeline({
      cleanup: {
        sweep: () => sweeper.sweep(),
        deleteDispatchedBefore: (params) => processStore.deleteDispatchedBefore(params),
      },
    }),
    createProcessManagerMaintenancePipeline({
      retentionSweep: {
        deleteDispatchedOutboxBatch: (params) => processStore.deleteDispatchedOutboxBatch(params),
        deleteDeadOutboxBatch: (params) => processStore.deleteDeadOutboxBatch(params),
        deleteConsumedInboxBatch: (params) => processStore.deleteConsumedInboxBatch(params),
        metrics: OtelProcessRetentionMetricsAdapter.create(),
      },
    }),
  ];
}

/** The read-hint subscriber, publishing on this process's Redis (read-hints.feature). */
function readHintsOver(redis: RedisConnection): NonNullable<EventSourcingOptions["readHints"]> {
  return ({ hinted, declaredEventTypes }) =>
    createReadHintsPipeline({
      hinted,
      declaredEventTypes,
      publish: (channel, message) => redis.publish(channel, message),
    });
}

/**
 * One replay run's engine: the event log through the routed member, markers on a standalone
 * Redis connection sharing no socket with live traffic. A Cluster refuses replay's multi-key
 * operations (CROSSSLOT), as on main.
 */
function replayEngineOver({
  redis,
  clickhouse,
  privateTenants,
  eventLogIndex,
}: {
  readonly redis: RedisConnection;
  readonly clickhouse: ClickHouseQueryClient;
  readonly privateTenants: (() => AsyncIterable<string>) | undefined;
  readonly eventLogIndex: EventLogIdIndex | undefined;
}): NonNullable<EventSourcingOptions["replayEngine"]> {
  return ({ definitions, retentionPolicyResolver }) => {
    if (redis.isCluster) {
      throw new Error(
        "Replay requires a standalone Redis: a Cluster refuses its multi-key operations.",
      );
    }
    const connection = redis.duplicate();
    const logSource = upcastReplayEventSource({
      source: new EventingClickHouseReplayEventSource({
        clickhouse,
        lean: replayLeanOf(definitions),
        ...(eventLogIndex === undefined ? {} : { eventLogIndex }),
      }),
      upcasts: pipelineUpcastsOf(definitions),
    });
    const service = new ReplayService({
      eventSource:
        privateTenants === undefined
          ? logSource
          : unionReplayTenants({ source: logSource, listTenants: privateTenants }),
      redis: connection,
      ...(retentionPolicyResolver === undefined ? {} : { retentionPolicyResolver }),
      // Only replay steps drive this engine; each runs after the claims fill, old images gone.
      claims: eventSourcingClaimsIndex({ redis: connection, isReady: async () => true }),
    });
    return {
      service,
      close: async () => {
        connection.disconnect();
      },
    };
  };
}

/**
 * The declared upcasts, counted on the raw event log: the upcast-wrapped replay source answers
 * stored types as current ones (Alex, 2026-10-09).
 */
function upcastReaderOver({
  clickhouse,
  definitions,
}: {
  readonly clickhouse: ClickHouseQueryClient;
  readonly definitions: EventSourcing["definitions"];
}): EventUpcastReader {
  return EventUpcastReader.create({
    upcasts: pipelineUpcastsOf(definitions),
    coverage: new EventingClickHouseReplayEventSource({
      clickhouse,
      lean: replayLeanOf(definitions),
    }),
  });
}

/** Where this role appends: a producer refuses reads, a draining role reads the event log. */
function eventingEventStore(options: {
  readonly store: EventingStoreConfig;
  readonly processName: string;
  readonly retentionPolicyFor: EventLogRetentionPolicyLookup;
  readonly eventLog?: EventingEventLogMembers;
  readonly eventLogIndex: EventLogIdIndex | undefined;
}): EventStore {
  if (options.store.kind === "producer-only") {
    return EventStoreProducerOnly.create({ processName: options.processName });
  }
  const eventLog = options.eventLog;
  if (!eventLog) {
    throw new Error(
      `${options.processName} drains the event log, which needs this process's ClickHouse member.`,
    );
  }

  const retention = createEventingRetentionConfiguration({
    defaultRetentionDays: options.store.defaultRetentionDays,
  });
  return EventingClickHouseEventStore.create({
    repository: EventingClickHouseEventRepository.create({
      resolveClient: eventingClickHouseResolver(eventLog.clickhouse),
      retention,
      erasureClient: eventLog.clickhouse,
      ...(eventLog.organizationOf === undefined ? {} : { organizationOf: eventLog.organizationOf }),
      ...(options.eventLogIndex === undefined ? {} : { eventLogIndex: options.eventLogIndex }),
    }),
    retention,
    retentionPolicyFor: options.retentionPolicyFor,
    ...(options.store.classifyEventLogRetention === undefined
      ? {}
      : { classifyEventLogRetention: options.store.classifyEventLogRetention }),
  });
}

/** The aggregate index the event log's reads consult: only once the composition says when. */
function eventLogIndexOf({
  eventLog,
  eventLogIndexReadiness,
}: {
  readonly eventLog?: EventingEventLogMembers;
  readonly eventLogIndexReadiness?: EventLogIndexReadiness;
}): EventLogIdIndex | undefined {
  if (eventLog === undefined || eventLogIndexReadiness === undefined) return undefined;
  return { reader: eventLog.clickhouse, readiness: eventLogIndexReadiness };
}

/** One event by id over the event log, whichever store this role appends through. */
function eventingReadSeat({
  eventLog,
  eventLogIndex,
}: {
  readonly eventLog: EventingEventLogMembers;
  readonly eventLogIndex: EventLogIdIndex | undefined;
}): EventReadSeat {
  return EventLogReadSeat.create({
    repository: EventingClickHouseEventRepository.createForEventReads({
      resolveClient: eventingClickHouseResolver(eventLog.clickhouse),
      ...(eventLogIndex === undefined ? {} : { eventLogIndex }),
    }),
  });
}

/**
 * Adapts the routed process member to Eventing's tenant-resolved client. The
 * read runs where the caller names its row type — the only point at which this
 * seam knows what it reads back, and where every caller awaits it, once.
 */
function eventingClickHouseResolver(
  clickhouse: ClickHouseQueryClient,
): EventingClickHouseClientResolver {
  return (tenantId) =>
    Promise.resolve({
      query: (request) =>
        Promise.resolve({
          json: <Row>() =>
            clickhouse
              .query<Row>({
                tenantId,
                sql: request.query,
                ...(request.query_params === undefined ? {} : { params: request.query_params }),
                ...(request.SKIP_COLD_SCAN_CHECK === true ? { SKIP_COLD_SCAN_CHECK: true } : {}),
                ...(request.tenantIds === undefined ? {} : { tenantIds: request.tenantIds }),
              })
              .then((result) => result.rows),
        }),
      insert: (request) =>
        clickhouse.insert({
          tenantId,
          table: request.table,
          rows: request.values,
          settings: request.clickhouse_settings,
          ...(request.tenantIds === undefined ? {} : { tenantIds: request.tenantIds }),
        }),
    });
}

/** The Group Queue this role dispatches through, as Eventing's queue port. */
function eventingQueueFactory(options: {
  readonly queue: EventingGroupQueueConfig;
  readonly redis: RedisConnection;
  readonly consumersEnabled: boolean;
}): EventSourcingOptions["queueFactory"] {
  const dependencies = GroupQueueDependenciesAdapter.create({
    redis: options.redis,
    context: ProcessQueueContext.create(),
    ...(options.queue.policy === undefined ? {} : { policy: options.queue.policy }),
    ...(options.queue.storage === undefined ? {} : { storage: options.queue.storage }),
  }).dependencies();

  return createEventingGroupQueueFactory({
    dependencies,
    consumersEnabled: options.consumersEnabled,
    listedConsumer: true,
  });
}

/**
 * The process's own log context, carried onto the queue and restored around a
 * handler, so a job's lines name the trace, project and person the send did.
 * Queue-owned spans link themselves; only the logged fields are restored here.
 */
class ProcessQueueContext implements GroupQueueContext {
  static create(): ProcessQueueContext {
    return new ProcessQueueContext();
  }

  private constructor() {}

  capture(): GroupQueueContextMetadata {
    const metadata = getJobContextMetadata();
    return {
      traceId: metadata.traceId,
      parentSpanId: metadata.parentSpanId,
      organizationId: metadata.organizationId,
      projectId: metadata.projectId,
      userId: metadata.userId,
      queueDispatchScopeKey: metadata.queueDispatchScopeKey,
    };
  }

  run<Result>(
    metadata: GroupQueueContextMetadata | undefined,
    operation: () => Promise<Result>,
  ): Promise<Result> {
    return runWithContext(createContextFromJobData(metadata), operation);
  }
}
