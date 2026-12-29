/**
 * Old traces written many at a time, against the same traces sent span by span: the real door,
 * commands, folds and tables on a migrated ClickHouse (ADR-289).
 * @see modules/trace/specs/trace-import.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { dropPartitionsOfTenant } from "@langwatch/clickhouse-client/testing";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import {
  type EventSourcedQueueDefinition,
  type EventSourcedQueueProcessor,
  EventSourcing,
} from "@langwatch/eventing";
import {
  EventingClickHouseEventRepository,
  EventingClickHouseEventStore,
} from "@langwatch/eventing/server";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { RedisConnection } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { CollectorEvaluationReceivedEventData } from "@langwatch/trace-contract";
import { nanoid } from "nanoid";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";

import { ownProofAuthorizer } from "../../__tests__/support/authorization-proofs.fixture.ts";
import type { TraceTokenCounter } from "../../channels/token-counter.channel.ts";
import { TraceCanonicalisationService } from "../../features/derivation/services/trace-canonicalisation.service.ts";
import { TraceHistoryHandOffService } from "../../features/ingestion/services/trace-history-hand-off.service.ts";
import { TraceImportClaimService } from "../../features/ingestion/services/trace-import-claim.service.ts";
import { TraceImportService } from "../../features/ingestion/services/trace-import.service.ts";
import {
  TraceIngressCommand,
  TraceIngressErasures,
  TraceSpanCollectionService,
} from "../../features/ingestion/services/trace-span-collection.service.ts";
import {
  authorizedClickHouseFor,
  traceQueryClientFor,
  traceResolverFor,
} from "../../repositories/clickhouse/__tests__/support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { ClickHouseTraceRecordedSpanRepository } from "../../repositories/clickhouse/clickhouse.trace-recorded-span.repository.ts";
import { SpanAnalyticsClickHouseRepository } from "../../repositories/clickhouse/span-analytics.repository.ts";
import { SpanStorageClickHouseRepository } from "../../repositories/clickhouse/span-storage.repository.ts";
import { TraceAnalyticsRollupClickHouseRepository } from "../../repositories/clickhouse/trace-analytics-rollup.repository.ts";
import { TraceEvaluationAnalyticsClickHouseRepository } from "../../repositories/clickhouse/trace-evaluation-analytics.repository.ts";
import { TraceAnalyticsClickHouseRepository } from "../../repositories/clickhouse/trace-metrics-analytics.repository.ts";
import { TraceSummaryProjectionClickHouseRepository } from "../../repositories/clickhouse/trace-summary.repository.ts";
import { MemoryTraceImportClaimRepository } from "../../repositories/memory/memory.trace-import-claim.repository.ts";
import { MemoryTraceSpanDedupRepository } from "../../repositories/memory/memory.trace-span-dedup.repository.ts";
import { MemoryTraceRepositories } from "../../repositories/memory/memory.trace.repositories.ts";
import { RedisTraceAnalyticsFoldCacheRepository } from "../../repositories/redis/redis.trace-analytics-fold-cache.repository.ts";
import { RedisTraceSummaryFoldCacheRepository } from "../../repositories/redis/redis.trace-summary-fold-cache.repository.ts";
import { TraceAnchorService } from "../../services/trace-anchor.service.ts";
import { TraceEvaluationOutcomeService } from "../../services/trace-evaluation-outcome.service.ts";
import { TraceProcessingCommandsService } from "../../services/trace-processing-commands.service.ts";
import { TraceProcessingRuntimeAdapter } from "../trace-processing-runtime.pipeline.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Temporal.Now.instant().epochMilliseconds;
/** Last month at the latest, and within the reach of every table's retention. */
const OLD = NOW - 60 * DAY_MS;
const retention = { traces: 365, scenarios: 30, experiments: 30 };

type Job = Record<string, unknown>;

const STORING_JOBS = new Set(["command", "projection", "projectionHistoryRebuild", "handler"]);

/** The shared queue as a list the test runs, in order, one job at a time. */
class SteppedQueue implements EventSourcedQueueProcessor<Job> {
  readonly ran: string[] = [];
  readonly #waiting: Job[] = [];
  readonly #imports: Job[] = [];

  constructor(private readonly definition: EventSourcedQueueDefinition<Job>) {}

