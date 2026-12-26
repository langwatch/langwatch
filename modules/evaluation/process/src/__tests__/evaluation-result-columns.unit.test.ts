/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluation-result-columns.feature
 */
import {
  EVALUATION_COMMAND_TYPES,
  evaluationCompletedEventSchema,
  evaluationReportedEventSchema,
  type EvaluationExecutionResult,
  type EvaluationProcessingEvent,
  type EvaluationRunData,
} from "@langwatch/evaluation-contract";
import { EvaluatorVersionNotFoundError } from "@langwatch/evaluator-contract";
import { createTenantId, type FoldProjectionStore } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { EvaluationRunFoldProjection } from "../eventing/evaluation-run.projection.ts";
import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationResultColumnsService } from "../features/execution/services/evaluation-result-columns.service.ts";
import { executionResultOf } from "../rules/evaluation-execution-result.rules.ts";
import { withJudgeTokens } from "../rules/evaluation-judge-tokens.rules.ts";
import { onlineEvaluationResultColumns } from "../rules/evaluation-result-columns.rules.ts";
import { EvaluationCommandService } from "../services/evaluation-command.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const RESULT_COLUMN_KEYS = [
  "origin",
  "engine",
  "judgedOn",
  "reason",
  "conversationId",
  "costUsd",
  "judgeInputTokens",
  "judgeCacheReadTokens",
] as const;

function resultColumnsService(flag: "on" | "off" | "unreadable") {
  return EvaluationResultColumnsService.create({
    flags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (key) => {
        if (flag === "unreadable") throw new Error("flag store unreachable");
        return key === "release_online_evaluations_editor" && flag === "on";
      },
    }),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
  });
}

function reportedOf(events: EvaluationProcessingEvent[]) {
  const event = events.find((candidate) => candidate.type === "lw.evaluation.reported");
  if (!event || event.type !== "lw.evaluation.reported") throw new Error("no reported event");
  return event.data;
}

async function run({
  flag = "on",
  checkType = "langevals/llm_boolean",
  executionResult,
  executionError,
  azureCheck = false,
}: {
  flag?: "on" | "off" | "unreadable";
  checkType?: string;
  executionResult?: EvaluationExecutionResult;
  executionError?: Error;
  azureCheck?: boolean;
}) {
  const deps = buildExecutionDeps({
    monitor: buildMonitor({ id: "monitor_c", projectId: "project_c", checkType }),
    ...(executionResult ? { executionResult } : {}),
    ...(executionError ? { executionError } : {}),
    ...(azureCheck ? { azureCredentials: null } : {}),
  });
  const events = await EvaluationExecutionIntentService.create({
    ...deps,
    resultColumns: resultColumnsService(flag),
  }).handle(
    buildExecuteCommand({
      tenantId: "project_c",
      evaluatorId: "monitor_c",
      evaluatorType: checkType,
      evaluationId: "eval_c",
      traceId: "trace_c",
      threadId: "thread-1",
    }),
  );
  return reportedOf(events);
}

