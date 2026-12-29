/**
 * The evaluations of old traces imported together, against one report each: evaluation's own
 * pipeline over the migrated ClickHouse, with analytics' writes kept in memory (ADR-289).
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluation-import.feature
 */
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import type { ClickHouseClient } from "@clickhouse/client";
import { dropPartitionsOfTenant, vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import { EventSourcing } from "@langwatch/eventing";
import {
  createEventingRetentionConfiguration,
  EventingClickHouseEventRepository,
  EventingClickHouseEventStore,
} from "@langwatch/eventing/server";
import { SteppedQueue } from "@langwatch/eventing/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowEpochMs } from "@langwatch/time";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";

import { ownProofAuthorizer } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import { startMigratedClickHouse } from "../../__tests__/support/monitor-performance.fixtures.ts";
import {
  EVALUATION_ID_INDEXES,
  EVALUATION_SECOND_ID_INDEXES,
} from "../../repositories/clickhouse/clickhouse.evaluation-id-indexes.database.ts";
import { ClickHouseEvaluationSession } from "../../repositories/clickhouse/clickhouse.evaluation-session.store.ts";
import { ClickHouseEvaluationRepository } from "../../repositories/clickhouse/evaluation.repository.ts";
import { MemoryEvaluationAnalyticsFoldCacheRepository } from "../../repositories/memory/memory.evaluation.repositories.ts";
import { EvaluationCommandDispatcherService } from "../../services/evaluation-command-dispatcher.service.ts";
import { EvaluationErasedTraceService } from "../../services/evaluation-erased-trace.service.ts";
import { EvaluationRunProjectionService } from "../../services/evaluation-run-projection.service.ts";
import { ExecuteEvaluationCommand } from "../evaluation-execution.intent.ts";
import { createEvaluationProcessingPipeline } from "../evaluation-processing-definition.pipeline.ts";
import {
  type EvaluationAnalyticsWrites,
  EvaluationProcessingStoresAdapter,
} from "../evaluation-processing-stores.pipeline.ts";

const enabled = Boolean(
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL,
);

const DAY_MS = 24 * 60 * 60 * 1000;
const OLD = nowEpochMs() - 60 * DAY_MS;
const ERASED = "trace-erased";
type Store = "runs" | "analytics" | "rollup";

/** What names the write rather than the evaluation: when it happened, and which event it was. */
const OF_THE_WRITE =
  /^(tenantId|eventId|last(Processed)?EventId|projectionId|(created|updated|projected)At(Ms)?|eventTimestamp|appliedEventIds)$/i;

function evaluationsOf(tenantId: string): ReportEvaluationCommandData[] {
  const evaluation = (index: number, rest: Partial<ReportEvaluationCommandData>) => ({
    tenantId,
    evaluationId: `evaluation-${index}`,
    evaluatorId: "tone",
    evaluatorType: "ragas/faithfulness",
    evaluatorName: "Tone",
    traceId: `trace-${index}`,
    status: "processed" as const,
    origin: "backfill" as const,
    conversationId: `thread-${index % 2}`,
    occurredAt: OLD + index * 1_000,
    ...rest,
  });
  return [
    evaluation(0, { score: 0.4, passed: false, inputs: { input: "Where is my order?" } }),
    evaluation(1, { score: 1, passed: true, label: "calm", details: "polite", costUsd: 0.002 }),
    evaluation(2, { status: "error", error: "the judge timed out" }),
    evaluation(3, { status: "skipped", details: "no input" }),
    evaluation(4, { isGuardrail: true, passed: false }),
  ];
}

describe.skipIf(!enabled)("given the finished evaluations of old traces", () => {
  let clickHouse: ClickHouseClient;

  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
  }, 600_000);

  /** Evaluation's pipeline for one project, whose `refused` store fails its first write. */
  function worker({ refused }: { refused?: Store } = {}) {
    const tenantId = `test-evaluation-import-${randomUUID()}`;
    const refusals = new Set(refused ? [refused] : []);
    const writing = (store: Store) => {
      if (refusals.delete(store)) throw new Error("the worker stopped here");
    };
    const analytics = new Map<string, unknown>();
    const rollup: unknown[] = [];
    const inserted = new Set<string>();
    const routed = vendorQueryClient({
      vendor: clickHouse,
      indexes: [...EVALUATION_ID_INDEXES, ...EVALUATION_SECOND_ID_INDEXES],
    });
    const repository = ClickHouseEvaluationRepository.create({
      resolveClient: async (tenant) => {
        writing("runs");
        return new ClickHouseEvaluationSession(routed, tenant);
      },
      resolveQueryClient: async () => routed,
    });
    const traces = new ErasedTraces();
    traces.deleteForever({ projectId: tenantId, traceId: ERASED });
    const erasedTraces = EvaluationErasedTraceService.create({ traces: traces.api });
    const retention = createEventingRetentionConfiguration({ defaultRetentionDays: 49 });
    const queue = new SteppedQueue();
    const runtime = new EventSourcing({
      eventStore: EventingClickHouseEventStore.create({
        repository: EventingClickHouseEventRepository.create({
          resolveClient: async () => ({
            query: ({ query, query_params, format }) =>
              clickHouse.query({ query, query_params, format }),
            insert: ({ table, values, format }) =>
              clickHouse.insert({ table, values: [...values], format }),
          }),
          retention,
        }),
        retention,
      }),
      queueFactory: (definition) => queue.serve(definition),
    });
    const pipeline = runtime.register(
      createEvaluationProcessingPipeline({
        ...EvaluationProcessingStoresAdapter.create({
          runs: EvaluationRunProjectionService.create({
            repository,
            retention: {
              getPlatformDefaultRetentionDays: () => 49,
              findRetentionDays: async () => [],
            },
          }),
          analytics: createApiFixture<EvaluationAnalyticsWrites>({
            findEvaluationAnalytics: async () => null,
            upsertEvaluationAnalytics: async ({ row, retentionDays }) => {
              writing("analytics");
              analytics.set(row.evaluationId, { ...row, retentionDays });
            },
            upsertEvaluationAnalyticsBatch: async (entries) => {
              writing("analytics");
              for (const { row, retentionDays } of entries) {
                analytics.set(row.evaluationId, { ...row, retentionDays });
              }
            },
            appendEvaluationAnalyticsRollup: async ({ row, retentionDays }) => {
              writing("rollup");
              rollup.push({ ...row, retentionDays });
            },
            appendEvaluationAnalyticsRollupBatch: async ({
              rows,
              retentionDays,
              deduplicationToken = randomUUID(),
            }) => {
              writing("rollup");
              if (inserted.has(deduplicationToken)) return;
              inserted.add(deduplicationToken);
              rollup.push(...rows.map((row) => ({ ...row, retentionDays })));
            },
          }),
          analyticsFoldCache: MemoryEvaluationAnalyticsFoldCacheRepository.create(),
          defaultRetentionDays: () => 49,
          tenantRetention: {
            resolve: async () => ({ traces: 365, scenarios: 30, experiments: 30 }),
          },
          authorizeFoldRead: ownProofAuthorizer,
          erasedTraces,
          eraseTraces: async () => undefined,
        }).buildStores(),
        executeEvaluationCommand: ExecuteEvaluationCommand.create({ execute: async () => [] }),
        erasedTraces,
      }),
    );
    const dispatcher = EvaluationCommandDispatcherService.create();
    dispatcher.connect(pipeline.commands);

    const withoutWrite = (row: unknown): unknown =>
      JSON.parse(JSON.stringify(row).replaceAll(tenantId, "project"), (key, value: unknown) =>
        OF_THE_WRITE.test(key) ? undefined : value,
      );
    const read = async (query: string) => {
      const answer = await clickHouse.query({
        query,
        query_params: { tenantId },
        format: "JSONEachRow",
      });
      return (await answer.json()).map(withoutWrite);
    };
    return {
      tenantId,
      dispatcher,
      queue,
      /** One import command, whose job a test may have delivered more than once. */
      importOf: (evaluations: ReportEvaluationCommandData[]) => {
        const job = { tenantId, batchId: randomUUID(), occurredAt: nowEpochMs(), evaluations };
        return { deliver: () => pipeline.commands.importEvaluations.send(job) };
      },
      held: async () => ({
        runs: await read(
          "SELECT * FROM evaluation_runs FINAL WHERE TenantId = {tenantId:String} ORDER BY EvaluationId",
        ),
        events: await read(
          "SELECT * FROM event_log FINAL WHERE TenantId = {tenantId:String} ORDER BY AggregateId",
        ),
        analytics: [...analytics.values()]
          .map(withoutWrite)
          .toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
        rollup: rollup
          .map(withoutWrite)
          .toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      }),
    };
  }

  /** The rows the same evaluations leave when each is reported on its own. */
  const reportedOneByOne = async () => {
    const { tenantId, dispatcher, queue, held } = worker();
    for (const evaluation of evaluationsOf(tenantId)) await dispatcher.reportEvaluation(evaluation);
    await queue.drain({ rounds: 5 });
    expect(queue.failures).toEqual([]);
    return held();
  };

  describe("when they are imported together", () => {
    /** @scenario "Evaluations imported together leave the rows their own reports would" */
    it("leaves the rows of one report each, and no job behind", async () => {
      const { tenantId, dispatcher, queue, held } = worker();
      const evaluations = evaluationsOf(tenantId);

      await dispatcher.importEvaluations({ projectId: tenantId, evaluations });
      expect(queue.stagedCount).toBe(1);
      await queue.drain();

      expect(queue.failures).toEqual([]);
      expect(queue.stagedCount).toBe(0);
      const rows = await held();
      expect(rows.runs).toHaveLength(evaluations.length);
      expect(rows).toEqual(await reportedOneByOne());
    }, 120_000);
  });

  describe("when a write is refused once and the job runs again", () => {
    /** @scenario "An import retried after a refused write counts no evaluation twice" */
    it.each<Store>(["runs", "analytics", "rollup"])(
      "leaves the same rows after %s",
      async (refused) => {
        const { tenantId, dispatcher, queue, held } = worker({ refused });

        await dispatcher.importEvaluations({
          projectId: tenantId,
          evaluations: evaluationsOf(tenantId),
        });
        await queue.drain({ rounds: 2 });

        expect(queue.failures).toHaveLength(1);
        expect(await held()).toEqual(await reportedOneByOne());
      },
      120_000,
    );
  });

  describe("when the job is delivered again and one was reported live in between", () => {
    const newer = (tenantId: string) => ({
      ...evaluationsOf(tenantId)[1]!,
      score: 0.2,
      passed: false,
      occurredAt: OLD + 60_000,
    });
    const importedThenReported = async () => {
      const { tenantId, dispatcher, queue, held } = worker();
      for (const each of [...evaluationsOf(tenantId), newer(tenantId)]) {
        await dispatcher.reportEvaluation(each);
        await queue.drain({ rounds: 5 });
      }
      expect(queue.failures).toEqual([]);
      return withoutSchedule(await held());
    };
    /**
     * A live report does not find a run this old, so it files the run under its own time. Two live
     * reports of one evaluation leave one or two rollup rows, as the log has merged them or not.
     */
    const withoutSchedule = <Held extends { runs: unknown[]; rollup: unknown[] }>(held: Held) => ({
      ...held,
      runs: held.runs.map((run) => ({ ...(run as object), ScheduledAt: undefined })),
      rollup: held.rollup.filter((row) => !isOfTwiceReported(row)),
    });
    const scoreSumOf = (row: unknown) => (row as { scoreSum: number }).scoreSum;
    const isOfTwiceReported = (row: unknown) => [0.2, 1].includes(scoreSumOf(row));

    /** @scenario "Evaluations whose import is delivered again count once" */
    it.each<{ refused?: Store }>([{}, { refused: "rollup" }])(
      "keeps the live report and counts each once (%o)",
      async ({ refused }) => {
        const { tenantId, dispatcher, queue, importOf, held } = worker({
          ...(refused && { refused }),
        });
        const job = importOf(evaluationsOf(tenantId));
        await job.deliver();
        await queue.drain();
        expect(queue.failures).toHaveLength(refused ? 1 : 0);

        await dispatcher.reportEvaluation(newer(tenantId));
        await queue.drain({ rounds: 5, newestFirst: true });
        await job.deliver();
        await queue.drain({ rounds: 5 });

        expect(queue.failures).toHaveLength(refused ? 1 : 0);
        const rows = await held();
        expect(withoutSchedule(rows)).toEqual(await importedThenReported());
        const ofReport = (score: number) =>
          rows.rollup.filter((row) => scoreSumOf(row) === score).length;
        // The import adds its row once, or not at all when the log kept only the live report.
        expect(refused ? [0, 1] : [1]).toContain(ofReport(1));
        expect([0, 1]).toContain(ofReport(0.2));
      },
      120_000,
    );

    /** @scenario "Evaluations imported onto live ones count once" */
    it("counts each once when they were reported live before the import", async () => {
      const { tenantId, dispatcher, queue, importOf, held } = worker();
      const [first] = evaluationsOf(tenantId);
      await dispatcher.reportEvaluation(first!);
      await queue.drain({ rounds: 5 });

      const job = importOf(evaluationsOf(tenantId));
      for (let delivery = 0; delivery < 2; delivery++) {
        await job.deliver();
        await queue.drain({ rounds: 5 });
      }

      expect(queue.failures).toEqual([]);
      expect(await held()).toEqual(await reportedOneByOne());
    }, 120_000);
  });

  describe("when they are sent twice before the first job runs", () => {
    /** @scenario "Evaluations sent twice at once count once" */
    it("adds no row for the second job", async () => {
      const { tenantId, dispatcher, queue, held } = worker();
      const evaluations = evaluationsOf(tenantId);

      await dispatcher.importEvaluations({ projectId: tenantId, evaluations });
      await sleep(2);
      await dispatcher.importEvaluations({ projectId: tenantId, evaluations });
      expect(queue.stagedCount).toBe(2);
      await queue.drain({ rounds: 3 });

      expect(queue.failures).toEqual([]);
      expect(await held()).toEqual(await reportedOneByOne());
    }, 120_000);
  });

  describe("when one import names an evaluation twice", () => {
    /** @scenario "An evaluation named twice in one import counts once" */
    it("keeps the first result and counts it once", async () => {
      const { tenantId, dispatcher, queue, held } = worker();
      const evaluations = evaluationsOf(tenantId);

      await dispatcher.importEvaluations({
        projectId: tenantId,
        evaluations: [...evaluations, { ...evaluations[1]!, score: 0.2, passed: false }],
      });
      await queue.drain();

      expect(queue.failures).toEqual([]);
      expect(await held()).toEqual(await reportedOneByOne());
    }, 120_000);
  });

  describe("when each is a week older than the next", () => {
    /** @scenario "Evaluations of many weeks are all stored" */
    it("cuts the commands to what ClickHouse takes in one insert", async () => {
      const { tenantId, dispatcher, queue, held } = worker();
      onTestFinished(() => dropPartitionsOfTenant({ client: clickHouse, tenantId }));
      const [first] = evaluationsOf(tenantId);

      await dispatcher.importEvaluations({
        projectId: tenantId,
        evaluations: Array.from({ length: 200 }, (_, week) => ({
          ...first!,
          evaluationId: `evaluation-${week}`,
          occurredAt: OLD - week * 7 * DAY_MS,
        })),
      });
      expect(queue.stagedCount).toBe(4);
      await queue.drain();

      expect(queue.failures).toEqual([]);
      const rows = await held();
      expect(rows.analytics).toHaveLength(200);
      expect(rows.runs).toHaveLength(200);
    }, 120_000);
  });

  describe("when one is of a trace deleted forever", () => {
    /** @scenario "An evaluation of a trace deleted forever is not imported" */
    it("stores only the kept trace's", async () => {
      const { tenantId, dispatcher, queue, held } = worker();
      const [kept, gone] = evaluationsOf(tenantId);

      await dispatcher.importEvaluations({
        projectId: tenantId,
        evaluations: [kept!, { ...gone!, traceId: ERASED }],
      });
      await queue.drain();

      const rows = await held();
      expect(Object.values(rows).map((each) => each.length)).toEqual([1, 1, 1, 1]);
      expect(rows.runs).toEqual([expect.objectContaining({ EvaluationId: kept!.evaluationId })]);
    }, 120_000);
  });
});