  async send(payload: Job): Promise<void> {
    this.#waiting.push(payload);
  }
  async sendBatch(payloads: Job[]): Promise<void> {
    this.#waiting.push(...payloads);
  }
  async close(): Promise<void> {}
  async waitUntilReady(): Promise<void> {}

  /** Puts each import that ran in the queue again, as one whose worker never acknowledged it. */
  redeliver(): void {
    this.#waiting.push(...this.#imports.splice(0));
  }

  /**
   * Runs what stores data; a reaction is only noted, since its peers are not installed. A job that
   * fails runs again at once with `failOnce`, and only when it is redelivered with `leaveFailed`.
   */
  async drain({
    failOnce = false,
    leaveFailed = false,
  }: { failOnce?: boolean; leaveFailed?: boolean } = {}): Promise<void> {
    for (let job = this.#waiting.shift(); job; job = this.#waiting.shift()) {
      const kind = String(job.__jobType);
      this.ran.push(`${kind}/${String(job.__jobName)}`);
      if (!STORING_JOBS.has(kind)) continue;
      if (job.__jobName === "importTraces") this.#imports.push(job);
      try {
        await this.definition.process(job);
      } catch (error) {
        if (leaveFailed) continue;
        if (!failOnce) throw error;
        await this.definition.process(job);
      }
    }
  }
}

class SenderCommand extends TraceIngressCommand {
  constructor(private readonly commands: TraceProcessingCommandsService) {
    super();
  }
  recordSpan: TraceIngressCommand["recordSpan"] = (data) => this.commands.recordSpan(data);
  recordSpans: TraceIngressCommand["recordSpans"] = async (data) => {
    for (const each of data) await this.commands.recordSpan(each);
    return data.map(() => ({ status: "recorded" }));
  };
}

class NoErasures extends TraceIngressErasures {
  async erasedTraceIds(): Promise<ReadonlySet<string>> {
    return new Set();
  }
}

/** The fold cache over a map in Redis's place, which outlives a job but not its importer. */
function foldCaches() {
  const entries = new Map<string, string>();
  const redis = createApiFixture<RedisConnection>({
    get: async (key) => entries.get(String(key)) ?? null,
    set: async (...[key, value, ...options]: unknown[]) => {
      const held = options.includes("NX") ? entries.get(String(key)) : undefined;
      entries.set(String(key), held ?? String(value));
      return "OK" as const;
    },
    del: async (...keys: unknown[]) => keys.filter((key) => entries.delete(String(key))).length,
  });
  return {
    summaryFoldCache: RedisTraceSummaryFoldCacheRepository.create({ redis, ttlSeconds: 300 }),
    analyticsFoldCache: RedisTraceAnalyticsFoldCacheRepository.create({ redis, ttlSeconds: 300 }),
  };
}

