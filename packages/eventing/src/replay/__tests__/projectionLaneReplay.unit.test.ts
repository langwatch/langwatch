/** Spec: specs/upgrade/projection-replay-step.feature. */
import type * as Observability from "@langwatch/observability";
import { memoryRedisDouble, memoryRedisStore } from "@langwatch/test-harness/client-doubles/redis";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Event } from "../../domain/types.ts";
import type { FoldProjectionDefinition } from "../../projections/foldProjection.types.ts";
import type { MapProjectionDefinition } from "../../projections/mapProjection.types.ts";
import { sealFoldProjection, sealMapProjection } from "../../projections/sealedProjection.ts";
import type { RetentionPolicyResolver } from "../../runtime.types.ts";
import {
  ProjectionLaneNotFoundError,
  projectionLaneReplayer,
  unionReplayTenants,
} from "../projectionLaneReplay.ts";
import { IDLE_REPLAY_CLAIMS_INDEX } from "../replayClaimsIndex.ts";
import {
  CUTOFF_KEY_PREFIX,
  REPLAY_CURSOR_SKEW_MARGIN_MS,
  REPLAY_LEASE_RENEW_MS,
  REPLAY_LEASE_TTL_SECONDS,
} from "../replayConstants.ts";
import {
  AGGREGATE_PAGE,
  MAX_UNFINISHED_PAGED_ATTEMPTS,
  pageAggregateEvents,
} from "../replayEngine.ts";
import type {
  CutoffInfo,
  DiscoveredAggregateWithEventTypes,
  OccurredAtBounds,
  ReplayEvent,
  ReplayEventSource,
} from "../replayEventSource.ts";
import { aggregateKey } from "../replayMarkers.ts";
import type { ReplayProjections } from "../replayProjections.ts";
import { ReplayService } from "../replayService.ts";
import type {
  RegisteredFoldProjection,
  RegisteredMapProjection,
  ReplayPagingLedger,
} from "../types.ts";

/** What the lane replay logs to the worker's log; every other logger stays real. */
const laneLog = vi.hoisted(() => [] as { fields: Record<string, unknown>; message: string }[]);
vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof Observability>();
  const record = (fields: Record<string, unknown>, message: string) =>
    void laneLog.push({ fields, message });
  return {
    ...actual,
    createLogger: (name: string, options?: Parameters<typeof actual.createLogger>[1]) =>
      name === "langwatch:event-sourcing:projection-lane-replay"
        ? { info: record, warn: record }
        : actual.createLogger(name, options),
  };
});

const PAUSED_SET_KEY = "{event-sourcing/jobs}:gq:paused-jobs";
const LANE = "directoryMembers";
const PAUSE_KEY = `global/projection/${LANE}`;
const MAP_LANE = "directoryMemberRows";
const FROM_START = "1970-01-01T00:00:00Z";
const BASE_MS = 1_700_000_000_000;
/** Rows a map accumulator buffers before it drains mid-stream (replayExecutor write batch). */
const MAP_DRAIN_ROWS = 5000;

type Matching = { eventTypes: readonly string[]; sinceMs?: number; tenantId?: string };

/** The owner's log, answering the reads the engine makes; records whether the lane was paused. */
class SeededLog implements ReplayEventSource {
  readonly pausedAtCutoff: boolean[] = [];
  readonly discoveredFor: (string | undefined)[] = [];
  onCutoff: () => void = () => undefined;
  constructor(
    readonly events: ReplayEvent[],
    private readonly pausedNow: () => Promise<boolean>,
  ) {}

  protected matching({ eventTypes, sinceMs, tenantId }: Matching): ReplayEvent[] {
    return this.events.filter(
      (event) =>
        eventTypes.includes(event.type) &&
        (sinceMs === undefined || event.timestamp >= sinceMs) &&
        (tenantId === undefined || event.tenantId === tenantId),
    );
  }

  async discoverAffectedAggregates(input: Matching): Promise<DiscoveredAggregateWithEventTypes[]> {
    this.discoveredFor.push(input.tenantId);
    const byKey = new Map<string, DiscoveredAggregateWithEventTypes>();
    for (const event of this.matching(input)) {
      byKey.set(aggregateKey(event), {
        tenantId: event.tenantId,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        eventTypes: [event.type],
      });
    }
    return [...byKey.values()];
  }

  async countEventsForAggregates(input: Matching): Promise<number> {
    return this.matching(input).length;
  }

  async getBoundedCutoffs(input: {
    tenantId: string;
    aggregateIds: string[];
    eventTypes: readonly string[];
  }): Promise<{
    cutoffs: Map<string, CutoffInfo>;
    occurredAtBounds: OccurredAtBounds | undefined;
  }> {
    this.pausedAtCutoff.push(await this.pausedNow());
    this.onCutoff();
    const cutoffs = new Map<string, CutoffInfo>();
    const selected = this.ofAggregates(input);
    for (const event of selected) {
      const current = cutoffs.get(aggregateKey(event));
      if (!current || event.timestamp > current.timestamp) {
        cutoffs.set(aggregateKey(event), { timestamp: event.timestamp, eventId: event.id });
      }
    }
    if (selected.length === 0) return { cutoffs, occurredAtBounds: undefined };
    const occurred = selected.map((event) => event.occurredAt);
    return {
      cutoffs,
      occurredAtBounds: { minMs: Math.min(...occurred), maxMs: Math.max(...occurred) },
    };
  }

  async streamEventsForAggregates(input: {
    tenantId: string;
    aggregateIds: string[];
    eventTypes: readonly string[];
    cutoffs: Map<string, CutoffInfo>;
    onEvent: (event: ReplayEvent) => void | Promise<void>;
  }): Promise<{ eventsApplied: number }> {
    const selected = this.ofAggregates(input).filter((event) => {
      const cutoff = input.cutoffs.get(aggregateKey(event));
      return cutoff !== undefined && event.timestamp <= cutoff.timestamp;
    });
    for (const event of selected) await input.onEvent(event);
    return { eventsApplied: selected.length };
  }

