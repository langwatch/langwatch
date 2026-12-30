/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-version-on-run.feature
 */

import {
  EVALUATION_ATTEMPT_FAILED_EVENT_TYPE,
  EvaluatorExecutionError,
  type EvaluationProcessingEvent,
} from "@langwatch/evaluation-contract";
import { EvaluatorVersionNotFoundError, readRetiredEvaluator } from "@langwatch/evaluator-contract";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

function reportedOf(events: EvaluationProcessingEvent[]) {
  const event = events.find((candidate) => candidate.type === "lw.evaluation.reported");
  if (!event || event.type !== "lw.evaluation.reported") throw new Error("no reported event");
  return event.data;
}

async function settle({
  checkType,
  config,
  evaluatorLabel = "production",
  version = 3,
  evaluatorRecordType = "evaluator",
  executionError,
  attempt,
  preconditions,
  occurredAt,
}: {
  checkType: string;
  config: unknown;
  evaluatorLabel?: string | null;
  version?: number | null;
  evaluatorRecordType?: string;
  executionError?: Error;
  attempt?: number;
  preconditions?: unknown[];
  occurredAt?: number;
}) {
  const deps = buildExecutionDeps({
    monitor: buildMonitor({
      id: "monitor_v",
      projectId: "project_v",
      checkType,
      evaluatorLabel,
      ...(preconditions === undefined ? {} : { preconditions }),
      evaluator: {
        id: "evaluator_v",
        projectId: "project_v",
        type: evaluatorRecordType,
        config,
        version,
      },
    }),
    ...(executionError ? { executionError } : {}),
  });
  const events = await EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({
      tenantId: "project_v",
      evaluatorId: "monitor_v",
      evaluatorType: checkType,
      evaluationId: "eval_v",
      traceId: "trace_v",
      ...(attempt === undefined ? {} : { attempt }),
      ...(occurredAt === undefined ? {} : { occurredAt }),
    }),
  );
  return { deps, events };
}

async function runWith(input: Parameters<typeof settle>[0]) {
  const { deps, events } = await settle(input);
  const call = deps.evaluations.executeForTrace.mock.calls[0]?.[0];
  if (!call) throw new Error("executeForTrace was not called");
  return { call, events, deps };
}

const LABELLED_EXACT_MATCH = {
  checkType: "presidio/pii_detection",
  config: { evaluatorType: "langevals/exact_match", settings: {} },
} as const;