/** The import door over the real pipeline, for one project. */
function importer({
  client,
  tenant,
  keptDays = retention.traces,
}: {
  client: ClickHouseClient;
  tenant: string;
  keptDays?: number;
}) {
  const kept = { ...retention, traces: keptDays };
  const resolveClient = traceResolverFor(client);
  const storage = { resolveClient, clickhouse: authorizedClickHouseFor(client) };
  const analyticsProjection = TraceAnalyticsClickHouseRepository.create(storage);
  const commands = TraceProcessingCommandsService.create({ role: "worker" });
  const outcomes = TraceEvaluationOutcomeService.create({
    evaluations: createApiFixture(),
    anchors: TraceAnchorService.create({
      traces: analyticsProjection,
      authorize: ownProofAuthorizer,
    }),
    commands,
    logger: { warn: () => undefined },
  });
  const definition = TraceProcessingRuntimeAdapter.create({
    role: "worker",
    authorizeFoldRead: ownProofAuthorizer,
    tokenizer: createApiFixture<TraceTokenCounter>({ computeTokenCount: async () => 7 }),
    peers: {
      apiKeys: createApiFixture(),
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        redactSpans: async ({ spans }) => {
          for (const { span } of spans) {
            for (const { value } of span.attributes) {
              if (value.stringValue) {
                value.stringValue = value.stringValue.replaceAll("ada@acme.test", "[EMAIL]");
              }
            }
          }
        },
        dropSpanContent: async () => ({
          droppedCount: 0,
          droppedCategories: [],
          droppedAttributeKeys: [],
        }),
      }),
      dataRetention: createApiFixture<DataRetentionApi>({
        getResolvedForProject: async () => kept,
        getPlatformDefaultRetentionDays: () => 49,
      }),
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      modelProviders: createApiFixture({ listCosts: async () => [] }),
      projects: createApiFixture(),
    },
    repositories: {
      ...MemoryTraceRepositories.create(),
      ...foldCaches(),
      recordedSpans: ClickHouseTraceRecordedSpanRepository.create(traceQueryClientFor(client)),
      summaryProjection: TraceSummaryProjectionClickHouseRepository.create(storage),
      analyticsProjection,
      analyticsRollup: TraceAnalyticsRollupClickHouseRepository.create({ resolveClient }),
      evaluationAnalytics: TraceEvaluationAnalyticsClickHouseRepository.create(storage),
      spanAnalytics: SpanAnalyticsClickHouseRepository.create({ resolveClient }),
      spanStorage: SpanStorageClickHouseRepository.create(storage),
    },
    canonicalisation: TraceCanonicalisationService.create(),
    spool: createApiFixture(),
    commands,
    findSummary: async () => null,
    recordTrackedEvent: async () => undefined,
    broadcast: createApiFixture(),
    milestones: createApiFixture(),
    evaluationOutcomes: outcomes,
  }).build({ participation: "consume" });
  let queue: SteppedQueue | undefined;
  const runtime = new EventSourcing({
    eventStore: EventingClickHouseEventStore.create({
      repository: EventingClickHouseEventRepository.create({
        resolveClient: async () => ({
          query: ({ query, query_params, format }) => client.query({ query, query_params, format }),
          insert: ({ table, values, format, clickhouse_settings }) =>
            client.insert({ table, values: [...values], format, clickhouse_settings }),
        }),
        retention: { defaultRetentionDays: 49 },
      }),
      retention: { defaultRetentionDays: 49 },
    }),
    queueFactory: (queueDefinition) => (queue = new SteppedQueue(queueDefinition)),
  });
  commands.connect(runtime.register(definition).commands);
  const collection = TraceSpanCollectionService.create({
    dedup: MemoryTraceSpanDedupRepository.create(),
    commands: new SenderCommand(commands),
    erasures: new NoErasures(),
  });
  const together: CollectorEvaluationReceivedEventData[] = [];
  const single: CollectorEvaluationReceivedEventData[] = [];
  const history = TraceHistoryHandOffService.create({
    collect: ({ spans, handOff }) => collection.ingestNormalizedSpans(spans, { handOff }),
    commands,
    mintBatchId: () => nanoid(),
    now: () => Temporal.Now.instant().epochMilliseconds,
  });
  const send = async ({ traces, at = NOW }: { traces: Job[]; at?: number }) =>
    TraceImportService.create({
      config: { traceImportEnabled: true, isSaas: false, otlpTracesMaxBodyBytes: 1 },
      ingestSpans: (spans) => collection.ingestNormalizedSpans(spans),
      ingestHistory: (each) => history.ingest(each),
      recordEvaluation: async (evaluation) => void single.push(evaluation),
      importEvaluations: async ({ evaluations }) => void together.push(...evaluations),
      recorded: ClickHouseTraceRecordedSpanRepository.create(traceQueryClientFor(client)),
      // New claims on every request: the worker has to find each repeat by itself.
      claims: TraceImportClaimService.create(MemoryTraceImportClaimRepository.create()),
      hasTraces: async () => true,
      assertWithinAllowance: async () => undefined,
      retention: { getResolvedForProject: async () => kept },
      logger: { info: () => undefined, error: () => undefined },
      now: () => at,
    }).importTraces({ projectId: tenant, traces });
  return {
    /** Many at a time, as the door sends old traces. */
    sendHistory: (traces: Job[]) => send({ traces }),
    /** Span by span, as the door sends traces of today: the clock stands at the traces' own. */
    sendLive: (traces: Job[], at = OLD + DAY_MS) => send({ traces, at }),
    drain: (options?: { failOnce?: boolean; leaveFailed?: boolean }) => queue!.drain(options),
    redeliver: () => queue!.redeliver(),
    ran: () => queue!.ran,
    /** What evaluation reports once it stored each evaluation, on trace's own subscriber. */
    reportEvaluations: () =>
      outcomes.recordReportedBatch(
        single.map((data) => ({
          data,
          context: {
            tenantId: tenant,
            aggregateId: data.evaluationId,
            occurredAt: data.occurredAt,
            createdAt: NOW,
            eventId: `reported-${data.evaluationId}`,
          },
        })),
      ),
    together,
  };
}