  async loadAggregateEvents(input: {
    tenantId: string;
    aggregateIds: string[];
    eventTypes: readonly string[];
    maxCutoff: CutoffInfo;
    cursor?: CutoffInfo;
    batchSize: number;
  }): Promise<ReplayEvent[]> {
    return this.ofAggregates(input)
      .filter((event) => event.timestamp <= input.maxCutoff.timestamp)
      .filter((event) => input.cursor === undefined || event.timestamp > input.cursor.timestamp)
      .slice(0, input.batchSize);
  }

  private ofAggregates(input: {
    tenantId: string;
    aggregateIds: string[];
    eventTypes: readonly string[];
  }): ReplayEvent[] {
    return this.matching(input)
      .filter((event) => input.aggregateIds.includes(event.aggregateId))
      .toSorted((a, b) => a.timestamp - b.timestamp);
  }
}

/** The same log, able to list the tenants holding a lane's events. */
class TenantListingLog extends SeededLog {
  /** The tenants the shared server holds; absent, every tenant in the log. */
  sharedTenants: readonly string[] | undefined;

  async discoverTenants(input: Matching): Promise<string[]> {
    const listed = this.matching(input).map((event) => event.tenantId);
    const shared = this.sharedTenants;
    return [...new Set(listed)].filter((t) => !shared || shared.includes(t)).toSorted();
  }
}

/** The tenant directory's privately routed tenants, one page at a time. */
async function* directoryListing(pages: readonly (readonly string[])[]): AsyncIterable<string> {
  for (const page of pages) yield* page;
}

function seededEvent({
  n,
  aggregateId,
  tenantId = "tenant-1",
  at = BASE_MS + n,
}: {
  n: number;
  aggregateId: string;
  tenantId?: string;
  at?: number;
}): ReplayEvent {
  return {
    id: `event-${n}`,
    aggregateId,
    aggregateType: "directory",
    tenantId,
    createdAt: at,
    timestamp: at,
    occurredAt: at,
    type: "directory.member_added",
    version: "2026-10-01",
    idempotencyKey: `event-${n}`,
    data: {},
  };
}

/** A fold lane whose read model is an in-memory map of member counts per aggregate. */
function foldLane({
  name,
  pauseKey,
  readModel,
  writes,
  retention,
  stamped = new Map(),
}: {
  name: string;
  pauseKey: string;
  readModel: Map<string, number>;
  writes: { count: number };
  retention?: RetentionPolicyResolver;
  stamped?: Map<string, unknown>;
}): RegisteredFoldProjection {
  const definition: FoldProjectionDefinition<{ members: number }, Event> = {
    name,
    version: "v1",
    eventTypes: ["directory.member_added"],
    LastEventOccurredAtKey: "LastEventOccurredAt",
    init: () => ({ members: 0 }),
    apply: (state) => ({ members: state.members + 1 }),
    store: {
      store: async (state, context) => {
        writes.count++;
        readModel.set(context.aggregateId, state.members);
        stamped.set(context.aggregateId, context.retentionPolicy);
      },
      get: async () => ({ kind: "empty" as const }),
    },
  };
  return {
    projectionName: name,
    pipelineName: "global",
    aggregateType: "directory",
    source: "global",
    pauseKey,
    kind: "fold",
    ...(retention === undefined ? {} : { retentionPolicyResolver: retention }),
    ...sealFoldProjection(definition),
  };
}

/** A map lane appending one row per member added, in the order it writes them. */
function mapLane({
  rows,
  appendFailure,
}: {
  rows: string[];
  appendFailure?: () => Error;
}): RegisteredMapProjection {
  const definition: MapProjectionDefinition<string, Event> = {
    name: MAP_LANE,
    eventTypes: ["directory.member_added"],
    map: (event) => event.id,
    store: {
      append: async (row) => {
        if (appendFailure) throw appendFailure();
        rows.push(row);
      },
    },
  };
  return {
    projectionName: MAP_LANE,
    pipelineName: "global",
    aggregateType: "directory",
    source: "global",
    pauseKey: `global/handler/${MAP_LANE}`,
    kind: "map",
    ...sealMapProjection(definition),
  };
}

/** Two tenants' events, a log that lists them, and a lane whose pipeline declares retention. */
function setUpTwoTenants({
  sharedTenants,
  directoryPages,
}: {
  sharedTenants?: readonly string[];
  directoryPages?: readonly (readonly string[])[];
} = {}) {
  const redis = memoryRedisDouble({
    script: { hdel: async () => 0, hlen: async () => 0, lpush: async () => 0 },
  });
  const readModel = new Map<string, number>();
  const stamped = new Map<string, unknown>();
  const retention: RetentionPolicyResolver = {
    resolve: async (tenantId) => ({ days: tenantId === "tenant-1" ? 30 : 90 }),
  };
  const log = new TenantListingLog(
    [
      seededEvent({ n: 1, aggregateId: "directory-a", tenantId: "tenant-1" }),
      seededEvent({ n: 2, aggregateId: "directory-b", tenantId: "tenant-2" }),
      seededEvent({ n: 3, aggregateId: "directory-b", tenantId: "tenant-2" }),
    ],
    async () => (await redis.smembers(PAUSED_SET_KEY)).includes(PAUSE_KEY),
  );
  log.sharedTenants = sharedTenants;
  const lane = foldLane({
    name: LANE,
    pauseKey: PAUSE_KEY,
    readModel,
    writes: { count: 0 },
    retention,
    stamped,
  });
  const replayer = projectionLaneReplayer({
    service: new ReplayService({
      claims: IDLE_REPLAY_CLAIMS_INDEX,
      eventSource:
        directoryPages === undefined
          ? log
          : unionReplayTenants({
              source: log,
              listTenants: () => directoryListing(directoryPages),
            }),
      redis,
    }),
    projections: { projections: [lane], mapProjections: [], stateProjections: [] },
  });
  const tenantsDone: { tenantId: string; replayedThrough: string }[] = [];
  const onTenantComplete = (done: { tenantId: string; replayedThrough: string }) =>
    void tenantsDone.push(done);
  return { redis, readModel, stamped, log, replayer, tenantsDone, onTenantComplete };
}