describe("Feature: An online evaluation run records its result columns", () => {
  describe("given a project with the flag on and a monitor on an LLM judge", () => {
    describe("when an evaluation runs and the judge charges 0.002 USD", () => {
      /** @scenario A judged online run records its origin, engine, what it read, conversation and cost */
      it("records origin, engine, judged on, conversation and cost", async () => {
        const reported = await run({
          executionResult: {
            status: "processed",
            passed: true,
            cost: { amount: 0.002, currency: "USD" },
          },
        });

        expect(reported).toMatchObject({
          origin: "online",
          engine: "llm_judge",
          judgedOn: "text",
          reason: null,
          conversationId: "thread-1",
          costUsd: 0.002,
        });
      });
    });

    describe("when the judge sends 300 uncached input tokens, reads 1700 from the cache and writes 100", () => {
      /** @scenario An LLM judge run records its input tokens and the ones the prompt cache served */
      it("records 2100 judge input tokens and 1700 judge cache read tokens", async () => {
        const judged = withJudgeTokens({
          result: { status: "processed", passed: true },
          usage: { inputTokens: 300, cacheReadInputTokens: 1700, cacheWriteInputTokens: 100 },
        });

        const reported = await run({
          executionResult: executionResultOf({
            result: judged,
            evaluationThreadId: undefined,
            inputs: {},
          }),
        });

        expect(reported).toMatchObject({ judgeInputTokens: 2100, judgeCacheReadTokens: 1700 });
      });
    });
  });

  describe("given a run whose judge reported no token usage", () => {
    /** @scenario A run whose judge reported no token usage records no judge token columns */
    it("records no judge tokens without usage, with an empty usage, or before the judge", async () => {
      const empty = withJudgeTokens({
        result: { status: "processed", passed: true },
        usage: { inputTokens: 0, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 },
      });
      const runs = [
        await run({ executionResult: { status: "processed", passed: true } }),
        await run({
          executionResult: executionResultOf({
            result: empty,
            evaluationThreadId: undefined,
            inputs: {},
          }),
        }),
        await run({ executionError: new Error("evaluator crashed") }),
      ];

      for (const reported of runs) {
        expect(reported).toMatchObject({ judgeInputTokens: null, judgeCacheReadTokens: null });
      }
    });
  });

  describe("given an evaluator type", () => {
    /** @scenario Each evaluator type records its engine */
    it("maps each type to its engine", () => {
      expect(
        [
          "langevals/llm_score",
          "code/evaluator_1",
          "presidio/pii_detection",
          "ragas/faithfulness",
          "workflow",
          "custom/my-sdk-check",
        ].map(
          (evaluatorType) =>
            onlineEvaluationResultColumns({ evaluatorType, threadId: undefined, judged: true })
              .engine,
        ),
      ).toEqual(["llm_judge", "code", "specialised", "specialised", null, null]);
    });

    /** @scenario Each evaluator type records its engine */
    it("records the resolved version's engine when there is one", () => {
      const engineOf = (engine: Parameters<typeof onlineEvaluationResultColumns>[0]["engine"]) =>
        onlineEvaluationResultColumns({
          evaluatorType: "langevals/llm_boolean",
          engine,
          threadId: undefined,
          judged: true,
        }).engine;

      expect(engineOf({ kind: "decision", resultType: "pass_fail" })).toBe("decision");
      expect(engineOf({ kind: "code", source: "workflow" })).toBeNull();
      expect(engineOf(null)).toBe("llm_judge");
    });
  });

  describe("given a judge that charges in another currency", () => {
    /** @scenario A cost in another currency records no US dollar cost */
    it("records no US dollar cost", () => {
      const costUsdOf = (cost?: { amount: number; currency: string }) =>
        onlineEvaluationResultColumns({
          evaluatorType: "langevals/llm_boolean",
          threadId: undefined,
          judged: true,
          cost,
        }).costUsd;

      expect(costUsdOf({ amount: 0.002, currency: "EUR" })).toBeNull();
      expect(costUsdOf({ amount: 0.002, currency: "usd" })).toBe(0.002);
      expect(costUsdOf(undefined)).toBeNull();
    });
  });

  describe("given a project with the flag on", () => {
    describe("when a run never reaches its evaluator", () => {
      /** @scenario A run that never reached its evaluator records no judged on */
      it("records origin and engine but no judged on or cost, skipped or failed", async () => {
        const skipped = await run({ checkType: "azure/jailbreak", azureCheck: true });
        const failed = await run({ executionError: new Error("evaluator crashed") });
        const customerFixable = await run({
          executionError: new EvaluatorVersionNotFoundError({ evaluatorId: "evaluator_c" }),
        });

        for (const reported of [skipped, failed, customerFixable]) {
          expect(reported).toMatchObject({ origin: "online", judgedOn: null, costUsd: null });
        }
        expect(skipped.engine).toBe("specialised");
        expect(failed.engine).toBe("llm_judge");
      });
    });
  });

  describe("given a monitor on a built-in check that answers skipped", () => {
    describe("when the text is too short for the evaluator", () => {
      /** @scenario An evaluator that answers skipped records a skipped run with its result columns */
      it("reports a skipped run with the evaluator's details and the result columns", async () => {
        const reported = await run({
          checkType: "lingua/language_detection",
          executionResult: { status: "skipped", details: "Input has less than 7 words" },
        });

        expect(reported).toMatchObject({
          status: "skipped",
          details: "Input has less than 7 words",
          origin: "online",
          engine: "specialised",
          judgedOn: null,
          costUsd: null,
          conversationId: "thread-1",
        });
      });
    });
  });

  describe("given a trace the pipeline cannot evaluate", () => {
    describe("when the skip is marked as not evaluatable", () => {
      /** @scenario A trace the pipeline cannot evaluate records no run */
      it("emits no result event", async () => {
        const deps = buildExecutionDeps({
          monitor: buildMonitor({ id: "monitor_c", projectId: "project_c" }),
          executionResult: { status: "skipped", details: "no thread", notEvaluatable: true },
        });
        const events = await EvaluationExecutionIntentService.create({
          ...deps,
          resultColumns: resultColumnsService("on"),
        }).handle(
          buildExecuteCommand({
            tenantId: "project_c",
            evaluatorId: "monitor_c",
            evaluatorType: "langevals/llm_boolean",
            evaluationId: "eval_c",
            traceId: "trace_c",
          }),
        );

        expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
        expect(events).toEqual([]);
      });
    });
  });

  describe("given a project with the flag off", () => {
    describe("when an evaluation runs", () => {
      /** @scenario A project with the flag off records no result columns */
      it("carries none of the result columns", async () => {
        const reported = await run({
          flag: "off",
          executionResult: {
            status: "processed",
            passed: true,
            cost: { amount: 0.002, currency: "USD" },
          },
        });

        for (const key of RESULT_COLUMN_KEYS) expect(reported).not.toHaveProperty(key);
      });
    });
  });

  describe("given the flag read fails for the project", () => {
    describe("when an evaluation runs", () => {
      /** @scenario A flag that cannot be read records no result columns and the run still reports */
      it("reports the verdict with none of the result columns", async () => {
        const reported = await run({ flag: "unreadable" });

        expect([reported.status, reported.passed]).toEqual(["processed", true]);
        for (const key of RESULT_COLUMN_KEYS) expect(reported).not.toHaveProperty(key);
      });
    });
  });

  describe("given terminal evaluation events", () => {
    const store: FoldProjectionStore<EvaluationRunData> = {
      get: async () => ({ kind: "empty" as const }),
      store: async () => {},
    };
    const projection = EvaluationRunFoldProjection.create({ store });
    const columns = {
      origin: "backfill",
      engine: "decision",
      judgedOn: "audio",
      reason: "refund_promised",
      conversationId: "thread-9",
      costUsd: 0.01,
      judgeInputTokens: 2100,
      judgeCacheReadTokens: 1700,
    } as const;
    const base = {
      id: "event-1",
      aggregateId: "eval-1",
      aggregateType: "evaluation",
      tenantId: "project-1",
      createdAt: 1,
      occurredAt: 1,
      version: "2025-01-14",
    };

    /** @scenario The run fold keeps the result columns of the terminal event */
    it("folds the columns of a reported or completed event, and none from an older event", () => {
      const reported = evaluationReportedEventSchema.parse({
        ...base,
        type: "lw.evaluation.reported",
        data: {
          evaluationId: "eval-1",
          evaluatorId: "monitor-1",
          evaluatorType: "langevals/llm_boolean",
          status: "processed",
          ...columns,
        },
      });
      const completed = evaluationCompletedEventSchema.parse({
        ...base,
        type: "lw.evaluation.completed",
        data: { evaluationId: "eval-1", status: "processed", ...columns },
      });
      const older = evaluationCompletedEventSchema.parse({
        ...base,
        type: "lw.evaluation.completed",
        data: { evaluationId: "eval-1", status: "processed" },
      });

      expect(projection.handleEvaluationReported(reported, projection.init())).toMatchObject(
        columns,
      );
      expect(projection.handleEvaluationCompleted(completed, projection.init())).toMatchObject(
        columns,
      );
      const fromOlder = projection.handleEvaluationCompleted(older, projection.init());
      for (const key of RESULT_COLUMN_KEYS) expect(fromOlder[key]).toBeNull();
    });
  });

  describe("given a report command for a plain evaluate call", () => {
    const Report = EvaluationCommandService.create().report;
    const payload = {
      tenantId: "project-1",
      evaluationId: "eval-evaluate",
      evaluatorId: "monitor-2",
      evaluatorType: "langevals/llm_boolean",
      isGuardrail: false,
      status: "processed",
      passed: true,
      occurredAt: 1,
    } as const;

    /** @scenario A report that names the evaluate origin carries it to its run */
    it("records origin evaluate on the reported event and on the folded run", async () => {
      const validated = Report.schema.validate({ ...payload, origin: "evaluate" });
      if (!validated.success) throw new Error("the report command was refused");

      const [event] = await new Report().handle({
        tenantId: createTenantId("project-1"),
        aggregateId: "eval-evaluate",
        type: EVALUATION_COMMAND_TYPES.REPORT,
        data: validated.data,
      });
      const reported = evaluationReportedEventSchema.parse(event);
      const store: FoldProjectionStore<EvaluationRunData> = {
        get: async () => ({ kind: "empty" as const }),
        store: async () => {},
      };
      const projection = EvaluationRunFoldProjection.create({ store });

      expect(reported.data.origin).toBe("evaluate");
      expect(projection.handleEvaluationReported(reported, projection.init()).origin).toBe(
        "evaluate",
      );
    });

    /** @scenario An audit sent under a stored result's id replaces nothing in the event log */
    it("gives an audit's report a key and a job of its own", async () => {
      const reportOf = async (origin: "online" | "audit") => {
        const validated = Report.schema.validate({ ...payload, origin });
        if (!validated.success) throw new Error("the report command was refused");
        const [event] = await new Report().handle({
          tenantId: createTenantId("project-1"),
          aggregateId: "eval-evaluate",
          type: EVALUATION_COMMAND_TYPES.REPORT,
          data: validated.data,
        });
        return {
          key: evaluationReportedEventSchema.parse(event).idempotencyKey,
          job: Report.makeJobId?.(validated.data),
        };
      };
      const [online, audit] = [await reportOf("online"), await reportOf("audit")];

      expect(online.key).toBe("project-1:eval-evaluate:reported");
      expect(audit.key).toBe("project-1:eval-evaluate:audit:reported");
      expect(audit.job).not.toBe(online.job);
    });

    /** @scenario A report with an origin this release does not know is refused */
    it("refuses an origin it does not know instead of dropping it", () => {
      expect(Report.schema.validate({ ...payload, origin: "replay" }).success).toBe(false);
      expect(Report.schema.validate(payload).success).toBe(true);
    });
  });
});
