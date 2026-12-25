/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-version-on-run.feature
 * The evaluator version a run was judged by, folded from its reported event, written to the
 * migrated evaluation_runs table and read back.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import {
  evaluationReportedEventSchema,
  type EvaluationReportedEvent,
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

const tenantId = `test-evaluator-version-${generate("test").toString()}`;
const traceId = `trace-${generate("test").toString()}`;

/** A reported event as the wire carries it; `evaluatorVersion` absent as before the field. */
function reportedEvent({
  evaluationId,
  evaluatorVersion,
}: {
  evaluationId: string;
  evaluatorVersion?: number;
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
      evaluatorId: "monitor-versioned",
      evaluatorType: "langevals/exact_match",
      traceId,
      status: "processed",
      passed: true,
      score: 1,
      ...(evaluatorVersion === undefined ? {} : { evaluatorVersion }),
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

describe.skipIf(!clickHouseUrl)("the evaluator version on an evaluation run", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    const writes = EvaluationRunClickHouseWriteRepository.create({
      resolveClient: async () => clickHouse as never,
    });
    reads = EvaluationRunClickHouseReadRepository.create({
      clickhouse: authorizedClickHouseFor(clickHouse),
    });
    for (const event of [
      reportedEvent({ evaluationId: "eval-versioned", evaluatorVersion: 4 }),
      reportedEvent({ evaluationId: "eval-unversioned" }),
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

  describe("given a reported event that names evaluator version 4", () => {
    /** @scenario The evaluator version is stored on the run and read back */
    it("stores the version and reads it back", async () => {
      expect((await storedRun("eval-versioned")).evaluatorVersion).toBe(4);
      const result = await clickHouse.query({
        query:
          "SELECT EvaluatorVersion FROM evaluation_runs WHERE TenantId = {tenantId:String} AND EvaluationId = 'eval-versioned'",
        query_params: { tenantId },
        format: "JSONEachRow",
      });
      expect(await result.json()).toEqual([{ EvaluatorVersion: 4 }]);
    });
  });

  describe("given a reported event written before runs carried an evaluator version", () => {
    /** @scenario A run reported without an evaluator version still folds */
    it("folds the run and reads it back with no version", async () => {
      const run = await storedRun("eval-unversioned");

      expect([run.status, run.passed, run.evaluatorVersion]).toEqual(["processed", true, null]);
    });
  });
});
