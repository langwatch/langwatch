/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluation-result-columns.feature
 * The result columns a run records, folded from its reported event, written to the migrated
 * evaluation_runs table and read back.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import {
  evaluationReportedEventSchema,
  type EvaluationReportedEvent,
  type EvaluationResultColumns,
  type EvaluationRunData,
} from "@langwatch/evaluation-contract";
import type { FoldProjectionStore } from "@langwatch/eventing";
import { generate } from "@langwatch/ksuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import { EvaluationRunFoldProjection } from "../../../eventing/evaluation-run.projection.ts";
import { EvaluationRunClickHouseReadRepository } from "../evaluation-run-read.repository.ts";
import { EvaluationRunClickHouseWriteRepository } from "../evaluation-run-write.repository.ts";
import { authorizedClickHouseFor } from "./support/authorized-clickhouse.support.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const tenantId = `test-result-columns-${generate("test").toString()}`;
const traceId = `trace-${generate("test").toString()}`;

const COLUMNS = {
  origin: "online",
  engine: "llm_judge",
  judgedOn: "text",
  reason: "refund_promised",
  conversationId: "thread-1",
  costUsd: 0.0025,
  judgeInputTokens: 2100,
  judgeCacheReadTokens: 1700,
} as const satisfies EvaluationResultColumns;

/** A reported event as the wire carries it; the result columns absent as before they existed. */
function reportedEvent({
  evaluationId,
  columns,
}: {
  evaluationId: string;
  columns?: EvaluationResultColumns;
}): EvaluationReportedEvent {
  const now = Date.now();
  return evaluationReportedEventSchema.parse({
    id: `event-${evaluationId}`,
    aggregateId: evaluationId,
    aggregateType: "evaluation",
    tenantId,
    createdAt: now,
    occurredAt: now,
    type: "lw.evaluation.reported",
    version: "2025-01-14",
    data: {
      evaluationId,
      evaluatorId: "monitor-columns",
      evaluatorType: "langevals/llm_boolean",
      traceId,
      status: "processed",
      passed: false,
      ...columns,
    },
  });
}

function folded(event: EvaluationReportedEvent) {
  const store: FoldProjectionStore<EvaluationRunData> = {
    get: async () => ({ kind: "empty" as const }),
    store: async () => {},
  };
  const projection = EvaluationRunFoldProjection.create({ store });
  const now = Date.now();
  return {
    ...projection.handleEvaluationReported(event, projection.init()),
    scheduledAt: now,
    createdAt: now,
    updatedAt: now,
    LastEventOccurredAt: now,
  };
}

let clickHouse: ClickHouseClient;
let reads: EvaluationRunClickHouseReadRepository;

describe.skipIf(!clickHouseUrl)("the result columns on an evaluation run", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    const writes = EvaluationRunClickHouseWriteRepository.create({
      resolveClient: async () => clickHouse as never,
    });
    reads = EvaluationRunClickHouseReadRepository.create({
      clickhouse: authorizedClickHouseFor(clickHouse),
    });
    for (const event of [
      reportedEvent({ evaluationId: "eval-with-columns", columns: COLUMNS }),
      reportedEvent({ evaluationId: "eval-without-columns" }),
      reportedEvent({ evaluationId: "eval-evaluate", columns: { origin: "evaluate" } }),
    ]) {
      await writes.upsert({ data: folded(event), tenantId });
    }
  }, 120_000);

  afterAll(async () => {
    if (clickHouse) await deleteSeededTenantRows({ client: clickHouse, tenantId });
  });

  async function storedRun(evaluationId: string) {
    const runs = await reads.findByTraceId({
      authorization: ownProof({ projectId: tenantId }),
      traceId,
    });
    const run = runs.find((candidate) => candidate.evaluationId === evaluationId);
    if (!run) throw new Error(`run ${evaluationId} was not stored`);
    return run;
  }

  describe("given a reported event with every result column set", () => {
    /** @scenario The result columns are stored on the run and read back */
    it("stores each column and reads it back, and a run without them reads null", async () => {
      expect(await storedRun("eval-with-columns")).toMatchObject(COLUMNS);
      const result = await clickHouse.query({
        query: `
          SELECT Origin, Engine, JudgedOn, Reason, ConversationId, CostUsd,
            toInt32(JudgeInputTokens) AS JudgeInputTokens,
            toInt32(JudgeCacheReadTokens) AS JudgeCacheReadTokens
          FROM evaluation_runs
          WHERE TenantId = {tenantId:String} AND EvaluationId = 'eval-with-columns'
        `,
        query_params: { tenantId },
        format: "JSONEachRow",
      });
      expect(await result.json()).toEqual([
        {
          Origin: "online",
          Engine: "llm_judge",
          JudgedOn: "text",
          Reason: "refund_promised",
          ConversationId: "thread-1",
          CostUsd: 0.0025,
          JudgeInputTokens: 2100,
          JudgeCacheReadTokens: 1700,
        },
      ]);

      expect(await storedRun("eval-without-columns")).toMatchObject({
        origin: null,
        engine: null,
        judgedOn: null,
        reason: null,
        conversationId: null,
        costUsd: null,
        judgeInputTokens: null,
        judgeCacheReadTokens: null,
      });
    });
  });

  describe("given a reported event of a plain evaluate call", () => {
    /** @scenario An evaluate run is stored and read back with its origin */
    it("stores origin evaluate and reads it back", async () => {
      expect(await storedRun("eval-evaluate")).toMatchObject({ origin: "evaluate" });
    });
  });
});