function traceOf({
  id,
  index,
  at = OLD + index * 1_000,
}: {
  id: string;
  index: number;
  at?: number;
}): Job {
  const span = (name: string, rest: Job) => ({
    trace_id: id,
    span_id: `${id}-${name}`,
    name,
    timestamps: { started_at: at, finished_at: at + 900 + index },
    ...rest,
  });
  return {
    trace_id: id,
    metadata: {
      thread_id: `thread-${index % 3}`,
      user_id: `user-${index}`,
      labels: ["beta"],
      region: "north",
    },
    spans: [
      span("root", {
        type: "agent",
        input: { type: "text", value: `Where is order ${index}? I am ada@acme.test` },
        output: { type: "text", value: "On its way." },
      }),
      span("model", {
        parent_id: `${id}-root`,
        type: "llm",
        model: "openai/gpt-5-mini",
        input: { type: "chat_messages", value: [{ role: "user", content: "Where is it?" }] },
        output: { type: "chat_messages", value: [{ role: "assistant", content: "Coming." }] },
        // One in five names no tokens, so the worker counts them.
        ...(index % 5 === 1
          ? {}
          : { metrics: { prompt_tokens: 100 + index, completion_tokens: 20 } }),
        ...(index % 4 === 0
          ? { error: { has_error: true, message: "timed out", stacktrace: [] } }
          : {}),
      }),
    ],
    evaluations: [
      {
        evaluation_id: `${id}-tone`,
        name: "Tone",
        status: "processed",
        passed: index % 2 === 0,
        score: 0.4,
        timestamps: { finished_at: at + 5_000 },
      },
    ],
    events: [
      {
        event_id: `${id}-vote`,
        event_type: "thumbs_up_down",
        metrics: { vote: 1 },
        timestamp: at + 400,
      },
    ],
  };
}

const TABLES = {
  event_log: "IdempotencyKey",
  trace_summaries: "TraceId",
  trace_analytics: "TraceId",
  stored_spans: "SpanId",
  span_analytics: "SpanId",
  trace_evaluation_analytics: "EvaluationId",
} as const;

/** What names the write rather than the trace: when it happened, and which event it was. */
const OF_THE_WRITE = new Set([
  "TenantId",
  "EventId",
  "EventTimestamp",
  "EventOccurredAt",
  "CreatedAt",
  "UpdatedAt",
  "ProjectedAt",
  "ProjectionId",
  "LastEventId",
  "LastEventOccurredAt",
  "FirstSpanArrivedAtMs",
  "AppliedEventIds",
  "EvaluationRowsDigest",
]);

/** Every row a project's traces left, by table, under the tenant's name taken out. */
async function rowsOf({
  client,
  tenant,
}: {
  client: ClickHouseClient;
  tenant: string;
}): Promise<Record<string, unknown[]>> {
  const read = async (query: string) => {
    const answer = await client.query({
      query,
      query_params: { tenant },
      format: "JSONEachRow",
    });
    return (await answer.json<Record<string, unknown>>()).map((row) =>
      Object.fromEntries(
        Object.entries(row)
          .filter(([column]) => !OF_THE_WRITE.has(column))
          .map(([column, value]) => [
            column,
            JSON.parse(
              JSON.stringify(value)
                .replaceAll(tenant, "project")
                .replaceAll("reported-", "import:"),
            ),
          ]),
      ),
    );
  };
  const rows: Record<string, unknown[]> = {};
  for (const [table, key] of Object.entries(TABLES)) {
    rows[table] = await read(
      `SELECT * FROM ${table} FINAL WHERE TenantId = {tenant:String} ORDER BY ${key}`,
    );
  }
  rows.trace_analytics_rollup = await read(
    "SELECT BucketStart, Model, SpanType, sum(SpanCount) AS spans, sum(TraceCount) AS traces," +
      " sum(ErrorCount) AS errors, round(sum(CostSum), 9) AS cost, sum(DurationSum) AS duration," +
      " sum(PromptTokensSum) AS prompt, sum(CompletionTokensSum) AS completion" +
      " FROM trace_analytics_rollup WHERE TenantId = {tenant:String}" +
      " GROUP BY BucketStart, Model, SpanType ORDER BY BucketStart, Model, SpanType",
  );
  return rows;
}

