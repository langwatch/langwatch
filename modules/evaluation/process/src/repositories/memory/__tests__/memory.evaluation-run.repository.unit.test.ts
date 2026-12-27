/**
 * @vitest-environment node
 * The memory twin of the run reads looks back by ScheduledAt as ClickHouse does.
 * @see modules/evaluation/specs/online-evaluation-conversation-level.feature
 */
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import { MemoryEvaluationRunRepository } from "../memory.evaluation-run.repository.ts";

const TENANT = "project-runs";
const TRACE = "trace-runs";
const DAY_MS = 24 * 60 * 60 * 1000;

function runScheduled({
  evaluationId,
  daysAgo,
}: {
  evaluationId: string;
  daysAgo: number;
}): EvaluationRunData {
  const scheduledAt = nowInstant().epochMilliseconds - daysAgo * DAY_MS;
  return {
    evaluationId,
    evaluatorId: "evaluator-1",
    evaluatorType: "langevals/exact_match",
    evaluatorName: "Exact match",
    traceId: TRACE,
    isGuardrail: false,
    status: "processed",
    score: 1,
    passed: true,
    label: null,
    details: null,
    inputs: null,
    error: null,
    errorDetails: null,
    createdAt: scheduledAt,
    updatedAt: scheduledAt,
    LastEventOccurredAt: scheduledAt,
    archivedAt: null,
    scheduledAt,
    startedAt: scheduledAt,
    completedAt: scheduledAt,
    costId: null,
  };
}

describe("given runs on a trace scheduled 2 and 20 days ago", () => {
  /** @scenario "The judged mark survives a lost claim through the run" */
  it("reads the last seven days by default and further only with a longer lookback", async () => {
    const runs = MemoryEvaluationRunRepository.create();
    await runs.upsert({
      tenantId: TENANT,
      data: runScheduled({ evaluationId: "new", daysAgo: 2 }),
    });
    await runs.upsert({
      tenantId: TENANT,
      data: runScheduled({ evaluationId: "old", daysAgo: 20 }),
    });
    const read = (lookbackDays?: number) =>
      runs.findByTraceId({
        authorization: ownProof({ projectId: TENANT }),
        traceId: TRACE,
        ...(lookbackDays === undefined ? {} : { lookbackDays }),
      });

    expect((await read()).map((run) => run.evaluationId)).toEqual(["new"]);
    expect((await read(30)).map((run) => run.evaluationId).toSorted()).toEqual(["new", "old"]);
  });
});

describe("given a run stored with its inputs", () => {
  it("leaves the inputs out of a trace read that asks for none", async () => {
    const runs = MemoryEvaluationRunRepository.create();
    const run = runScheduled({ evaluationId: "with-inputs", daysAgo: 1 });
    await runs.upsert({ tenantId: TENANT, data: { ...run, inputs: { input: "hi" } } });
    const read = { authorization: ownProof({ projectId: TENANT }), traceIds: [TRACE] };

    expect((await runs.findTraceEvaluations(read))[0]?.inputs).toEqual({ input: "hi" });
    const light = await runs.findTraceEvaluations({ ...read, withoutInputs: true });
    expect(light[0]?.inputs).toBeNull();
  });
});
