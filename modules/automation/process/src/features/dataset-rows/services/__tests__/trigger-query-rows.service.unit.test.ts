/** Spec: modules/automation/specs/trigger-dataset-rows.feature */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { TRIGGER_EVALUATION_ORIGIN_GUARD } from "@langwatch/automation-contract";
import type { EvaluationApi, EvaluationRunData } from "@langwatch/evaluation-contract";
import { isDispatchError } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  refuseHiddenTools,
  TOOLS_RESTRICTED_PROJECT,
} from "../../../../__tests__/fixtures/tools-restricted-project.fixture.ts";
import { failingResultsPlan, tracesRowsPlan } from "../../../../__tests__/testing.ts";
import { TriggerQueryRowsService } from "../trigger-query-rows.service.ts";

type Hydration = Parameters<AnalyticsApi["hydrateLangWatchQLTextPage"]>[0];

function storedRun(overrides: Partial<EvaluationRunData>): EvaluationRunData {
  return {
    evaluationId: "eval-1",
    evaluatorId: "monitor_1",
    evaluatorType: "langevals/llm_boolean",
    evaluatorName: null,
    traceId: "trace-1",
    isGuardrail: false,
    status: "processed",
    score: null,
    passed: false,
    label: null,
    details: null,
    inputs: null,
    error: null,
    errorDetails: null,
    createdAt: 1,
    updatedAt: 1,
    LastEventOccurredAt: 1,
    archivedAt: null,
    scheduledAt: null,
    startedAt: null,
    completedAt: 1,
    costId: null,
    origin: "online",
    ...overrides,
  };
}

function serviceOver(input: {
  rows: Record<string, unknown>[];
  inputs?: Record<string, unknown>;
  runs?: EvaluationRunData[];
  limited?: boolean;
  truncated?: boolean;
}) {
  const reads: Hydration[] = [];
  const inputReads: { evaluationId: string }[] = [];
  const service = TriggerQueryRowsService.create({
    analytics: createApiFixture<AnalyticsApi>({
      resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
      ...TOOLS_RESTRICTED_PROJECT,
      assertLangWatchQLWithinBounds: async () => {
        if (input.limited) throw new Error("past the per-minute limit");
      },
      validateLangWatchQL: ({ protections }) => {
        refuseHiddenTools(protections);
        return { parameters: [], appFunctions: [] };
      },
      hydrateLangWatchQLTextPage: async (hydration) => {
        reads.push(hydration);
        return { rows: input.rows, isComplete: !input.truncated };
      },
    }),
    evaluations: createApiFixture<EvaluationApi>({
      resolveRunInputs: async (lookup) => {
        inputReads.push({ evaluationId: lookup.evaluationId });
        return input.inputs ?? {};
      },
      findRunsByTraceId: async () => input.runs ?? [],
    }),
  });

  return { service, reads, inputReads };
}

const tracesTrigger = {
  query: "SELECT TraceId, CapturedInput, TotalCost FROM traces WHERE TotalCost > 1",
  matchPlan: tracesRowsPlan("TotalCost > 1"),
};

