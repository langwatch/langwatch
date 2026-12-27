/**
 * The models door when a model did not answer in time: what it cost may still be charged once it
 * is known, so no answer says nothing was charged.
 * Spec: specs/ai-gateway/systemone-langwatch-models.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  type InstantEvalJudgeApi,
  type InstantEvalJudgeCompletionAnswer,
  InstantEvalJudgeStoppedError,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  LangwatchModelsDoorService,
  type LangwatchModelsOperation,
} from "../langwatch-models-door.service.ts";
import { modelCreditsNotReleased } from "./langwatch-models-payer.fixture.ts";

const MODEL = "langwatch/evals-preview";

const PAYLOADS: Partial<Record<LangwatchModelsOperation, unknown>> = {
  systemone: {
    model: MODEL,
    text: "Thanks, have a great day!",
    questions: [{ id: "polite", kind: "yes_no", question: "Was the agent polite?" }],
  },
  decisions: {
    model: MODEL,
    input: "Thanks, have a great day!",
    questions: [{ type: "predicate", name: "polite", instructions: "Was the agent polite?" }],
  },
  chat: {
    model: MODEL,
    messages: [{ role: "user", content: "Thanks, have a great day!" }],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "verdict",
        schema: { type: "object", properties: { passed: { type: "boolean" } } },
      },
    },
  },
};

function answerOf({
  operation,
  judge = async () => {
    throw new Error("no judgement expected");
  },
  completion,
}: {
  operation: LangwatchModelsOperation;
  judge?: InstantEvalJudgeApi["judge"];
  completion?: InstantEvalJudgeCompletionAnswer;
}) {
  const complete: InstantEvalJudgeApi["complete"] = async () => {
    if (!completion) throw new Error("no completion expected");
    return completion;
  };
  return LangwatchModelsDoorService.create({
    judge: createApiFixture<InstantEvalJudgeApi>({ judge, complete }),
    pii: createApiFixture<DataPrivacyApi>({}, "PII, never asked"),
    payer: modelCreditsNotReleased(),
    isInstantRouted: async () => false,
    isModelsApiReleased: async () => true,
    licenceOf: async () => "none" as const,
  }).answer({
    operation,
    raw: JSON.stringify({
      virtual_key_id: "vk-models-project-1",
      organization_id: "org-1",
      project_id: "project-1",
      payload: PAYLOADS[operation],
    }),
  });
}

const skipped =
  ({
    mayStillBeCharged,
    priceUsd = 0,
  }: {
    mayStillBeCharged?: true;
    priceUsd?: number;
  }): InstantEvalJudgeApi["judge"] =>
  async () => ({
    outcome: "judged",
    judgement: {
      verdicts: [],
      inputTokens: 0,
      isTextTruncated: false,
      skippedReason: "classifier_provider_unavailable",
      ...(mayStillBeCharged ? { mayStillBeCharged } : {}),
    },
    priceUsd,
  });

const stopped =
  (priceUsd: number): InstantEvalJudgeApi["judge"] =>
  async () => {
    throw new InstantEvalJudgeStoppedError({
      inputTokens: 0,
      costNanoUsd: 0,
      priceUsd,
      mayStillBeCharged: true,
      cause: new DOMException("deadline", "TimeoutError"),
    });
  };

type DoorCase = [string, Parameters<typeof answerOf>[0]];

type Refusal = { error?: { code: string; message: string } };

const errorOf = (answered: { body?: unknown } | undefined) => {
  const { error } = (answered?.body ?? {}) as Refusal;
  if (!error) throw new Error("the door answered no error");
  return error;
};

describe("given a model that did not answer in time and may still be charged", () => {
  /** @scenario "A LangWatch model that did not answer in time never says nothing was charged" */
  it.each([
    ["a System One skip", { operation: "systemone", judge: skipped({ mayStillBeCharged: true }) }],
    ["a System One stop", { operation: "systemone", judge: stopped(0) }],
    ["a decisions skip", { operation: "decisions", judge: skipped({ mayStillBeCharged: true }) }],
    ["a decisions stop", { operation: "decisions", judge: stopped(0) }],
    [
      "a skipped chat completion",
      {
        operation: "chat",
        completion: {
          outcome: "skipped",
          reason: "classifier_provider_unavailable",
          mayStillBeCharged: true,
        },
      },
    ],
    [
      "a chat completion no model could write",
      {
        operation: "chat",
        completion: {
          outcome: "refused",
          code: "llm_unavailable",
          message: "no LLM could write this json_schema just now",
          mayStillBeCharged: true,
        },
      },
    ],
  ] satisfies DoorCase[])(
    "answers 503 that the call may already have been charged, or may be soon, for %s",
    async (_name, call) => {
      const answered = await answerOf(call);

      expect(answered?.status).toBe(503);
      expect(errorOf(answered).code).toBe("hosted_service_unavailable");
      expect(errorOf(answered).message).toContain(
        "may already have been charged, or may be in the next few minutes",
      );
      expect(errorOf(answered).message).not.toContain("nothing was charged");
    },
  );

  /** @scenario "A LangWatch model that did not answer in time never says nothing was charged" */
  it.each([
    [
      "a System One skip",
      { operation: "systemone", judge: skipped({ mayStillBeCharged: true, priceUsd: 0.002 }) },
    ],
    ["a decisions stop", { operation: "decisions", judge: stopped(0.002) }],
    [
      "a chat completion",
      {
        operation: "chat",
        completion: {
          outcome: "incomplete",
          reason: "answer_not_in_schema",
          inputTokens: 10,
          outputTokens: 1,
          priceUsd: 0.002,
          mayStillBeCharged: true,
        },
      },
    ],
  ] satisfies DoorCase[])(
    "names what %s was charged so far, and that more may follow",
    async (_name, call) => {
      const answered = await answerOf(call);

      expect(answered?.status).toBe(422);
      expect(answered?.body).toMatchObject({ usage: { cost_usd: 0.002 } });
      expect(errorOf(answered).code).toBe("model_call_incomplete");
      expect(errorOf(answered).message).toContain("so far");
      expect(errorOf(answered).message).toContain("may still be charged");
    },
  );

  /** @scenario "A System One call that could not be answered and cost nothing can be retried" */
  it("still says nothing was charged when no model was left open", async () => {
    const answered = await answerOf({ operation: "systemone", judge: skipped({}) });

    expect(errorOf(answered).message).toContain("nothing was charged");
  });
});
