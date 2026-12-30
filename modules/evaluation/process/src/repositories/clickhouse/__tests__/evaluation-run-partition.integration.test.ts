/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluation-run.feature
 * An evaluation_runs row's partition (week of ScheduledAt) must come from the run's events, never
 * from the wall clock of the fold, so folding the same events again lands in the same partition.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import {
  evaluationReportedEventSchema,
  type EvaluationReportedEvent,
  type EvaluationRunData,
} from "@langwatch/evaluation-contract";
import type { FoldProjectionStore } from "@langwatch/eventing";
import { generate } from "@langwatch/ksuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import { EvaluationRunFoldProjection } from "../../../eventing/evaluation-run.projection.ts";
import { EvaluationRunClickHouseWriteRepository } from "../evaluation-run-write.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const DAY_MS = 86_400_000;
const tenantId = `test-evaluation-partition-${generate("test").toString()}`;
const evaluationId = `eval-${generate("test").toString()}`;
/** A Monday noon, so two weeks later is certainly another toYearWeek partition. */
const REPORTED_AT = Date.parse("2026-11-02T12:00:00.000Z");

const reported: EvaluationReportedEvent = evaluationReportedEventSchema.parse({
  id: `event-${evaluationId}`,
  aggregateId: evaluationId,
  aggregateType: "evaluation",
  tenantId,
  createdAt: REPORTED_AT,
  occurredAt: REPORTED_AT,
  type: "lw.evaluation.reported",
  version: "2025-01-14",
  data: {
    evaluationId,
    evaluatorId: "sdk-evaluator",
    evaluatorType: "custom",
    traceId: `trace-${evaluationId}`,
    status: "processed",
    passed: true,
    score: 1,
  },
});

/** Folds the run's events from an empty state at `nowMs`, as a live fold or a replay does. */
function foldedAt(nowMs: number): EvaluationRunData {
  vi.setSystemTime(nowMs);
  const store: FoldProjectionStore<EvaluationRunData> = {
    get: async () => ({ kind: "empty" as const }),
    store: async () => {},
  };
  const projection = EvaluationRunFoldProjection.create({ store });
  return projection.apply(projection.init(), reported);
}

let clickHouse: ClickHouseClient;

describe.skipIf(!clickHouseUrl)("an evaluation_runs row folded again", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
  }, 120_000);

  afterAll(async () => {
    vi.useRealTimers();
    if (clickHouse) await deleteSeededTenantRows({ client: clickHouse, tenantId });
  });

  describe("given an evaluation reported by the SDK, folded and stored", () => {
    describe("when its events are folded again from scratch two weeks later", () => {
      /** @scenario A reported evaluation keeps its partition when its run is folded again */
      it("keeps the run in one weekly partition, scheduled when it was reported", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const writes = EvaluationRunClickHouseWriteRepository.create({
          resolveClient: async () => clickHouse as never,
        });
        await writes.upsert({ data: foldedAt(REPORTED_AT + 1_000), tenantId });
        await writes.upsert({ data: foldedAt(REPORTED_AT + 14 * DAY_MS), tenantId });
        vi.useRealTimers();

        const result = await clickHouse.query({
          query: `
            SELECT
              toUInt32(uniqExact(_partition_id)) AS partitions,
              toUnixTimestamp64Milli(min(ScheduledAt)) AS firstScheduledAt,
              toUnixTimestamp64Milli(max(ScheduledAt)) AS lastScheduledAt
            FROM evaluation_runs
            WHERE TenantId = {tenantId:String} AND EvaluationId = {evaluationId:String}
          `,
          query_params: { tenantId, evaluationId },
          format: "JSONEachRow",
        });
        const [row] = await result.json<{
          partitions: number;
          firstScheduledAt: string;
          lastScheduledAt: string;
        }>();

        expect(row?.partitions).toBe(1);
        expect(Number(row?.firstScheduledAt)).toBe(REPORTED_AT);
        expect(Number(row?.lastScheduledAt)).toBe(REPORTED_AT);
      });
    });
  });
});
