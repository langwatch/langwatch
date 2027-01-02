/**
 * @vitest-environment node
 * A guardrail on a virtual key, checked through the evaluation's own guardrail check and
 * execution: the new editor does not change what it answers (ADR-282, ADR-292).
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import {
  azureGuardrailCheckOver,
  instantEvalGuardrailCheckOver,
} from "@langwatch/evaluation-process/testing";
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

type FailureMode = "FAIL_CLOSED" | "FAIL_OPEN";

/** The gateway's answer for one request checked by a guardrail on the judge. */
async function answerOf({
  failureMode,
  evaluations,
  model,
  content = "hello",
}: {
  failureMode: FailureMode;
  evaluations: Pick<EvaluationApi, "checkGuardrail">;
  model: string;
  content?: string;
}) {
  const guardrail = {
    id: "gr-polite",
    name: "Polite",
    evaluatorId: "ev-polite",
    evaluatorLabel: null,
    variables: null,
    usesMonitor: true,
    failureMode,
  };
  const monitor = {
    id: "mon-polite",
    evaluatorId: "ev-polite",
    checkType: "langevals/llm_boolean",
    parameters: { model, prompt: "Is the message polite?" },
  };
  const gateway = GatewayGuardrailEvaluationService.create({
    repository: createApiFixture<GatewayGuardrailRepository>({
      findRunnableForCheck: async () => [guardrail],
    }),
    monitors: createApiFixture<MonitorApi>({
      listEnabledGuardrailMonitors: async () => [monitor],
    }),
    guardrailEvaluators: guardrailEvaluatorsWith(),
    evaluations: createApiFixture<EvaluationApi>(evaluations),
  });
  return gateway.check({
    projectId: "project-1",
    guardrailIds: ["gr-polite"],
    direction: "request",
    content: { messages: [{ role: "user", content }] },
  });
}

describe("given a judge on an Azure model, on a server with langevals and no NLP service", () => {
  const cases = (["FAIL_CLOSED", "FAIL_OPEN"] as const).flatMap((failureMode) => [
    { failureMode, isPassed: true, decision: "allow" },
    { failureMode, isPassed: false, decision: "block" },
  ]);

  /** @scenario "The new editor does not move a guardrail's judge on an Azure model" */
  it.each(cases)(
    "gives $decision for a $failureMode guardrail langevals answers with $isPassed",
    async ({ decision, failureMode, isPassed }) => {
      const withEditor = (isEditorOn: boolean) =>
        answerOf({
          failureMode,
          model: "azure/gpt-5-mini",
          evaluations: azureGuardrailCheckOver({ isEditorOn, isPassed }),
        });
      const before = await withEditor(false);

      expect(before).toMatchObject({ verdict: { decision, failed_open: [] } });
      expect(await withEditor(true)).toEqual(before);
    },
  );
});

describe("given a judge on a decision model that reads text only, and a message that is one image", () => {
  const IMAGE =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";

  /** @scenario "A guardrail on a virtual key reads an image as with the editor off" */
  it.each(["FAIL_CLOSED", "FAIL_OPEN"] as const)(
    "blocks with a %s guardrail what the judge fails, with the editor on or off",
    async (failureMode) => {
      const withEditor = async (isEditorOn: boolean) => {
        const judge = vi.fn<InstantEvalJudgeApi["judge"]>(async () => ({
          outcome: "judged",
          judgement: {
            verdicts: [{ questionId: "judge", probability: 0.1 }],
            inputTokens: 400,
            isTextTruncated: false,
          },
          priceUsd: 0.0001,
        }));
        const answer = await answerOf({
          failureMode,
          model: INSTANT_EVAL_JUDGE_MODEL_ID,
          content: IMAGE,
          evaluations: instantEvalGuardrailCheckOver({ judges: { judge }, isEditorOn }),
        });
        return { answer, asked: judge.mock.calls.length };
      };
      const before = await withEditor(false);

      expect(before).toMatchObject({
        asked: 1,
        answer: { verdict: { decision: "block", failed_open: [] } },
      });
      expect(await withEditor(true)).toEqual(before);
    },
  );
});