function setUp({
  mapAppendFailure,
  retention,
}: { mapAppendFailure?: () => Error; retention?: RetentionPolicyResolver } = {}) {
  const store = memoryRedisStore();
  const hdel = async (key: unknown, ...fields: unknown[]) => {
    const hash = store.hashes.get(String(key));
    return fields.filter((field) => hash?.delete(String(field))).length;
  };
  const redis = memoryRedisDouble({
    store,
    script: { hdel, hlen: async () => 0, lpush: async () => 0 },
  });
  const readModel = new Map<string, number>();
  const otherReadModel = new Map<string, number>();
  const writes = { count: 0 };
  const mapRows: string[] = [];
  const log = new SeededLog(
    [
      seededEvent({ n: 1, aggregateId: "directory-a" }),
      seededEvent({ n: 2, aggregateId: "directory-a" }),
      seededEvent({ n: 3, aggregateId: "directory-b" }),
    ],
    async () => (await redis.smembers(PAUSED_SET_KEY)).includes(PAUSE_KEY),
  );
  const projections: ReplayProjections = {
    projections: [
      foldLane({ name: LANE, pauseKey: PAUSE_KEY, readModel, writes, retention }),
      foldLane({
        name: "otherLane",
        pauseKey: "global/projection/otherLane",
        readModel: otherReadModel,
        writes: { count: 0 },
      }),
    ],
    mapProjections: [mapLane({ rows: mapRows, appendFailure: mapAppendFailure })],
    stateProjections: [],
  };
  const replayer = projectionLaneReplayer({
    service: new ReplayService({ eventSource: log, redis, claims: IDLE_REPLAY_CLAIMS_INDEX }),
    projections,
  });
  return { redis, store, readModel, otherReadModel, writes, mapRows, log, replayer };
}

/** Three more aggregates of one event each, so a batch of five splits unevenly. */
function seedThreeMore(log: SeededLog): void {
  log.events.push(
    seededEvent({ n: 4, aggregateId: "directory-c" }),
    seededEvent({ n: 5, aggregateId: "directory-d" }),
    seededEvent({ n: 6, aggregateId: "directory-e" }),
  );
}

/** Tenant 1's one event and tenant 2's more than a drain's worth, so both share one batch. */
function seedHeavyTenantBesideLight(log: SeededLog): void {
  log.events.length = 0;
  log.events.push(
    seededEvent({ n: 1, aggregateId: "directory-a", tenantId: "tenant-1" }),
    ...Array.from({ length: MAP_DRAIN_ROWS + 10 }, (_, i) =>
      seededEvent({ n: 2 + i, aggregateId: "directory-b", tenantId: "tenant-2" }),
    ),
  );
}

/** One aggregate's `count` events alone in the log, so every batch holds it alone. */
function seedLoneAggregate(log: SeededLog, count = 2): void {
  log.events.length = 0;
  log.events.push(
    ...Array.from({ length: count }, (_, i) =>
      seededEvent({ n: 1 + i, aggregateId: "directory-a" }),
    ),
  );
}

/** The events each paged read returned, as a count per page. */
function recordPages(log: SeededLog): { pages: number[] } {
  const load = log.loadAggregateEvents.bind(log);
  const pages: number[] = [];
  log.loadAggregateEvents = async (input) => {
    const events = await load(input);
    pages.push(events.length);
    return events;
  };
  return { pages };
}

/** The step's report as the paging ledger: kept across runs, as the upgrade ledger keeps it. */
function keptPaging(): ReplayPagingLedger & { unfinished: Map<string, number> } {
  const unfinished = new Map<string, number>();
  return {
    unfinished,
    started: async ({ key }) => void unfinished.set(key, (unfinished.get(key) ?? 0) + 1),
    finished: ({ key }) => void unfinished.set(key, 0),
  };
}

const KEY_A = "tenant-1:directory:directory-a";

/** ClickHouse's refusal for one statement over its own memory limit, as the client raises it. */
const queryMemoryLimitError = () =>
  Object.assign(
    new Error(
      "Query memory limit exceeded: would use 4.76 GiB (attempt to allocate chunk of 4.00 MiB), maximum: 4.66 GiB",
    ),
    { code: "241" },
  );

/** Fails the log's event query for any batch over `maxAggregates`, after `eventsFirst` events. */
function failStreamsAbove({
  log,
  maxAggregates,
  eventsFirst = 0,
  failure = queryMemoryLimitError,
}: {
  log: SeededLog;
  maxAggregates: number;
  eventsFirst?: number;
  failure?: () => Error;
}): { streamed: number[] } {
  const stream = log.streamEventsForAggregates.bind(log);
  const streamed: number[] = [];
  log.streamEventsForAggregates = async (input) => {
    streamed.push(input.aggregateIds.length);
    if (input.aggregateIds.length <= maxAggregates) return stream(input);
    let yielded = 0;
    await stream({
      ...input,
      onEvent: async (event) => {
        if (yielded >= eventsFirst) throw failure();
        yielded++;
        await input.onEvent(event);
      },
    });
    throw failure();
  };
  return { streamed };
}

