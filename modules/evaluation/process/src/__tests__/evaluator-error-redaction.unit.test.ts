/**
 * @vitest-environment node
 * Every place an online evaluation stores or shows an evaluator's error keeps no key text.
 */
import type {
  EvaluationAttemptFailedEvent,
  EvaluationReportedEvent,
  EvaluationRunData,
  ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import type { FoldProjectionStore } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { EvaluationRunFoldProjection } from "../eventing/evaluation-run.projection.ts";
import { draftTestTraceOf } from "../rules/evaluation-draft-test.rules.ts";
import { EvaluationErasedTraceService } from "../services/evaluation-erased-trace.service.ts";
import { EvaluationReportedEventService } from "../services/evaluation-reported-event.service.ts";
import { ErasedTraces } from "./support/erased-traces.fixture.ts";

const KEY_REJECTED =
  "Error code: 401 - Incorrect API key provided: sk-proj-abcd************wxyz. You can find your API key at https://platform.openai.com/account/api-keys.";
const KEY_FRAGMENT = /sk-proj|abcd\*|\*wxyz/;
const SETUP_HINT = /Settings > Model Providers/;

const command: ExecuteEvaluationCommandData = {
  tenantId: "tenant-1",
  traceId: "trace-1",
  evaluationId: "eval-1",
  evaluatorId: "monitor-1",
  evaluatorType: "langevals/llm_boolean",
  occurredAt: 1_700_000_000_000,
};

describe("given an online evaluation whose judge provider rejects its key", () => {
  describe("when the run's result is reported", () => {
    /** @scenario "An online evaluation error is stored with its hint and no key text" */
    it("stores the error with the setup hint and no key text in any field", async () => {
      const service = EvaluationReportedEventService.create({
        inputsOffload: { offload: async ({ inputs }) => inputs },
        erasedTraces: EvaluationErasedTraceService.create({ traces: new ErasedTraces().api }),
      });

      const [event] = await service.emit(command, {
        status: "error",
        error: KEY_REJECTED,
        errorDetails: `Traceback: openai.AuthenticationError: ${KEY_REJECTED}`,
      });

      const data = (event as EvaluationReportedEvent).data;
      expect(data.error).toMatch(SETUP_HINT);
      expect(JSON.stringify(data)).not.toMatch(KEY_FRAGMENT);
    });

    /** @scenario "An online evaluation error is stored with its hint and no key text" */
    it("reports a processed verdict's explanation unchanged", async () => {
      const service = EvaluationReportedEventService.create({
        inputsOffload: { offload: async ({ inputs }) => inputs },
        erasedTraces: EvaluationErasedTraceService.create({ traces: new ErasedTraces().api }),
      });
      const explanation = "token count: 1234, max_token: 1024. Secret sauce: tomato.";

      const [event] = await service.emit(command, {
        status: "processed",
        passed: true,
        details: explanation,
      });

      expect((event as EvaluationReportedEvent).data.details).toBe(explanation);
    });
  });

  describe("when a stored run is folded from an event that still holds the key", () => {
    const projection = EvaluationRunFoldProjection.create({
      store: {} as FoldProjectionStore<EvaluationRunData>,
    });
    const state = {} as EvaluationRunData;

    /** @scenario "An online evaluation error is stored with its hint and no key text" */
    it("keeps no key text in the stored run", () => {
      const folded = projection.handleEvaluationReported(
        {
          occurredAt: 1,
          data: {
            evaluationId: "eval-1",
            evaluatorId: "monitor-1",
            evaluatorType: "langevals/llm_boolean",
            status: "error",
            error: KEY_REJECTED,
            errorDetails: KEY_REJECTED,
            details: KEY_REJECTED,
          },
        } as EvaluationReportedEvent,
        state,
      );

      expect(JSON.stringify(folded)).not.toMatch(KEY_FRAGMENT);
      expect(folded.error).not.toMatch(SETUP_HINT);
    });

    /** @scenario "An online evaluation error is stored with its hint and no key text" */
    it("keeps a processed verdict's explanation as the judge wrote it", () => {
      const explanation = "token count: 1234, max_token: 1024. Secret sauce: tomato.";
      const folded = projection.handleEvaluationReported(
        {
          occurredAt: 1,
          data: {
            evaluationId: "eval-1",
            evaluatorId: "monitor-1",
            evaluatorType: "langevals/llm_boolean",
            status: "processed",
            passed: true,
            details: explanation,
          },
        } as EvaluationReportedEvent,
        state,
      );

      expect(folded.details).toBe(explanation);
    });

    /** @scenario "An online evaluation error is stored with its hint and no key text" */
    it("keeps no key text in a failed attempt", () => {
      const folded = projection.handleEvaluationAttemptFailed(
        {
          occurredAt: 1,
          data: {
            evaluationId: "eval-1",
            evaluatorId: "monitor-1",
            evaluatorType: "langevals/llm_boolean",
            attempt: 1,
            error: KEY_REJECTED,
            nextAttemptAt: 2,
          },
        } as EvaluationAttemptFailedEvent,
        { completedAt: null } as EvaluationRunData,
      );

      expect(folded.lastAttemptError).not.toMatch(KEY_FRAGMENT);
      expect(folded.lastAttemptError).not.toMatch(SETUP_HINT);
    });
  });

  describe("when the Test button judges a trace", () => {
    /** @scenario "The Test button shows an evaluator error with its hint and no key text" */
    it("shows the hint and no key text in the trace's row", () => {
      const row = draftTestTraceOf({
        traceId: "trace-1",
        variables: {},
        result: {
          status: "error",
          error_type: "AuthenticationError",
          details: KEY_REJECTED,
          traceback: [],
        },
      });

      expect(row.details).toMatch(SETUP_HINT);
      expect(row.details).not.toMatch(KEY_FRAGMENT);
    });

    /** @scenario "An error of the member's own code never reads as a used-up limit" */
    it.each([
      ["CodeRaised", "evaluator_error"],
      ["APIStatusError", "evaluator_out_of_credit"],
    ])("names the cause of a %s as %s", (errorType, failureCause) => {
      const details = "Payment required for order 402";
      const row = draftTestTraceOf({
        traceId: "trace-1",
        variables: {},
        result: { status: "error", error_type: errorType, details, traceback: [] },
      });

      expect(row.failureCause).toBe(failureCause);
      expect(row.details === details).toBe(failureCause === "evaluator_error");
    });
  });
});
