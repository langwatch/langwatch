/**
 * @vitest-environment node
 * A chunk of a streamed reply, checked by a fail-closed guardrail whose judge is on Instant
 * Evals, runs through the evaluation's own guardrail check and execution, is skipped and
 * allowed, and never reaches the classifier (ADR-174 decision 16).
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import type { EvaluationApi, GuardrailCheckOutcome } from "@langwatch/evaluation-contract";
import { instantEvalGuardrailCheckOver } from "@langwatch/evaluation-process/testing";
import {
  INSTANT_EVAL_JUDGE_MODEL_ID,
  type InstantEvalJudgeApi,
} from "@langwatch/instant-eval-judge-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { guardrailEvaluatorsWith } from "../../__tests__/support/guardrail-evaluators.fixture.ts";
import type { GatewayGuardrailRepository } from "../../repositories/gateway-guardrail.repository.ts";
import { GatewayGuardrailEvaluationService } from "../gateway-guardrail-evaluation.service.ts";

const PROJECT_ID = "proj-stream";

function gatewayOverEvaluation({
  direction = "STREAM_CHUNK",
  failureMode = "FAIL_CLOSED",
  isHostedOff = false,
}: {
  direction?: "PRE" | "STREAM_CHUNK";
  failureMode?: "FAIL_CLOSED" | "FAIL_OPEN";
  isHostedOff?: boolean;
} = {}) {
  const judge = vi.fn<InstantEvalJudgeApi["judge"]>(() => {
    throw new Error("these checks never reach the classifier");
  });
  const evaluation = instantEvalGuardrailCheckOver({ judges: { judge }, isHostedOff });
  const outcomes: GuardrailCheckOutcome[] = [];
  const gateway = GatewayGuardrailEvaluationService.create({
    repository: createApiFixture<GatewayGuardrailRepository>({
      findRunnableForCheck: async () => [
        {
          id: "gr-polite",
          name: "Polite",
          evaluatorId: "ev-polite",
          evaluatorLabel: null,
          variables: null,
          usesMonitor: true,
          direction,
          failureMode,
        },
      ],
    }),
    monitors: createApiFixture<MonitorApi>({
      listEnabledGuardrailMonitors: async () => [
        {
          id: "mon-polite",
          evaluatorId: "ev-polite",
          checkType: "langevals/llm_boolean",
          parameters: { model: INSTANT_EVAL_JUDGE_MODEL_ID, prompt: "is the reply polite?" },
        },
      ],
    }),
    guardrailEvaluators: guardrailEvaluatorsWith(),
    evaluations: createApiFixture<EvaluationApi>({
      checkGuardrail: async (input) => {
        const outcome = await evaluation.checkGuardrail(input);
        outcomes.push(outcome);
        return outcome;
      },
    }),
  });

  return { gateway, judge, outcomes };
}

describe("Gateway guardrail over a judge on Instant Evals", () => {
  describe("given a fail-closed guardrail whose judge is on Instant Evals", () => {
    describe("when the gateway checks a chunk of a streamed reply", () => {
      /** @scenario "A stream chunk sent through the gateway's guardrail check never reaches the classifier" */
      it("skips the evaluation, allows the chunk and never calls the classifier", async () => {
        const { gateway, judge, outcomes } = gatewayOverEvaluation();

        const verdict = await gateway.check({
          projectId: PROJECT_ID,
          guardrailIds: ["gr-polite"],
          direction: "stream_chunk",
          content: { chunk: "you are" },
        });

        expect(outcomes).toEqual([
          {
            status: "evaluated",
            result: {
              status: "skipped",
              details: expect.stringContaining("guardrail_stream_chunk"),
              reason: "guardrail_stream_chunk",
            },
          },
        ]);
        expect(verdict).toMatchObject({ status: "evaluated", verdict: { decision: "allow" } });
        expect(judge).not.toHaveBeenCalled();
      });
    });
  });

  describe("given an organization with LangWatch's hosted models switched off", () => {
    describe("when the gateway checks a request with a guardrail on a hosted model", () => {
      /** @scenario "A guardrail that judged nothing answers an error, never a verdict" */
      it.each([
        { failureMode: "FAIL_CLOSED", decision: "block", failedOpen: 0 },
        { failureMode: "FAIL_OPEN", decision: "allow", failedOpen: 1 },
      ] as const)(
        "answers an error with no verdict, and a $failureMode guardrail gives $decision",
        async ({ failureMode, decision, failedOpen }) => {
          const { gateway, judge, outcomes } = gatewayOverEvaluation({
            direction: "PRE",
            failureMode,
            isHostedOff: true,
          });

          const verdict = await gateway.check({
            projectId: PROJECT_ID,
            guardrailIds: ["gr-polite"],
            direction: "request",
            content: { messages: [{ role: "user", content: "hello" }] },
          });

          expect(outcomes).toMatchObject([
            {
              status: "evaluated",
              result: { status: "error", error_type: "instant_eval_hosted_disabled" },
            },
          ]);
          expect(outcomes[0]).not.toHaveProperty("result.passed");
          expect(verdict).toMatchObject({ status: "evaluated", verdict: { decision } });
          expect(verdict).toHaveProperty("verdict.failed_open.length", failedOpen);
          expect(judge).not.toHaveBeenCalled();
        },
      );
    });
  });
});