describe("Feature: An online evaluation runs the evaluator version its monitor resolves", () => {
  describe("given the label points at a version with another engine than the monitor row", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario The engine comes from the resolved version, not from the monitor row */
      it("calls the engine the version names and reports it", async () => {
        const { call, events } = await runWith({
          checkType: "presidio/pii_detection",
          config: { evaluatorType: "langevals/exact_match", settings: {} },
        });

        expect(call.evaluatorType).toBe("langevals/exact_match");
        expect(reportedOf(events).evaluatorType).toBe("langevals/exact_match");
      });
    });
  });

  describe("given the version config names no engine", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario A version without an engine in its config keeps the monitor's engine */
      it("calls the monitor's engine", async () => {
        const { call } = await runWith({ checkType: "custom/workflow-eval", config: {} });

        expect(call.evaluatorType).toBe("custom/workflow-eval");
      });
    });
  });

  describe("given the monitor's label points at version 3", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario A run at a deploy label records the version the label points at */
      it("reports evaluator version 3", async () => {
        const { events } = await runWith({
          checkType: "langevals/exact_match",
          config: { evaluatorType: "langevals/exact_match", settings: {} },
        });

        expect(reportedOf(events).evaluatorVersion).toBe(3);
      });
    });
  });

  describe("given an unlabelled monitor whose evaluator reads at its latest version 2", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario A run with no label records the latest evaluator version */
      it("reports evaluator version 2", async () => {
        const { events } = await runWith({
          checkType: "langevals/exact_match",
          config: { evaluatorType: "langevals/exact_match", settings: {} },
          evaluatorLabel: null,
          version: 2,
        });

        expect(reportedOf(events).evaluatorVersion).toBe(2);
      });
    });
  });

  describe("given an evaluator with no versions", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario An evaluator with no versions records no version */
      it("reports no evaluator version", async () => {
        const { events } = await runWith({
          checkType: "langevals/exact_match",
          config: { evaluatorType: "langevals/exact_match", settings: {} },
          evaluatorLabel: null,
          version: null,
        });

        expect(reportedOf(events).evaluatorVersion).toBeNull();
      });
    });
  });

  describe("given a run whose evaluator call fails", () => {
    describe("when the failure is one the customer can fix", () => {
      /** @scenario A run that fails records the engine and version it resolved */
      it("reports a skip naming the resolved engine and version", async () => {
        const { events } = await runWith({
          ...LABELLED_EXACT_MATCH,
          executionError: new EvaluatorVersionNotFoundError({ evaluatorId: "evaluator_v" }),
        });

        expect(reportedOf(events)).toMatchObject({
          status: "skipped",
          evaluatorType: "langevals/exact_match",
          evaluatorVersion: 3,
        });
      });
    });

    describe("when the failure is any other error", () => {
      /** @scenario A run that fails records the engine and version it resolved */
      it("reports an error naming the resolved engine and version", async () => {
        const { events } = await runWith({
          ...LABELLED_EXACT_MATCH,
          executionError: new Error("judge exploded"),
        });

        expect(reportedOf(events)).toMatchObject({
          status: "error",
          error: "judge exploded",
          evaluatorType: "langevals/exact_match",
          evaluatorVersion: 3,
        });
      });
    });

    describe("when the evaluator service is not up yet", () => {
      /** @scenario A run that fails records the engine and version it resolved */
      it("sends the retry with the resolved engine and records the failed attempt with it", async () => {
        const { deps, events } = await runWith({
          ...LABELLED_EXACT_MATCH,
          executionError: new EvaluatorExecutionError("Evaluator cannot be reached", {
            httpStatus: 503,
            retryable: true,
          }),
          occurredAt: nowInstant().epochMilliseconds,
        });

        const failed = events.find((event) => event.type === EVALUATION_ATTEMPT_FAILED_EVENT_TYPE);
        expect(failed?.data).toMatchObject({
          evaluatorType: "langevals/exact_match",
          attempt: 1,
        });
        expect(deps.retries.retryEvaluation.mock.calls[0]?.[0].data).toMatchObject({
          evaluatorType: "langevals/exact_match",
          attempt: 2,
        });
      });
    });
  });

  describe("given a run skipped after its monitor was read", () => {
    describe("when the resolved engine is Azure and the project has no Azure credentials", () => {
      /** @scenario A skipped run records the engine and version it resolved */
      it("reports the skip with the resolved engine and version", async () => {
        const { deps, events } = await settle({
          checkType: "langevals/exact_match",
          config: { evaluatorType: "azure/content_safety", settings: {} },
        });

        expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
        expect(reportedOf(events)).toMatchObject({
          status: "skipped",
          evaluatorType: "azure/content_safety",
          evaluatorVersion: 3,
        });
      });
    });

    describe("when a retried attempt is dropped by its preconditions", () => {
      /** @scenario A skipped run records the engine and version it resolved */
      it("reports the skip with the resolved engine and version", async () => {
        const { events } = await settle({
          ...LABELLED_EXACT_MATCH,
          attempt: 2,
          preconditions: [{ field: "input", rule: "contains", value: "hello" }],
        });

        expect(reportedOf(events)).toMatchObject({
          status: "skipped",
          evaluatorType: "langevals/exact_match",
          evaluatorVersion: 3,
        });
      });
    });
  });

  describe("given a monitor on a code evaluator pinned to version 3", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario A labelled code evaluator runs the code of the version it records */
      it("asks the evaluator to run version 3 and records version 3", async () => {
        const { call, events } = await runWith({
          checkType: "code/evaluator_v",
          config: { code: "def run(): ...", inputs: [], outputs: [] },
          evaluatorRecordType: "code",
        });

        expect(call).toMatchObject({ evaluatorType: "code/evaluator_v", evaluatorVersion: 3 });
        expect(reportedOf(events).evaluatorVersion).toBe(3);
      });
    });
  });

  describe("given a monitor on an answer match the upgrade has not moved", () => {
    const evaluatorType = "langevals/llm_answer_match";
    const settings = { prompt: "Is it the same city?" };

    describe("when an evaluation runs for a trace", () => {
      /** @scenario "An answer match the upgrade has not moved asks its question once" */
      it("hands the run the prompt as it was saved", async () => {
        const { call } = await runWith({
          checkType: evaluatorType,
          config: { evaluatorType, settings },
        });

        expect(call).toMatchObject({ evaluatorType, settings });
        const read = readRetiredEvaluator({ evaluatorType, settings: call.settings });
        if (read.kind !== "retired") throw new Error("answer match is not in the table");
        const { prompt } = read.judgeOn({ model: "acme/decisions", kind: "decision" }).settings;
        expect(prompt.match(/Is it the same city\?/g)).toHaveLength(1);
        expect(prompt.match(/Gold answer: /g)).toHaveLength(1);
      });
    });
  });

  describe("given a monitor on a built-in evaluator", () => {
    describe("when an evaluation runs for a trace", () => {
      it("names no version for the engine to read", async () => {
        const { call } = await runWith(LABELLED_EXACT_MATCH);

        expect(call.evaluatorVersion).toBeUndefined();
      });
    });
  });
});