describe("projectionLaneReplayer", () => {
  describe("given an empty read model and a seeded owner's log", () => {
    /** @scenario "A replay step fills an empty read model from its owner's log" */
    it("fills the named lane from the whole log and no other lane", async () => {
      const { readModel, otherReadModel, replayer } = setUp();

      const result = await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(Object.fromEntries(readModel)).toEqual({ "directory-a": 2, "directory-b": 1 });
      expect(otherReadModel.size).toBe(0);
      expect(result).toMatchObject({
        lane: LANE,
        kind: "fold",
        aggregatesReplayed: 2,
        totalEvents: 3,
      });
      expect(Date.parse(result.replayedThrough)).toBeGreaterThan(BASE_MS);
    });
  });

  describe("given a replay of the lane runs", () => {
    const LEASE_PREFIX = `projection-replay:live:${LANE}:`;
    const leaseIn = (store: ReturnType<typeof memoryRedisStore>) =>
      [...store.strings.keys()].find((key) => key.startsWith(LEASE_PREFIX));

    /** Runs `during` once, while the replay streams its batch, between its marks and its writes. */
    function whileStreaming({ log, during }: { log: SeededLog; during: () => Promise<void> }) {
      const stream = log.streamEventsForAggregates.bind(log);
      log.streamEventsForAggregates = async (input) => {
        await during();
        return stream(input);
      };
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario "A killed replay stops holding live folds back once its lease lapses" */
    it("holds a short-lived lease of its own while it runs and drops it at the end", async () => {
      const { store, log, replayer } = setUp();
      let heldTtlMs: number | undefined;
      whileStreaming({
        log,
        during: async () => void (heldTtlMs = store.expiries.get(leaseIn(store) ?? "")),
      });

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(heldTtlMs).toBe(REPLAY_LEASE_TTL_SECONDS * 1000);
      expect(leaseIn(store)).toBeUndefined();
    });

    /** @scenario "A replay whose lease lapsed never starts another write" */
    it("stops before writing once its lease lapsed, and clears the batch's markers", async () => {
      const { store, log, readModel, replayer } = setUp();
      whileStreaming({ log, during: async () => void store.strings.delete(leaseIn(store)!) });

      await expect(
        replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false }),
      ).rejects.toThrow("lease lapsed");

      expect(readModel.size).toBe(0);
      expect(store.hashes.get(`${CUTOFF_KEY_PREFIX}${LANE}`)?.size ?? 0).toBe(0);
    });

    /** @scenario "A replay whose lease lapsed never starts another write" */
    it("stops before the store call when the lease lapses while the write resolves retention", async () => {
      let lapse = () => {};
      const { store, readModel, replayer } = setUp({
        retention: { resolve: async () => (lapse(), { days: 30 }) },
      });
      lapse = () => void store.strings.delete(leaseIn(store)!);

      await expect(
        replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false }),
      ).rejects.toThrow("lease lapsed");
      expect(readModel.size).toBe(0);
    });

    /** @scenario "A replay whose lease lapsed never starts another write" */
    it("still refuses to write when a lease that lapsed is set again before the write", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const { store, log, readModel, replayer } = setUp();
      whileStreaming({
        log,
        during: async () => {
          const lease = leaseIn(store)!;
          store.strings.delete(lease);
          await vi.advanceTimersByTimeAsync(REPLAY_LEASE_RENEW_MS);
          store.strings.set(lease, "1");
        },
      });

      await expect(
        replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false }),
      ).rejects.toThrow("lease lapsed");
      expect(readModel.size).toBe(0);
    });

    /** @scenario "A replay whose lease lapsed never starts another write" */
    it("renews its lease in the background while a long read runs, then writes", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const { store, log, readModel, replayer } = setUp();
      const ttls: number[] = [];
      whileStreaming({
        log,
        during: async () => {
          const lease = leaseIn(store)!;
          for (let tick = 0; tick < 3; tick++) {
            store.expiries.delete(lease);
            await vi.advanceTimersByTimeAsync(REPLAY_LEASE_RENEW_MS);
            ttls.push(store.expiries.get(lease) ?? 0);
          }
        },
      });

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(ttls).toEqual([1, 2, 3].map(() => REPLAY_LEASE_TTL_SECONDS * 1000));
      expect(Object.fromEntries(readModel)).toEqual({ "directory-a": 2, "directory-b": 1 });
    });
  });

  describe("given a lane already replayed through a cursor", () => {
    /** @scenario "A second run with nothing new in the log changes nothing" */
    it("rebuilds nothing when it resumes from the returned cursor", async () => {
      const { readModel, writes, replayer } = setUp();
      const first = await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });
      const filled = Object.fromEntries(readModel);
      const writesAfterFirst = writes.count;

      const second = await replayer.replayLane({
        lane: LANE,
        since: first.replayedThrough,
        dryRun: false,
      });

      expect(second.aggregatesReplayed).toBe(0);
      expect(writes.count).toBe(writesAfterFirst);
      expect(Object.fromEntries(readModel)).toEqual(filled);
    });
  });

  describe("when the lane is replayed", () => {
    /** @scenario "The lane's live delivery is paused while it replays and resumes after" */
    it("pauses the lane's live delivery for the batch and resumes it after", async () => {
      const { redis, log, replayer } = setUp();

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(log.pausedAtCutoff).toEqual([true]);
      expect(await redis.smembers(PAUSED_SET_KEY)).not.toContain(PAUSE_KEY);
    });
  });

  describe("when the named lane is declared by no registered pipeline", () => {
    /** @scenario "A lane no registered pipeline declares is refused by name" */
    it("refuses the run naming the lane", async () => {
      const { replayer } = setUp();

      await expect(
        replayer.replayLane({ lane: "missingLane", since: FROM_START, dryRun: false }),
      ).rejects.toMatchObject({
        code: new ProjectionLaneNotFoundError({ lane: "x" }).code,
        lane: "missingLane",
      });
    });
  });

  describe("given an owner's log listing two tenants", () => {
    /** @scenario "A lane is replayed one tenant at a time" */
    it("discovers and replays each tenant on its own", async () => {
      const { log, readModel, replayer } = setUpTwoTenants();

      const result = await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(log.discoveredFor).toEqual(["tenant-1", "tenant-2"]);
      expect(Object.fromEntries(readModel)).toEqual({ "directory-a": 1, "directory-b": 2 });
      expect(result).toMatchObject({ aggregatesReplayed: 2, totalEvents: 3 });
    });

    /** @scenario "Each completed tenant is saved with the cursor its run completes through" */
    it("reports each completed tenant with the run's cursor", async () => {
      const { replayer, tenantsDone, onTenantComplete } = setUpTwoTenants();

      const result = await replayer.replayLane({
        lane: LANE,
        since: FROM_START,
        dryRun: false,
        onTenantComplete,
      });

      expect(tenantsDone).toEqual([
        { tenantId: "tenant-1", replayedThrough: result.replayedThrough },
        { tenantId: "tenant-2", replayedThrough: result.replayedThrough },
      ]);
    });

    /** @scenario "A run resumed after an interruption skips the tenants it completed" */
    it("replays only the tenants after the last one done, through the interrupted cursor", async () => {
      const { log, readModel, replayer } = setUpTwoTenants();
      const resume = { replayedThrough: "2026-10-08T09:00:00Z", afterTenant: "tenant-1" };

      const result = await replayer.replayLane({
        lane: LANE,
        since: FROM_START,
        dryRun: false,
        resume,
      });

      expect(log.discoveredFor).toEqual(["tenant-2"]);
      expect(Object.fromEntries(readModel)).toEqual({ "directory-b": 2 });
      expect(result.replayedThrough).toBe(resume.replayedThrough);
    });

    /** @scenario "A worker stop ends the replay without finishing it" */
    it("stops mid-batch, unpauses the lane and completes no tenant", async () => {
      const { redis, log, readModel, replayer, tenantsDone, onTenantComplete } = setUpTwoTenants();
      const stop = new AbortController();
      log.onCutoff = () => stop.abort(new Error("worker stopping"));

      await expect(
        replayer.replayLane({
          lane: LANE,
          since: FROM_START,
          dryRun: false,
          signal: stop.signal,
          onTenantComplete,
        }),
      ).rejects.toThrow("worker stopping");

      expect(log.discoveredFor).toEqual(["tenant-1"]);
      expect(tenantsDone).toEqual([]);
      expect(readModel.size).toBe(0);
      expect(await redis.smembers(PAUSED_SET_KEY)).not.toContain(PAUSE_KEY);
    });

    /** @scenario "A replayed lane stamps the retention its pipeline declares" */
    it("stamps each tenant's rows with the pipeline's retention", async () => {
      const { stamped, replayer } = setUpTwoTenants();

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(Object.fromEntries(stamped)).toEqual({
        "directory-a": { days: 30 },
        "directory-b": { days: 90 },
      });
    });
  });

  describe("given a tenant the shared log does not list but the tenant directory does", () => {
    /** @scenario "A tenant held only on a private dataplane is replayed" */
    it("discovers and replays it beside the shared log's tenants", async () => {
      const { log, readModel, replayer } = setUpTwoTenants({
        sharedTenants: ["tenant-1"],
        directoryPages: [["tenant-2"]],
      });

      const result = await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(log.discoveredFor).toEqual(["tenant-1", "tenant-2"]);
      expect(Object.fromEntries(readModel)).toEqual({ "directory-a": 1, "directory-b": 2 });
      expect(result).toMatchObject({ aggregatesReplayed: 2, totalEvents: 3 });
    });
  });

  describe("given a listed tenant whose organisation the router does not know", () => {
    /** @scenario "A tenant with no known organisation is skipped and the replay finishes" */
    it("skips that tenant and replays every other one", async () => {
      const { log, readModel, replayer, tenantsDone, onTenantComplete } = setUpTwoTenants({
        sharedTenants: ["tenant-1", "tenant-2"],
        directoryPages: [["ghost-org"]],
      });
      const discover = log.discoverAffectedAggregates.bind(log);
      log.discoverAffectedAggregates = async (input) => {
        if (input.tenantId !== "ghost-org") return discover(input);
        const unknown = new Error('tenant "ghost-org" has no known organisation');
        unknown.name = "UnknownTenantError";
        throw unknown;
      };

      const result = await replayer.replayLane({
        lane: LANE,
        since: FROM_START,
        dryRun: false,
        onTenantComplete,
      });

      expect(Object.fromEntries(readModel)).toEqual({ "directory-a": 1, "directory-b": 2 });
      expect(result).toMatchObject({ aggregatesReplayed: 2, totalEvents: 3 });
      expect(tenantsDone.map((done) => done.tenantId)).toEqual([
        "ghost-org",
        "tenant-1",
        "tenant-2",
      ]);
    });
  });

  describe("given a tenant both the shared log and the tenant directory list", () => {
    /** @scenario "A tenant listed by both the shared log and the tenant directory is replayed once" */
    it("discovers and replays it once", async () => {
      const { log, readModel, replayer } = setUpTwoTenants({
        directoryPages: [["tenant-2"], ["tenant-2"]],
      });

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(log.discoveredFor).toEqual(["tenant-1", "tenant-2"]);
      expect(Object.fromEntries(readModel)).toEqual({ "directory-a": 1, "directory-b": 2 });
    });
  });

  describe("given an owner's log that cannot list its tenants", () => {
    /** @scenario "A log that cannot list its tenants is replayed in one pass" */
    it("discovers every tenant in one pass", async () => {
      const { log, replayer } = setUp();

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(log.discoveredFor).toEqual([undefined]);
    });
  });

  describe("when a run completes", () => {
    /** @scenario "The cursor a run completes through allows for a lagging clock" */
    it("reports a cursor behind the clock by the skew margin, so a late stamp is replayed next", async () => {
      const { log, readModel, replayer } = setUpTwoTenants();
      const startedAt = Date.now();

      const first = await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });
      const cursorMs = Date.parse(first.replayedThrough);
      expect(cursorMs).toBeGreaterThanOrEqual(startedAt - REPLAY_CURSOR_SKEW_MARGIN_MS);
      expect(cursorMs).toBeLessThanOrEqual(Date.now() - REPLAY_CURSOR_SKEW_MARGIN_MS);

      const lagging = seededEvent({ n: 4, aggregateId: "directory-a", at: startedAt - 60_000 });
      log.events.push(lagging);
      const second = await replayer.replayLane({
        lane: LANE,
        since: first.replayedThrough,
        dryRun: false,
      });

      expect(second.aggregatesReplayed).toBe(1);
      expect(readModel.get("directory-a")).toBe(2);
    });
  });

  describe("given a batch whose event query outgrows ClickHouse's per-query memory limit", () => {
    /** @scenario "A batch over the query memory limit is split until it fits" */
    it("replays the batch as halves and folds each aggregate as a clean replay does", async () => {
      const clean = setUp();
      await clean.replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });
      const { log, readModel, replayer } = setUp();
      const { streamed } = failStreamsAbove({ log, maxAggregates: 1 });

      const result = await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(streamed).toEqual([2, 1, 1]);
      expect(Object.fromEntries(readModel)).toEqual(Object.fromEntries(clean.readModel));
      expect(result).toMatchObject({ aggregatesReplayed: 2, totalEvents: 3 });
    });

    /** @scenario "A batch over the query memory limit is split until it fits" */
    it("splits an odd batch again until every part fits, larger half first", async () => {
      const clean = setUp();
      seedThreeMore(clean.log);
      await clean.replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });
      const { log, readModel, replayer } = setUp();
      seedThreeMore(log);
      const { streamed } = failStreamsAbove({ log, maxAggregates: 1 });

      const result = await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(streamed).toEqual([5, 3, 2, 1, 1, 1, 2, 1, 1]);
      expect(Object.fromEntries(readModel)).toEqual(Object.fromEntries(clean.readModel));
      expect(result).toMatchObject({ aggregatesReplayed: 5, totalEvents: 6 });
    });

    /** @scenario "A batch over the query memory limit is split until it fits" */
    it("clears the failed batch's markers before its halves run", async () => {
      const { log, store, replayer } = setUp();
      failStreamsAbove({ log, maxAggregates: 1 });
      const stream = log.streamEventsForAggregates.bind(log);
      const markedAtStream: string[][] = [];
      log.streamEventsForAggregates = async (input) => {
        markedAtStream.push([...(store.hashes.get(`${CUTOFF_KEY_PREFIX}${LANE}`)?.keys() ?? [])]);
        return stream(input);
      };

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(markedAtStream).toEqual([
        ["tenant-1:directory:directory-a", "tenant-1:directory:directory-b"],
        ["tenant-1:directory:directory-a"],
        ["tenant-1:directory:directory-b"],
      ]);
    });

    /** @scenario "A worker stop between the halves of a split batch ends the replay" */
    it("stops before the second half once the first half completes", async () => {
      const { redis, log, readModel, replayer } = setUp();
      const { streamed } = failStreamsAbove({ log, maxAggregates: 1 });
      const stop = new AbortController();

      await expect(
        replayer.replayLane({
          lane: LANE,
          since: FROM_START,
          dryRun: false,
          signal: stop.signal,
          onBatchComplete: () => stop.abort(new Error("worker stopping")),
        }),
      ).rejects.toThrow("worker stopping");

      expect(streamed).toEqual([2, 1]);
      expect(Object.fromEntries(readModel)).toEqual({ "directory-a": 2 });
      expect(await redis.smembers(PAUSED_SET_KEY)).not.toContain(PAUSE_KEY);
    });

    /** @scenario "A batch that hits the query memory limit mid-stream is not applied twice" */
    it("writes nothing of the failed attempt when the limit lands after some events", async () => {
      const clean = setUp();
      await clean.replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });
      const { log, readModel, writes, replayer } = setUp();
      failStreamsAbove({ log, maxAggregates: 1, eventsFirst: 1 });

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(Object.fromEntries(readModel)).toEqual(Object.fromEntries(clean.readModel));
      expect(writes.count).toBe(clean.writes.count);
    });

    /** @scenario "A lone aggregate over the query memory limit is replayed in pages" */
    it("pages each lone aggregate still over the limit and folds it as a clean replay does", async () => {
      const clean = setUp();
      await clean.replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });
      const { log, readModel, replayer } = setUp();
      const { streamed } = failStreamsAbove({ log, maxAggregates: 0 });
      const { pages } = recordPages(log);

      const result = await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(streamed).toEqual([2, 1, 1]);
      expect(pages).toEqual([2, 0, 1, 0]);
      expect(Object.fromEntries(readModel)).toEqual(Object.fromEntries(clean.readModel));
      expect(result).toMatchObject({ aggregatesReplayed: 2, totalEvents: 3 });
    });

    /** @scenario "A lone aggregate over the query memory limit is replayed in pages" */
    it("fails on the bulk stream before any fold write, then writes the paged fold once", async () => {
      const { log, readModel, writes, replayer } = setUp();
      seedLoneAggregate(log);
      const writesWhenStreamThrew: number[] = [];
      log.streamEventsForAggregates = async () => {
        writesWhenStreamThrew.push(writes.count);
        throw queryMemoryLimitError();
      };
      const { pages } = recordPages(log);

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(writesWhenStreamThrew).toEqual([0]);
      expect(pages).toEqual([2, 0]);
      expect(writes.count).toBe(1);
      expect(Object.fromEntries(readModel)).toEqual({ "directory-a": 2 });
    });

    /** @scenario "A paged aggregate's pages stay within the page caps at any size" */
    it.each([
      { events: AGGREGATE_PAGE.maxEvents + AGGREGATE_PAGE.maxEvents / 2 },
      { events: (AGGREGATE_PAGE.maxEvents + AGGREGATE_PAGE.maxEvents / 2) * 10 },
    ])("pages a lone aggregate of $events events within the page caps", async ({ events }) => {
      const { log, readModel, replayer } = setUp();
      seedLoneAggregate(log, events);
      failStreamsAbove({ log, maxAggregates: 0 });
      const { pages } = recordPages(log);

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(Math.max(...pages)).toBeLessThanOrEqual(AGGREGATE_PAGE.maxEvents);
      expect(pages.reduce((sum, page) => sum + page, 0)).toBe(events);
      expect(readModel.get("directory-a")).toBe(events);
    });

    /** @scenario "An aggregate whose paged replay was cut three times fails the lane by name" */
    it("fails the lane by the aggregate's name once its paged replay was cut three times", async () => {
      const { log, replayer } = setUp();
      seedLoneAggregate(log);
      const { streamed } = failStreamsAbove({ log, maxAggregates: 0 });
      const paging = keptPaging();
      const load = log.loadAggregateEvents.bind(log);
      let deadline = new AbortController();
      log.loadAggregateEvents = async (input) => {
        deadline.abort(new Error("the run passed its 15-minute deadline"));
        return load(input);
      };

      for (let cut = 1; cut <= MAX_UNFINISHED_PAGED_ATTEMPTS; cut++) {
        deadline = new AbortController();
        await expect(
          replayer.replayLane({
            lane: LANE,
            since: FROM_START,
            dryRun: false,
            signal: deadline.signal,
            paging,
          }),
        ).rejects.toThrow("the run passed its 15-minute deadline");
        expect(paging.unfinished.get(KEY_A)).toBe(cut);
      }
      const failure: unknown = await replayer
        .replayLane({ lane: LANE, since: FROM_START, dryRun: false, paging })
        .catch((error: unknown) => error);

      expect(streamed).toEqual([1]);
      expect(failure).toBeInstanceOf(Error);
      const message = failure instanceof Error ? failure.message : "";
      expect(message).toContain(`Replaying "${LANE}" failed in 1 batch(es): `);
      expect(message).toContain(`cut ${MAX_UNFINISHED_PAGED_ATTEMPTS} times`);
      expect(message).toContain("directory directory-a");
      expect(message).not.toContain("tenant-1");
    });

    /** @scenario "An aggregate paged before is paged at once on the next run" */
    it("pages an aggregate the ledger lists without reading it in a failing bulk batch", async () => {
      const clean = setUp();
      await clean.replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });
      const { log, readModel, replayer } = setUp();
      const { streamed } = failStreamsAbove({ log, maxAggregates: 1 });
      const { pages } = recordPages(log);
      const paging = keptPaging();
      paging.unfinished.set(KEY_A, 0);

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false, paging });

      expect(streamed).toEqual([1]);
      expect(pages).toEqual([2, 0]);
      expect(paging.unfinished.get(KEY_A)).toBe(0);
      expect(Object.fromEntries(readModel)).toEqual(Object.fromEntries(clean.readModel));
    });

    /** @scenario "A lone aggregate over the query memory limit is replayed in pages" */
    it("counts the paged attempt before its first page and clears the count once it finishes", async () => {
      const { log, replayer } = setUp();
      seedLoneAggregate(log);
      failStreamsAbove({ log, maxAggregates: 0 });
      const paging = keptPaging();
      const load = log.loadAggregateEvents.bind(log);
      const countAtPage: (number | undefined)[] = [];
      log.loadAggregateEvents = async (input) => {
        countAtPage.push(paging.unfinished.get(KEY_A));
        return load(input);
      };

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false, paging });

      expect(countAtPage).toEqual([1, 1]);
      expect(paging.unfinished.get(KEY_A)).toBe(0);
    });
  });

  describe("when a lone aggregate falls back to pages", () => {
    /** @scenario "A paged aggregate logs each page's size and time, numbers only" */
    it("logs the fallback and each page to the worker's log, with the lane and no id", async () => {
      const { log, replayer } = setUp();
      seedLoneAggregate(log);
      failStreamsAbove({ log, maxAggregates: 0 });
      laneLog.length = 0;

      await replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      expect(laneLog.map(({ fields }) => fields)).toMatchObject([
        { lane: LANE, step: "page-batch", batch: 1 },
        { lane: LANE, step: "page-aggregate", page: 1, events: 2, totalEvents: 2 },
      ]);
      expect(laneLog[0]?.fields).toEqual({ lane: LANE, step: "page-batch", batch: 1 });
      expect(JSON.stringify(laneLog)).not.toMatch(/tenant-1|directory-a/);
    });
  });

  describe("given an aggregate read in pages", () => {
    /** @scenario "A paged aggregate applies only events at or before its cutoff" */
    it("applies each aggregate's events only up to its own cutoff", async () => {
      const { log } = setUp();
      const applied: string[] = [];

      await pageAggregateEvents({
        eventSource: log,
        signal: undefined,
        log: { write: () => undefined },
        tenantId: "tenant-1",
        aggregateIds: ["directory-a", "directory-b"],
        eventTypes: ["directory.member_added"],
        cutoffs: new Map([
          [KEY_A, { timestamp: BASE_MS + 1, eventId: "event-1" }],
          ["tenant-1:directory:directory-b", { timestamp: BASE_MS + 3, eventId: "event-3" }],
        ]),
        onEvent: (event) => void applied.push(event.id),
      });

      expect(applied).toEqual(["event-1", "event-3"]);
    });

    /** @scenario "A paged aggregate logs each page's size and time, numbers only" */
    it("logs each page's number, events, time and running total, and no id", async () => {
      const { log } = setUp();
      const events = AGGREGATE_PAGE.maxEvents * 2 + AGGREGATE_PAGE.maxEvents / 2;
      seedLoneAggregate(log, events);
      const entries: Record<string, unknown>[] = [];

      await pageAggregateEvents({
        eventSource: log,
        signal: undefined,
        log: { write: (entry) => void entries.push(entry) },
        tenantId: "tenant-1",
        aggregateIds: ["directory-a"],
        eventTypes: ["directory.member_added"],
        cutoffs: new Map([[KEY_A, { timestamp: BASE_MS + events, eventId: `event-${events}` }]]),
        onEvent: () => undefined,
      });

      expect(entries).toMatchObject([
        { page: 1, events: AGGREGATE_PAGE.maxEvents, totalEvents: AGGREGATE_PAGE.maxEvents },
        { page: 2, events: AGGREGATE_PAGE.maxEvents, totalEvents: AGGREGATE_PAGE.maxEvents * 2 },
        { page: 3, events: AGGREGATE_PAGE.maxEvents / 2, totalEvents: events },
      ]);
      for (const { step, ...numbers } of entries) {
        expect(step).toBe("page-aggregate");
        expect(Object.values(numbers).every((value) => typeof value === "number")).toBe(true);
      }
      expect(JSON.stringify(entries)).not.toMatch(/tenant-1|directory-a/);
    });
  });

  describe("given a batch whose event query fails for another reason", () => {
    /** @scenario "A batch failing for any other reason fails the lane without splitting" */
    it("fails the lane on that batch without replaying a half", async () => {
      const { log, readModel, replayer } = setUp();
      const { streamed } = failStreamsAbove({
        log,
        maxAggregates: 0,
        failure: () => new Error("the log's connection dropped"),
      });

      await expect(
        replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false }),
      ).rejects.toThrow(`Replaying "${LANE}" failed in 1 batch(es): the log's connection dropped`);

      expect(streamed).toEqual([2]);
      expect(readModel.size).toBe(0);
    });

    /** @scenario "A lone aggregate failing for any other reason is not paged" */
    it("fails the lane on a lone aggregate's other failure without reading a page", async () => {
      const { log, replayer } = setUp();
      seedLoneAggregate(log);
      failStreamsAbove({
        log,
        maxAggregates: 0,
        failure: () => new Error("the log's connection dropped"),
      });
      const { pages } = recordPages(log);

      const replay = replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false });

      await expect(replay).rejects.toMatchObject({ code: "projection_lane_replay_failed" });
      await expect(replay).rejects.toThrow("the log's connection dropped");
      expect(pages).toEqual([]);
    });

    /** @scenario "A batch failing for any other reason fails the lane without splitting" */
    it("does not split on the server-wide total memory limit, which is load, not size", async () => {
      const { log, replayer } = setUp();
      const totalLimit =
        "Memory limit (total) exceeded: would use 14.90 GiB (attempt to allocate chunk of 4.00 MiB), maximum: 14.90 GiB";
      const { streamed } = failStreamsAbove({
        log,
        maxAggregates: 0,
        failure: () => Object.assign(new Error(totalLimit), { code: "241" }),
      });

      await expect(
        replayer.replayLane({ lane: LANE, since: FROM_START, dryRun: false }),
      ).rejects.toThrow(`Replaying "${LANE}" failed in 1 batch(es): ${totalLimit}`);

      expect(streamed).toEqual([2]);
    });
  });

  describe("given a map lane whose event query outgrows the per-query memory limit", () => {
    /** @scenario "A map lane over the query memory limit before writing a row is split until it fits" */
    it("replays the batch as halves and writes each row once", async () => {
      const clean = setUp();
      await clean.replayer.replayLane({ lane: MAP_LANE, since: FROM_START, dryRun: false });
      const { log, mapRows, replayer } = setUp();
      const { streamed } = failStreamsAbove({ log, maxAggregates: 1, eventsFirst: 1 });

      const result = await replayer.replayLane({
        lane: MAP_LANE,
        since: FROM_START,
        dryRun: false,
      });

      expect(streamed).toEqual([2, 1, 1]);
      expect(mapRows).toEqual(clean.mapRows);
      expect(result).toMatchObject({ aggregatesReplayed: 2, totalEvents: 3 });
    });

    /** @scenario "A map lane over the query memory limit after writing rows fails without splitting" */
    it("fails the lane on that batch without replaying a half once a drain wrote rows", async () => {
      const { log, mapRows, replayer } = setUp();
      log.events.push(
        ...Array.from({ length: MAP_DRAIN_ROWS }, (_, i) =>
          seededEvent({ n: 4 + i, aggregateId: "directory-a" }),
        ),
      );
      const { streamed } = failStreamsAbove({ log, maxAggregates: 1, eventsFirst: MAP_DRAIN_ROWS });

      await expect(
        replayer.replayLane({ lane: MAP_LANE, since: FROM_START, dryRun: false }),
      ).rejects.toThrow(
        `Replaying "${MAP_LANE}" failed in 1 batch(es): ${queryMemoryLimitError().message}`,
      );

      expect(streamed).toEqual([2]);
      expect(mapRows).toHaveLength(MAP_DRAIN_ROWS);
    });

    /** @scenario "A lone map aggregate over the query memory limit after writing rows is not paged" */
    it("fails the lane without reading a page once a lone aggregate's drain wrote rows", async () => {
      const { log, mapRows, replayer } = setUp();
      seedLoneAggregate(log, MAP_DRAIN_ROWS + 10);
      failStreamsAbove({ log, maxAggregates: 0, eventsFirst: MAP_DRAIN_ROWS });
      const { pages } = recordPages(log);

      const replay = replayer.replayLane({ lane: MAP_LANE, since: FROM_START, dryRun: false });

      await expect(replay).rejects.toMatchObject({ code: "projection_lane_replay_failed" });
      await expect(replay).rejects.toThrow(queryMemoryLimitError().message);
      expect(pages).toEqual([]);
      expect(mapRows).toHaveLength(MAP_DRAIN_ROWS);
    });

    /** @scenario "A map lane over the query memory limit while flushing its rows fails without splitting" */
    it("fails the lane on that batch without replaying a half when the final flush hits the limit", async () => {
      const { log, replayer } = setUp({ mapAppendFailure: queryMemoryLimitError });
      const stream = log.streamEventsForAggregates.bind(log);
      const streamed: number[] = [];
      log.streamEventsForAggregates = async (input) => {
        streamed.push(input.aggregateIds.length);
        return stream(input);
      };

      await expect(
        replayer.replayLane({ lane: MAP_LANE, since: FROM_START, dryRun: false }),
      ).rejects.toThrow(
        `Replaying "${MAP_LANE}" failed in 1 batch(es): ${queryMemoryLimitError().message}`,
      );

      expect(streamed).toEqual([2]);
    });
  });

  describe("given a map lane batch spanning two tenants whose streams run side by side", () => {
    /** @scenario "A tenant stream still running when another hits the query memory limit writes no row of its own" */
    it("stops the other tenant's stream before splitting, so each row is written once", async () => {
      const clean = setUp();
      seedHeavyTenantBesideLight(clean.log);
      await clean.replayer.replayLane({ lane: MAP_LANE, since: FROM_START, dryRun: false });
      const { log, mapRows, replayer } = setUp();
      seedHeavyTenantBesideLight(log);
      const stream = log.streamEventsForAggregates.bind(log);
      let tenantOneFailed = false;
      log.streamEventsForAggregates = async (input) => {
        if (input.tenantId !== "tenant-1" || tenantOneFailed) return stream(input);
        tenantOneFailed = true;
        await Promise.resolve();
        throw queryMemoryLimitError();
      };

      const result = await replayer.replayLane({
        lane: MAP_LANE,
        since: FROM_START,
        dryRun: false,
      });
      // A stream left running by the failed attempt would write its rows once the loop is free.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(mapRows.length - new Set(mapRows).size).toBe(0);
      expect(mapRows.toSorted()).toEqual(clean.mapRows.toSorted());
      expect(result).toMatchObject({ aggregatesReplayed: 2, totalEvents: MAP_DRAIN_ROWS + 11 });
    });
  });
});