describe("TriggerQueryRowsService", () => {
  /** @scenario "A traces query with no mapping appends the selected columns of the matched trace" */
  it("reads the statement as the project for the matched trace only", async () => {
    const { service, reads } = serviceOver({
      rows: [{ TraceId: "trace-1", CapturedInput: "hi", TotalCost: 2.5 }],
    });

    const rows = await service.findSelectedRows({
      trigger: tracesTrigger,
      tenantId: "project-1",
      traceId: "trace-1",
      occurredAtMs: 100_000_000,
    });

    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ sql: tracesTrigger.query, traceIds: ["trace-1"] });
    expect(rows).toEqual([{ TraceId: "trace-1", CapturedInput: "hi", TotalCost: 2.5 }]);
  });

  /** @scenario "A saved automation keeps writing its rows in a project that restricts tool calls" */
  it("reads a statement that selects tool calls while the project restricts them", async () => {
    const { service } = serviceOver({ rows: [{ TraceId: "trace-1", messages: "[]" }] });

    const rows = await service.findSelectedRows({
      trigger: {
        query: "SELECT TraceId, llm_messages(TraceId) AS messages FROM traces WHERE TotalCost > 1",
        matchPlan: tracesRowsPlan("TotalCost > 1"),
      },
      tenantId: "project-1",
      traceId: "trace-1",
      occurredAtMs: 100_000_000,
    });

    expect(rows).toEqual([{ TraceId: "trace-1", messages: "[]" }]);
  });

  /** @scenario "An evaluations query adds the evaluation's variables from its inputs" */
  it("adds the inputs of the matched result when the statement selects no evaluation id", async () => {
    const { service, inputReads } = serviceOver({
      rows: [{ TraceId: "trace-1", Passed: false, Reason: "off topic" }],
      inputs: { input: "what is up", output: { text: "nothing" } },
      runs: [
        storedRun({ evaluationId: "eval-other", evaluatorId: "monitor_2", createdAt: 9 }),
        storedRun({ evaluationId: "eval-passed", passed: true, createdAt: 8 }),
        storedRun({ evaluationId: "eval-old", createdAt: 1 }),
        storedRun({ evaluationId: "eval-1", createdAt: 5 }),
      ],
    });

    const rows = await service.findSelectedRows({
      trigger: {
        query:
          "SELECT TraceId, Passed, Reason FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
        matchPlan: failingResultsPlan("monitor_1"),
      },
      tenantId: "project-1",
      traceId: "trace-1",
      occurredAtMs: 100_000_000,
    });

    expect(inputReads).toEqual([{ evaluationId: "eval-1" }]);
    expect(rows).toEqual([
      {
        TraceId: "trace-1",
        Passed: 0,
        Reason: "off topic",
        input: "what is up",
        output: '{"text":"nothing"}',
      },
    ]);
  });

  it("adds the evaluation's inputs of the id the statement selects", async () => {
    const { service, inputReads } = serviceOver({
      rows: [{ TraceId: "trace-1", EvaluationId: "eval-1", Passed: false, Reason: "off topic" }],
      inputs: { input: "what is up", output: { text: "nothing" } },
    });

    const rows = await service.findSelectedRows({
      trigger: {
        query:
          "SELECT TraceId, EvaluationId, Passed, Reason FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
        matchPlan: failingResultsPlan("monitor_1"),
      },
      tenantId: "project-1",
      traceId: "trace-1",
      occurredAtMs: 100_000_000,
    });

    expect(inputReads).toEqual([{ evaluationId: "eval-1" }]);
    expect(rows).toEqual([
      {
        TraceId: "trace-1",
        EvaluationId: "eval-1",
        Passed: 0,
        Reason: "off topic",
        input: "what is up",
        output: '{"text":"nothing"}',
      },
    ]);
  });

  /** @scenario "Each row of an evaluations query carries its own evaluation's variables" */
  it("gives each row the inputs of the result its columns name", async () => {
    const plan = {
      ...failingResultsPlan("monitor_1"),
      evaluationRow: [{ column: "Passed" as const, operator: "equals" as const, value: 0 }],
    };
    const { service, inputReads } = serviceOver({
      rows: [
        { TraceId: "trace-1", EvaluatorId: "monitor_1", Passed: false },
        { TraceId: "trace-1", EvaluatorId: "monitor_2", Passed: false },
      ],
      runs: [
        storedRun({ evaluationId: "eval-m2", evaluatorId: "monitor_2", createdAt: 9 }),
        storedRun({ evaluationId: "eval-m1", evaluatorId: "monitor_1", createdAt: 5 }),
      ],
    });

    await service.findSelectedRows({
      trigger: {
        query:
          "SELECT TraceId, EvaluatorId, Passed FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
        matchPlan: plan,
      },
      tenantId: "project-1",
      traceId: "trace-1",
      occurredAtMs: 100_000_000,
    });

    expect(inputReads).toEqual([{ evaluationId: "eval-m1" }, { evaluationId: "eval-m2" }]);
  });

  /** @scenario "An evaluations query reads only online and guardrail results" */
  it("reads an evaluations statement with the origin guard added", async () => {
    const { service, reads } = serviceOver({
      rows: [{ TraceId: "trace-1", EvaluationId: "eval-1" }],
    });

    await service.findSelectedRows({
      trigger: {
        query:
          "SELECT TraceId, EvaluationId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
        matchPlan: failingResultsPlan("monitor_1"),
      },
      tenantId: "project-1",
      traceId: "trace-1",
      occurredAtMs: 100_000_000,
    });

    expect(reads[0]?.sql).toBe(
      `SELECT TraceId, EvaluationId FROM evaluations WHERE ${TRIGGER_EVALUATION_ORIGIN_GUARD} AND (EvaluatorId = 'monitor_1' AND Passed = 0)`,
    );
  });

  /** @scenario "A trace the read does not return yet still lands with its id" */
  it("answers the trace id alone when the read returns no row for it", async () => {
    const { service } = serviceOver({ rows: [] });

    const rows = await service.findSelectedRows({
      trigger: tracesTrigger,
      tenantId: "project-1",
      traceId: "trace-1",
      occurredAtMs: 100_000_000,
    });

    expect(rows).toEqual([{ TraceId: "trace-1" }]);
  });

  /** @scenario "A read past the project's query limit is retried" */
  it("fails as a retryable dispatch and reads nothing past the limit", async () => {
    const { service, reads } = serviceOver({ rows: [], limited: true });

    const failure = await service
      .findSelectedRows({
        trigger: tracesTrigger,
        tenantId: "project-1",
        traceId: "trace-1",
        occurredAtMs: 100_000_000,
      })
      .catch((error: unknown) => error);

    expect(isDispatchError(failure)).toBe(true);
    expect(failure).toMatchObject({ retryable: true });
    expect(reads).toHaveLength(0);
  });

  /** @scenario "A read cut short by its byte ceiling appends nothing" */
  it("fails as a terminal dispatch when the read drops rows past its byte ceiling", async () => {
    const { service } = serviceOver({ rows: [{ TraceId: "trace-1" }], truncated: true });

    const failure = await service
      .findSelectedRows({
        trigger: tracesTrigger,
        tenantId: "project-1",
        traceId: "trace-1",
        occurredAtMs: 100_000_000,
      })
      .catch((error: unknown) => error);

    expect(isDispatchError(failure)).toBe(true);
    expect(failure).toMatchObject({ retryable: false });
  });
});
