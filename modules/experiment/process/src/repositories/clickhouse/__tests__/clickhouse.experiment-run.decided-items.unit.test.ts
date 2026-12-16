import { listRunsResponseSchema } from "@langwatch/experiment-contract";
/** @see modules/experiment/specs/experiment-run-summary-verdicts.feature */
import { describe, expect, it } from "vitest";

import { ClickHouseExperimentRunRepository } from "../clickhouse.experiment-run.repository.ts";

const runRow = {
  TenantId: "project_1",
  ExperimentId: "experiment_1",
  RunId: "run_1",
  WorkflowVersionId: null,
  Total: 10,
  Progress: 10,
  Targets: "[]",
  CreatedAt: "2026-01-01 00:00:00.000",
  UpdatedAt: "2026-01-01 00:00:00.000",
  FinishedAt: "2026-01-01 00:01:00.000",
  StoppedAt: null,
};

const breakdown = (extra: Record<string, unknown>) => ({
  ExperimentId: "experiment_1",
  RunId: "run_1",
  ...extra,
});

function rowsFor({ query, rows }: { query: string; rows: Record<string, unknown>[] }) {
  if (query.includes("FROM experiment_runs")) return [runRow];
  return query.includes("datasetCost") ? [] : rows;
}

async function listedRun(rows: Record<string, unknown>[]) {
  const repository = ClickHouseExperimentRunRepository.create({
    workflowVersions: { findByIds: async () => ({}) } as never,
    tupleParam: (values: string[]) => values,
    telemetry: {
      trace: async <T>(_input: unknown, operation: () => Promise<T>) => operation(),
      warnOldRuns: () => {},
      error: () => {},
      warn: () => {},
    },
    resolveClient: async () => ({
      query: async ({ query }) => ({
        json: async <T>() => rowsFor({ query, rows }) as T[],
      }),
    }),
  });
  const grouped = await repository.findAll({
    projectId: "project_1",
    experimentIds: ["experiment_1"],
  });
  return grouped.experiment_1![0]!;
}

describe("a listed run's evaluator summary", () => {
  /** @scenario A listed run says how many items each pass/fail scorer decided */
  it("carries the items a pass/fail scorer decided, not the cells it was asked about", async () => {
    const run = await listedRun([
      breakdown({
        EvaluatorId: "c",
        EvaluatorName: "correct",
        avgScore: 0.667,
        passRate: 2 / 3,
        hasPassedCount: 3,
      }),
    ]);
    expect(run.summary.evaluations.c).toEqual({
      name: "correct",
      averageScore: 0.667,
      averagePassed: 2 / 3,
      decidedItems: 3,
    });
  });

  /** @scenario A listed run says how many items each pass/fail scorer decided */
  it("reads the count when ClickHouse sends a 64-bit integer as a string", async () => {
    const run = await listedRun([
      breakdown({
        EvaluatorId: "c",
        EvaluatorName: "correct",
        avgScore: 0.667,
        passRate: 2 / 3,
        hasPassedCount: "3" as unknown as number,
      }),
    ]);
    expect(run.summary.evaluations.c?.decidedItems).toBe(3);
  });

  /** @scenario A scorer with no verdicts carries no decided count */
  it("carries no count for a scorer that returned scores only", async () => {
    const run = await listedRun([
      breakdown({
        EvaluatorId: "s",
        EvaluatorName: "similarity",
        avgScore: 0.4,
        passRate: null,
        hasPassedCount: 0,
      }),
    ]);
    expect(run.summary.evaluations.s).toEqual({ name: "similarity", averageScore: 0.4 });
  });

  /** @scenario The public run list never carries the decided count */
  it("is dropped by the public REST run list schema", async () => {
    const run = await listedRun([
      breakdown({
        EvaluatorId: "c",
        EvaluatorName: "correct",
        avgScore: 0.5,
        passRate: 0.5,
        hasPassedCount: 4,
      }),
    ]);
    const answered = listRunsResponseSchema.parse({
      experimentId: "experiment_1",
      experimentSlug: "slug",
      runs: [run],
      pagination: { page: 1, pageSize: 20, totalHits: 1, hasMore: false },
    });
    expect(answered.runs[0]?.summary.evaluations.c).toEqual({
      name: "correct",
      averageScore: 0.5,
      averagePassed: 0.5,
    });
  });
});