/** The client, whose first insert into one table is refused after everything before it landed. */
function refusingOnce({ client, table }: { client: ClickHouseClient; table: string }) {
  const seen = { refused: 0 };
  const refusing = new Proxy(client, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      if (property !== "insert") return value.bind(target);
      return async (input: { table: string }) => {
        if (input.table === table && seen.refused === 0) {
          seen.refused += 1;
          throw new Error("the worker stopped here");
        }
        return value.call(target, input);
      };
    },
  });
  return { refusing, seen };
}

describe.skipIf(!testClickHouseConfigured())("given old traces with evaluations and events", () => {
  let client: ClickHouseClient;
  const tenantOf = () => `history-${nanoid()}`;
  const batch = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      traceOf({ id: `trace-${String(index).padStart(3, "0")}`, index }),
    );

  /** The rows the same traces leave when they are sent span by span. */
  const liveRowsOf = async (traces: Job[]) => {
    const tenant = tenantOf();
    const live = importer({ client, tenant });
    await live.sendLive(traces);
    await live.drain();
    await live.reportEvaluations();
    await live.drain();
    return rowsOf({ client, tenant });
  };

  beforeAll(async () => {
    client = await startMigratedTraceClickHouse();
  });

  describe("when they are imported many at a time", () => {
    /** @scenario "Traces imported together leave the rows a span by span import leaves" */
    it("leaves the rows a span by span import leaves, and nothing reacts", async () => {
      const tenant = tenantOf();
      const door = importer({ client, tenant });

      const results = await door.sendHistory(batch(12));
      await door.drain();

      expect(new Set(results.map(({ status }) => status))).toEqual(new Set(["imported"]));
      expect(door.ran()).toEqual(["command/importTraces"]);
      expect(door.together).toHaveLength(12);
      const rows = await rowsOf({ client, tenant });
      expect(rows.trace_summaries).toHaveLength(12);
      expect(JSON.stringify(rows)).not.toContain("ada@acme.test");
      expect(rows).toEqual(await liveRowsOf(batch(12)));
    });
  });

  describe("when the worker stops between two tables and the job runs again", () => {
    /** @scenario "An import retried between two tables counts nothing twice" */
    it.each([
      "event_log",
      "trace_summaries",
      "trace_analytics",
      "trace_evaluation_analytics",
      "stored_spans",
      "span_analytics",
      "trace_analytics_rollup",
    ])("leaves each row once when %s was refused", async (table) => {
      const tenant = tenantOf();
      const { refusing, seen } = refusingOnce({ client, table });
      const door = importer({ client: refusing, tenant });

      await door.sendHistory(batch(4));
      await door.drain({ failOnce: true });

      expect(seen.refused).toBe(1);
      expect(await rowsOf({ client, tenant })).toEqual(await liveRowsOf(batch(4)));
    });
  });

  describe("when a batch with a known trace is refused once and the job runs again", () => {
    /** @scenario "A retry counts the new span of a known trace once" */
    it.each(["stored_spans", "trace_analytics_rollup"])(
      "leaves each row once when %s was refused",
      async (table) => {
        const [known, ...others] = batch(4);
        const cut = { ...known, spans: (known!.spans as Job[]).slice(0, 1) };
        const tenant = tenantOf();
        const before = importer({ client, tenant });
        await before.sendHistory([cut]);
        await before.drain();
        const { refusing, seen } = refusingOnce({ client, table });
        const door = importer({ client: refusing, tenant });

        await door.sendHistory([known!, ...others]);
        await door.drain({ failOnce: true });

        expect(seen.refused).toBe(1);
        expect(await rowsOf({ client, tenant })).toEqual(await liveRowsOf(batch(4)));
      },
    );
  });

  describe("when the job is delivered again and a live span came in between", () => {
    const whole = batch(3);
    const cut = whole.map((trace) => ({ ...trace, spans: (trace.spans as Job[]).slice(0, 1) }));

    /** @scenario "An import delivered again counts a live span in between once" */
    it("counts every span once after a delivery that failed at its last write", async () => {
      const tenant = tenantOf();
      const { refusing, seen } = refusingOnce({ client, table: "trace_analytics_rollup" });
      const door = importer({ client: refusing, tenant });
      await door.sendHistory(cut);
      await door.drain({ leaveFailed: true });
      expect(seen.refused).toBe(1);

      await door.sendLive(whole);
      await door.drain();
      door.redeliver();
      await door.drain();

      expect(await rowsOf({ client, tenant })).toEqual(await liveRowsOf(whole));
    });

    /** @scenario "An import delivered again after its last write replaces its rows" */
    it("counts every span once after a delivery that wrote everything", async () => {
      const tenant = tenantOf();
      const door = importer({ client, tenant });
      await door.sendHistory(cut);
      await door.drain();

      await door.sendLive(whole);
      await door.drain();
      door.redeliver();
      await door.drain();

      // One ClickHouse server keeps a repeated insert of the rollup (ADR-289, Consequences).
      const { trace_analytics_rollup: _held, ...held } = await rowsOf({ client, tenant });
      const { trace_analytics_rollup: _expected, ...expected } = await liveRowsOf(whole);
      expect(held).toEqual(expected);
    });

    /** @scenario "An import into a trace that is live joins the state in the cache" */
    it("counts every span once in a trace whose live state is cached", async () => {
      const tenant = tenantOf();
      const door = importer({ client, tenant });
      await door.sendLive(cut);
      await door.drain();
      await door.reportEvaluations();
      await door.drain();

      await door.sendHistory(whole);
      await door.drain();
      // The log keeps a verdict as evaluation reported it and as the import brought it.
      const { event_log: _log, ...once } = await rowsOf({ client, tenant });
      const { event_log: _expectedLog, ...expected } = await liveRowsOf(whole);
      expect(once).toEqual(expected);

      door.redeliver();
      await door.drain();
      const {
        event_log: _again,
        trace_analytics_rollup: _twice,
        ...twice
      } = await rowsOf({
        client,
        tenant,
      });
      expect(twice).toEqual({ ...expected, trace_analytics_rollup: undefined });
    });
  });

  describe("when the same traces are sent twice before the first job runs", () => {
    /** @scenario "Old traces sent twice at once count once" */
    it("adds nothing for the second job", async () => {
      const tenant = tenantOf();
      const doors = [importer({ client, tenant }), importer({ client, tenant })];

      for (const door of doors) await door.sendHistory(batch(3));
      for (const door of doors) await door.drain();

      expect(await rowsOf({ client, tenant })).toEqual(await liveRowsOf(batch(3)));
    });
  });

  describe("when each is a week older than the next", () => {
    /** @scenario "Old traces of many weeks are all stored" */
    it("cuts the commands to what ClickHouse takes in one insert", async () => {
      const tenant = tenantOf();
      onTestFinished(() => dropPartitionsOfTenant({ client, tenantId: tenant }));
      const door = importer({ client, tenant, keptDays: 2_000 });

      await door.sendHistory(
        Array.from({ length: 200 }, (_, index) =>
          traceOf({ id: `trace-${index}`, index, at: OLD - index * 7 * DAY_MS }),
        ),
      );
      await door.drain();

      expect(door.ran()).toEqual(Array.from({ length: 4 }, () => "command/importTraces"));
      const rows = await rowsOf({ client, tenant });
      expect(rows.trace_summaries).toHaveLength(200);
      expect(rows.trace_analytics).toHaveLength(200);
      expect(rows.trace_evaluation_analytics).toHaveLength(200);
      expect(rows.stored_spans).toHaveLength(600);
      expect(rows.trace_analytics_rollup).toHaveLength(600);
    });
  });

  describe("when a trace is stored already", () => {
    /** @scenario "A trace stored already is not added again" */
    it("adds nothing for a second import, whichever way the first one went", async () => {
      const expected = await liveRowsOf(batch(3));
      for (const first of ["sendHistory", "sendLive"] as const) {
        const tenant = tenantOf();
        const before = importer({ client, tenant });
        await before[first](batch(3));
        await before.drain();
        await before.reportEvaluations();
        await before.drain();

        const again = importer({ client, tenant });
        await again.sendHistory(batch(3));
        await again.drain();

        const { event_log: log = [], ...tables } = await rowsOf({ client, tenant });
        const { event_log: expectedLog = [], ...expectedTables } = expected;
        expect(tables).toEqual(expectedTables);
        // A live report names its outcome after its own event, so the log keeps both.
        const notedTwice = first === "sendLive" ? 3 : 0;
        expect(log).toHaveLength(expectedLog.length + notedTwice);
      }
    });

    /** @scenario "A new evaluation of a stored trace leaves its outcome on it" */
    it("adds the outcome of an evaluation the first import lacked", async () => {
      const whole = tenantOf();
      const once = importer({ client, tenant: whole });
      await once.sendHistory(batch(3));
      await once.drain();
      const tenant = tenantOf();
      const before = importer({ client, tenant });
      await before.sendHistory(batch(3).map((trace) => ({ ...trace, evaluations: [] })));
      await before.drain();

      const after = importer({ client, tenant });
      await after.sendHistory(batch(3));
      await after.drain();
      after.redeliver();
      await after.drain();

      expect(await rowsOf({ client, tenant })).toEqual(await rowsOf({ client, tenant: whole }));
    });
  });

  describe("when a span of an imported trace arrives later", () => {
    /** @scenario "A span that arrives after its trace was imported joins it" */
    it("adds it to the trace, whichever way it is sent", async () => {
      const whole = batch(2);
      const cut = whole.map((trace) => ({ ...trace, spans: (trace.spans as Job[]).slice(0, 1) }));
      // A worker of its own for each half: long after the first, no fold is held in the cache.
      const live = tenantOf();
      for (const traces of [cut, whole]) {
        const door = importer({ client, tenant: live });
        await door.sendLive(traces);
        await door.drain();
        await door.reportEvaluations();
        await door.drain();
      }
      const expected = {
        // An import folds the trace again from its log, so it knows the root the row left out.
        sendHistory: await liveRowsOf(whole),
        sendLive: await rowsOf({ client, tenant: live }),
      };
      for (const later of ["sendHistory", "sendLive"] as const) {
        const tenant = tenantOf();
        const before = importer({ client, tenant });
        await before.sendHistory(cut);
        await before.drain();

        const after = importer({ client, tenant });
        await after[later](whole);
        await after.drain();

        expect(await rowsOf({ client, tenant })).toEqual(expected[later]);
      }
    });
  });

  describe("when an import brings in a span of another week than its stored trace", () => {
    /** Noon on a Monday, so the days before it fall in another weekly partition. */
    const monday = OLD - (OLD % (7 * DAY_MS)) + 4.5 * DAY_MS;
    const spansOf = (span: string, at: number): Job => {
      const { trace_id, spans } = traceOf({ id: "trace-long", index: 0, at });
      const [root] = spans as Job[];
      return { trace_id, spans: [{ ...root, span_id: span }] };
    };
    const filedIn = async ({ table, tenant }: { table: string; tenant: string }) => {
      const answer = await client.query({
        query:
          `SELECT DISTINCT toUnixTimestamp64Milli(OccurredAt) AS at FROM ${table}` +
          " WHERE TenantId = {tenant:String}",
        query_params: { tenant },
        format: "JSONEachRow",
      });
      return (await answer.json<{ at: string }>()).map(({ at }) => Number(at));
    };

    /** @scenario "An import into a stored trace leaves its rows where they are filed" */
    it.each([
      { first: "sendLive", days: -4 },
      { first: "sendLive", days: -12 },
      { first: "sendLive", days: 12 },
      { first: "sendHistory", days: 12 },
    ] as const)("keeps the trace's rows in their week, $days days from $first", async (shape) => {
      const tenant = tenantOf();
      const before = importer({ client, tenant });
      // A rebuild reads spans by id, so the imported one comes first.
      const stored = [spansOf("span-b", monday)];
      if (shape.first === "sendLive") await before.sendLive(stored, monday + DAY_MS);
      else await before.sendHistory(stored);
      await before.drain();

      // A worker of its own, which holds no fold of the trace in its cache.
      const door = importer({ client, tenant });
      await door.sendHistory([spansOf("span-a", monday + shape.days * DAY_MS)]);
      await door.drain();

      expect(door.ran()).toContain("projectionHistoryRebuild/traceSummary");
      const { trace_summaries, trace_analytics } = await rowsOf({ client, tenant });
      expect(trace_summaries).toEqual([expect.objectContaining({ SpanCount: 2 })]);
      expect(trace_analytics).toEqual([expect.objectContaining({ SpanCount: 2 })]);
      for (const table of ["trace_summaries", "trace_analytics"]) {
        expect(await filedIn({ table, tenant })).toEqual([monday]);
      }
    });
  });
});
