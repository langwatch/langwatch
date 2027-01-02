/**
 * One plain Instant call whose questions the model refused, all or some: a 200 on both APIs, with
 * the refused questions left as each API leaves a question without an answer.
 * Spec: specs/ai-gateway/systemone-langwatch-models.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type {
  InstantEvalJudgeApi,
  InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { LangwatchModelsDoorService } from "../langwatch-models-door.service.ts";
import { modelCreditsNotReleased } from "./langwatch-models-payer.fixture.ts";

const MODEL = "langwatch/instant-preview";
const TEXT = "Thanks so much for your help!";

async function answerOf({
  operation,
  judgement,
}: {
  operation: "systemone" | "decisions";
  judgement: Partial<InstantEvalJudgement>;
}) {
  const judge = async () => ({
    outcome: "judged" as const,
    judgement: { verdicts: [], inputTokens: 120, isTextTruncated: false, ...judgement },
    priceUsd: 0.000012,
  });
  const door = LangwatchModelsDoorService.create({
    judge: createApiFixture<InstantEvalJudgeApi>({ judge }),
    pii: createApiFixture<DataPrivacyApi>({}),
    payer: modelCreditsNotReleased(),
    isInstantRouted: async () => false,
    isModelsApiReleased: async () => true,
    licenceOf: async () => "none" as const,
  });
  const names = ["polite", "rude"];
  const payload =
    operation === "systemone"
      ? {
          model: MODEL,
          text: TEXT,
          questions: names.map((id) => ({ id, kind: "yes_no", question: `${id}?` })),
        }
      : {
          model: MODEL,
          input: TEXT,
          questions: names.map((name) => ({
            type: "predicate",
            name,
            instructions: `${name}?`,
          })),
        };
  return door.answer({
    operation,
    raw: JSON.stringify({
      virtual_key_id: "vk-models-project-1",
      organization_id: "org-1",
      project_id: "project-1",
      payload,
    }),
  });
}

const ALL = {
  skippedReason: "classifier_refused",
  refusedQuestionIds: ["polite", "rude"],
} as const;
const SOME = {
  verdicts: [{ questionId: "rude", probability: 0.1 }],
  refusedQuestionIds: ["polite"],
};
const USAGE = {
  input_tokens: 120,
  output_tokens: 0,
  cost_usd: 0.000012,
  escalated: false,
  fallback: false,
};

describe("a plain Instant call whose model refuses a question", () => {
  /** @scenario "A plain Instant call answers 200 and leaves a refused question out" */
  it.each([
    ["every question", ALL, []],
    ["one of two", SOME, [{ id: "rude", probability: 0.1 }]],
  ])("answers System One 200 when it refused %s", async (_name, judgement, verdicts) => {
    const answered = await answerOf({ operation: "systemone", judgement });

    expect(answered.status).toBe(200);
    expect(answered.body).toEqual({ model: MODEL, verdicts, usage: USAGE });
  });

  /** @scenario "A plain Instant call answers 200 with a refusal for each refused question" */
  it.each([
    ["every question", ALL, { type: "refusal", name: "rude" }],
    ["one of two", SOME, { type: "predicate", name: "rude", probability: 0.1 }],
  ])("answers Decisions 200 when it refused %s", async (_name, judgement, rude) => {
    const answered = await answerOf({ operation: "decisions", judgement });

    expect(answered.status).toBe(200);
    expect(answered.body).toEqual({
      model: MODEL,
      answers: [{ type: "refusal", name: "polite" }, rude],
      usage: USAGE,
    });
  });
});
