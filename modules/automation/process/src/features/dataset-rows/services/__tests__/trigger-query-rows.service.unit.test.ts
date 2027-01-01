/** Spec: modules/automation/specs/trigger-dataset-rows.feature */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { TRIGGER_EVALUATION_ORIGIN_GUARD } from "@langwatch/automation-contract";
import type { EvaluationApi, EvaluationRunData } from "@langwatch/evaluation-contract";
import { isCapacityRefusal, isDispatchError } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { contentRestriction } from "../../../../__tests__/fixtures/content-restriction.fixture.ts";
import {
  refuseHiddenTools,
  TOOLS_RESTRICTED_PROJECT,
} from "../../../../__tests__/fixtures/tools-restricted-project.fixture.ts";
import {
  failingResultsPlan,
  NO_QUERY_REFUSALS,
  tracesRowsPlan,
} from "../../../../__tests__/testing.ts";
import {
  outputHidden,
  OUTPUT_QUERY,
  refusalRig,
} from "../../../query-refusal/services/__tests__/automation-query-refusal.fixture.ts";
import type { AutomationQueryRefusals } from "../../../query-refusal/services/automation-query-refusal-late.service.ts";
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
  /** What the privacy settings do with trace output; shown when unsaid. */
  output?: "hidden" | "unreadable";
  refusals?: AutomationQueryRefusals;
  /** What the privacy settings hide of a text whose place in the trace is unknown. */
  restriction?: Parameters<typeof contentRestriction>[0];
}) {
  const reads: Hydration[] = [];
  const inputReads: { evaluationId: string }[] = [];
  const service = TriggerQueryRowsService.create({
    analytics: createApiFixture<AnalyticsApi>({
      resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
      ...TOOLS_RESTRICTED_PROJECT,
      resolveSavedBackgroundQueryProtections: async (project) => ({
        ...(await TOOLS_RESTRICTED_PROJECT.resolveSavedBackgroundQueryProtections(project)),
        canSeeCapturedOutput: input.output === undefined,
        ...(input.output === "unreadable" ? { isContentPolicyUnreadable: true } : {}),
      }),
      assertLangWatchQLWithinBounds: async () => {
        if (input.limited) throw new Error("past the per-minute limit");
      },
      validateLangWatchQL: ({ protections, sql }) => {
        refuseHiddenTools(protections);
        const readsOutput = /CapturedOutput|Reason/.test(sql);
        if (readsOutput && !protections.canSeeCapturedOutput) throw outputHidden();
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
    traces: createApiFixture<TraceApi>({
      hideRestrictedContent: contentRestriction(input.restriction ?? { restricted: false }),
    }),
    refusals: input.refusals ?? NO_QUERY_REFUSALS,
  });

  return { service, reads, inputReads };
}

const tracesTrigger = {
  id: "trigger-1",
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
        id: "trigger-1",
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
        id: "trigger-1",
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
        id: "trigger-1",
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

  describe("given a column mapping reads the matched result", () => {
    const readMapped = (restriction: Parameters<typeof contentRestriction>[0]) =>
      serviceOver({
        rows: [{ TraceId: "trace-1", EvaluationId: "eval-1", Passed: false }],
        inputs: { input: "what is up", contact: "someone@example.com" },
        restriction,
      }).service.findSelectedRows({
        trigger: {
          id: "trigger-1",
          query:
            "SELECT TraceId, EvaluationId, Passed FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
          matchPlan: failingResultsPlan("monitor_1"),
        },
        tenantId: "project-1",
        traceId: "trace-1",
        occurredAtMs: 100_000_000,
        hidesRestrictedVariables: true,
      });
    const result = { TraceId: "trace-1", EvaluationId: "eval-1", Passed: 0 };

    /** @scenario "The evaluation's variables stay empty in a mapping when trace content is restricted" */
    it.each([
      ["the output is hidden", { restricted: true }],
      ["an attribute is restricted", { restricted: false, hiddenMetadata: ["contact"] }],
    ])("leaves the variables empty when %s", async (_case, restriction) => {
      expect(await readMapped(restriction)).toEqual([{ ...result, input: "", contact: "" }]);
    });

    it("keeps the variables when nothing is restricted", async () => {
      expect(await readMapped({ restricted: false })).toEqual([
        { ...result, input: "what is up", contact: "someone@example.com" },
      ]);
    });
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
        id: "trigger-1",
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
        id: "trigger-1",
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

  describe("given the statement an Add to dataset follow-up writes", () => {
    const WHERE = "EvaluatorId = 'monitor_1' AND Passed = 0";
    const readFollowUp = ({
      output,
      monitorId = "monitor_1",
    }: {
      output: "hidden" | "unreadable";
      monitorId?: string | null;
    }) => {
      const over = serviceOver({
        rows: [{ TraceId: "trace-1", EvaluationId: "eval-1", Passed: false }],
        output,
      });
      const rows = over.service.findSelectedRows({
        trigger: {
          id: "trigger-1",
          query: `SELECT TraceId, Passed, Score, Label, Reason FROM evaluations WHERE ${WHERE}`,
          matchPlan: failingResultsPlan("monitor_1"),
          monitorId,
        },
        tenantId: "project-1",
        traceId: "trace-1",
        occurredAtMs: 100_000_000,
      });
      return { rows, reads: over.reads };
    };

    /** @scenario "A follow-up's row is added without the reason while trace output is hidden" */
    it("reads the row without its reason where output is hidden", async () => {
      const { rows, reads } = readFollowUp({ output: "hidden" });

      expect(await rows).toEqual([{ TraceId: "trace-1", EvaluationId: "eval-1", Passed: 0 }]);
      expect(reads.map(({ sql }) => sql)).toEqual([
        expect.stringMatching(/^SELECT TraceId, Passed, Score, Label FROM evaluations WHERE /),
      ]);
    });

    it("waits while the privacy policy cannot be read, and holds an automation back", async () => {
      await expect(readFollowUp({ output: "unreadable" }).rows).rejects.toMatchObject({
        retryable: true,
      });
      await expect(readFollowUp({ output: "hidden", monitorId: null }).rows).rejects.toBeDefined();
    });
  });

  describe("given a rows query that selects trace output", () => {
    const outputTrigger = {
      id: "trigger-1",
      query: OUTPUT_QUERY,
      matchPlan: tracesRowsPlan("CapturedOutput != ''"),
    };

    function rigWith(output: "hidden" | "unreadable") {
      const time = { now: Date.UTC(2026, 11, 24, 9, 0, 0) };
      const rig = refusalRig({
        triggers: [{ id: "trigger-1", projectId: "project-1" }],
        now: () => time.now,
      });
      const { service } = serviceOver({ rows: [], output, refusals: rig.refusals });
      const read = () =>
        service
          .findSelectedRows({
            trigger: outputTrigger,
            tenantId: "project-1",
            traceId: "trace-1",
            occurredAtMs: 100_000_000,
          })
          .catch((error: unknown) => error);
      return { ...rig, time, read };
    }

    /** @scenario "A dataset row whose query reads hidden text pauses the automation" */
    it("tries the row again, then pauses the automation on a refusal half a minute later", async () => {
      const { rows, mails, time, read } = rigWith("hidden");

      const first = await read();
      expect(first).toMatchObject({ retryable: true });
      expect(isCapacityRefusal(first)).toBe(false);
      expect(rows.get("trigger-1")?.active).toBe(true);

      time.now += 30_000;
      const refused = await read();

      expect(isDispatchError(refused)).toBe(false);
      expect(refused).toMatchObject({ code: "lwql_not_permitted" });
      expect(rows.get("trigger-1")).toMatchObject({
        active: false,
        pausedReason: "query_refused:output",
      });
      expect(mails).toHaveLength(1);
    });

    /** @scenario "A dataset row that is read starts the count of refusals over" */
    it("counts from the first refusal again once a row was read in between", async () => {
      const { rows, mails, time, read, refusals } = rigWith("hidden");
      const shown = serviceOver({ rows: [{ TraceId: "trace-1" }], refusals }).service;

      expect(await read()).toMatchObject({ retryable: true });
      time.now += 30_000;
      await shown.findSelectedRows({
        trigger: outputTrigger,
        tenantId: "project-1",
        traceId: "trace-1",
        occurredAtMs: 100_000_000,
      });
      const refusedAgain = await read();

      expect(refusedAgain).toMatchObject({ retryable: true });
      expect(rows.get("trigger-1")?.active).toBe(true);
      expect(mails).toEqual([]);
    });

    /** @scenario "A dataset row waits while the privacy policy cannot be read" */
    it("keeps trying, and pauses nothing, while the privacy policy cannot be read", async () => {
      const { rows, mails, time, read } = rigWith("unreadable");
      for (let attempt = 0; attempt < 4; attempt++) {
        const failure = await read();
        expect(failure).toMatchObject({ retryable: true });
        expect(isCapacityRefusal(failure)).toBe(true);
        time.now += 60_000;
      }
      expect(rows.get("trigger-1")?.active).toBe(true);
      expect(mails).toEqual([]);
    });
  });
});
