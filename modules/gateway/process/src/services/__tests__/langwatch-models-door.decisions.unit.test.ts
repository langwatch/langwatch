/**
 * The LangWatch models door's "decisions" operation: the OpenAI Decisions wire on the metered
 * judge and back. Spec: specs/ai-gateway/decisions-endpoint.feature (LangWatch models rule).
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  InstantEvalJudgeStoppedError,
  type InstantEvalJudgeAnswer,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeCall,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { LangwatchModelsDoorService } from "../langwatch-models-door.service.ts";
import { modelCreditsNotReleased } from "./langwatch-models-payer.fixture.ts";

const PREDICATE = {
  type: "predicate",
  name: "requester_backs_it",
  instructions: "Does the requester back it?",
};
const RELEASE_CHOICE = {
  type: "choice",
  name: "release",
  instructions: "Decide whether to release the secret.",
  choices: [
    { value: "allow", description: "Release it" },
    { value: "deny", description: "Keep it" },
  ],
};

function judged(): InstantEvalJudgeAnswer {
  return {
    outcome: "judged",
    judgement: {
      verdicts: [
        { questionId: "requester_backs_it", probability: 0.8 },
        { questionId: "release", label: "allow", probabilities: { allow: 0.9, deny: 0.1 } },
      ],
      inputTokens: 600,
      outputTokens: 0,
      isTextTruncated: false,
    },
    priceUsd: 0.0000429,
  };
}

/**
 * The judge's contract, answering a fixed reply. It holds no spend logic: which spend model a
 * routed or unrouted call is priced under is the judge's own suite's to prove.
 */
function judgeDouble(answer: (call: InstantEvalJudgeCall) => InstantEvalJudgeAnswer = judged) {
  const judge = vi.fn<InstantEvalJudgeApi["judge"]>(async (call) => answer(call));
  return { judge, api: createApiFixture<InstantEvalJudgeApi>({ judge }) };
}

function envelope(payload: unknown): string {
  return JSON.stringify({
    virtual_key_id: "vk-models-project-1",
    organization_id: "org-1",
    project_id: "project-1",
    payload,
  });
}

function doorOver({ judge = judgeDouble() }: { judge?: ReturnType<typeof judgeDouble> } = {}) {
  const door = LangwatchModelsDoorService.create({
    judge: judge.api,
    pii: createApiFixture<DataPrivacyApi>({}),
    payer: modelCreditsNotReleased(),
    isInstantRouted: async () => false,
    isModelsApiReleased: async () => true,
    licenceOf: async () => "none" as const,
  });
  const call = (payload: unknown) =>
    door.answer({ operation: "decisions", raw: envelope(payload) });
  return { judge, call };
}

const decisions = ({
  model = "langwatch/instant-preview",
  questions = [PREDICATE, RELEASE_CHOICE],
  ...rest
}: { model?: string; questions?: unknown[] } & Record<string, unknown> = {}) => ({
  model,
  input: "Can the deploy agent read the production database password?",
  questions,
  ...rest,
});

function errorCodeOf(answered: Awaited<ReturnType<ReturnType<typeof doorOver>["call"]>>) {
  const body = answered.body as { error?: { code?: string; message?: string } };
  return body.error?.code;
}

function messageOf(answered: Awaited<ReturnType<ReturnType<typeof doorOver>["call"]>>) {
  const body = answered.body as { error?: { message?: string } };
  return body.error?.message ?? "";
}

describe("the LangWatch models door's decisions operation", () => {
  describe("when a decisions call names Instant with a predicate and a choice", () => {
    /** @scenario "A decisions call on Instant answers each question on the Decisions wire" */
    it("answers each question on the Decisions wire, in order, routed as decision, with its cost", async () => {
      const { judge, call } = doorOver();

      const answered = await call(decisions());

      expect(answered.status).toBe(200);
      expect(answered.headers?.["x-langwatch-route"]).toBe("decision");
      expect(answered.body).toEqual({
        model: "langwatch/instant-preview",
        answers: [
          { type: "predicate", name: "requester_backs_it", probability: 0.8 },
          {
            type: "choice",
            name: "release",
            choice: "allow",
            probabilities: [
              { value: "allow", probability: 0.9 },
              { value: "deny", probability: 0.1 },
            ],
          },
        ],
        usage: {
          input_tokens: 600,
          output_tokens: 0,
          cost_usd: 0.0000429,
          escalated: false,
          fallback: false,
        },
      });
      expect(judge.judge).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "project-1",
          text: "Can the deploy agent read the production database password?",
          questions: [
            {
              id: "requester_backs_it",
              kind: "boolean",
              instructions: "Does the requester back it?",
            },
            expect.objectContaining({ id: "release", kind: "category" }),
          ],
        }),
      );
      expect(judge.judge).toHaveBeenCalledWith(
        expect.not.objectContaining({ route: expect.anything() }),
      );
    });
  });

  describe("when a decisions call names the old Instant id", () => {
    /** @scenario "A decisions call on the old Instant id is answered as Instant" */
    it("answers as langwatch/instant-preview on the classifier", async () => {
      const { judge, call } = doorOver();

      const answered = await call(decisions({ model: "langwatch/instant-evals" }));

      expect(answered.status).toBe(200);
      expect(answered.body).toMatchObject({ model: "langwatch/instant-preview" });
      expect(judge.judge).toHaveBeenCalledWith(
        expect.not.objectContaining({ route: expect.anything() }),
      );
    });
  });

  describe("when a decisions call names Evals with a predicate", () => {
    /** @scenario "A decisions call on Evals goes through the judge router" */
    it("asks the judge router and answers with its usage cost", async () => {
      const judge = judgeDouble(() => ({
        outcome: "judged",
        judgement: {
          verdicts: [{ questionId: "requester_backs_it", probability: 0.3 }],
          inputTokens: 900,
          outputTokens: 40,
          isTextTruncated: false,
        },
        priceUsd: 0.0012,
      }));
      const { call } = doorOver({ judge });

      const answered = await call(
        decisions({ model: "langwatch/evals-preview", questions: [PREDICATE] }),
      );

      expect(answered.status).toBe(200);
      expect(answered.headers?.["x-langwatch-route"]).toBe("llm");
      expect(judge.judge).toHaveBeenCalledWith(
        expect.objectContaining({ route: expect.objectContaining({ job: "llm_judge" }) }),
      );
      expect(answered.body).toEqual({
        model: "langwatch/evals-preview",
        answers: [{ type: "predicate", name: "requester_backs_it", probability: 0.3 }],
        usage: {
          input_tokens: 900,
          output_tokens: 40,
          cost_usd: 0.0012,
          escalated: false,
          fallback: false,
        },
      });
    });
  });

  describe("when a choice's values are booleans with descriptions", () => {
    /** @scenario "A choice keeps its descriptions and its typed values" */
    it("sends each description to the judge and answers the values as the caller typed them", async () => {
      const judge = judgeDouble(() => ({
        outcome: "judged",
        judgement: {
          verdicts: [
            { questionId: "safe", label: "false", probabilities: { true: 0.25, false: 0.75 } },
          ],
          inputTokens: 300,
          isTextTruncated: false,
        },
        priceUsd: 0.00002,
      }));
      const { call } = doorOver({ judge });
      const typed = {
        type: "choice",
        name: "safe",
        instructions: "Is it safe to release?",
        choices: [
          { value: true, description: "Safe to release" },
          { value: false, description: "Not safe" },
        ],
      };

      const answered = await call(decisions({ questions: [typed] }));

      expect(judge.judge).toHaveBeenCalledWith(
        expect.objectContaining({
          questions: [
            {
              id: "safe",
              kind: "category",
              instructions: "Is it safe to release?",
              options: [
                { name: "true", description: "Safe to release" },
                { name: "false", description: "Not safe" },
              ],
            },
          ],
        }),
      );
      expect(answered.body).toMatchObject({
        answers: [
          {
            type: "choice",
            name: "safe",
            choice: false,
            probabilities: [
              { value: true, probability: 0.25 },
              { value: false, probability: 0.75 },
            ],
          },
        ],
      });
    });
  });

  describe("when a choice's values read the same once written as text", () => {
    /** @scenario "Choice values that read the same as text are refused" */
    it.each([
      ['true and "true"', [true, "true"]],
      ['1 and "1"', [1, "1"]],
    ])(
      "refuses %s with 400 invalid_request naming the question, charging nothing",
      async (_, values) => {
        const { judge, call } = doorOver();
        const colliding = {
          type: "choice",
          name: "flag",
          instructions: "Which?",
          choices: values.map((value) => ({ value, description: String(value) })),
        };

        const answered = await call(decisions({ questions: [colliding] }));

        expect(answered.status).toBe(400);
        expect(errorCodeOf(answered)).toBe("invalid_request");
        expect(messageOf(answered)).toContain('"flag"');
        expect(judge.judge).not.toHaveBeenCalled();
      },
    );
  });

  describe("when a question name or a choice value is __proto__", () => {
    /** @scenario "A question name or choice value the judge cannot carry is refused" */
    it.each([
      ["a question named __proto__", [{ ...PREDICATE, name: "__proto__" }], "__proto__"],
      [
        "a choice value __proto__",
        [
          {
            ...RELEASE_CHOICE,
            choices: [{ value: "__proto__" }, { value: "deny" }],
          },
        ],
        "release",
      ],
    ])("refuses %s with 400 invalid_request, charging nothing", async (_, questions, named) => {
      const { judge, call } = doorOver();

      const answered = await call(decisions({ questions }));

      expect(answered.status).toBe(400);
      expect(errorCodeOf(answered)).toBe("invalid_request");
      expect(messageOf(answered)).toContain(named);
      expect(judge.judge).not.toHaveBeenCalled();
    });
  });

  describe("when the judge names a choice but gives no probabilities", () => {
    /** @scenario "A choice keeps its descriptions and its typed values" */
    it("answers the chosen value at 1 and the others at 0", async () => {
      const judge = judgeDouble(() => ({
        outcome: "judged",
        judgement: {
          verdicts: [{ questionId: "release", label: "deny", probabilities: {} }],
          inputTokens: 300,
          isTextTruncated: false,
        },
        priceUsd: 0.00002,
      }));
      const { call } = doorOver({ judge });

      const answered = await call(decisions({ questions: [RELEASE_CHOICE] }));

      expect(answered.body).toMatchObject({
        answers: [
          {
            type: "choice",
            name: "release",
            choice: "deny",
            probabilities: [
              { value: "allow", probability: 0 },
              { value: "deny", probability: 1 },
            ],
          },
        ],
      });
    });
  });

  describe("when the judge leaves out a probability for a value named like a built-in", () => {
    /** @scenario "A choice keeps its descriptions and its typed values" */
    it("answers that value's probability as 0", async () => {
      const judge = judgeDouble(() => ({
        outcome: "judged",
        judgement: {
          verdicts: [{ questionId: "pick", label: "deny", probabilities: { deny: 1 } }],
          inputTokens: 300,
          isTextTruncated: false,
        },
        priceUsd: 0.00002,
      }));
      const { call } = doorOver({ judge });
      const builtIn = {
        type: "choice",
        name: "pick",
        instructions: "Which?",
        choices: [{ value: "toString" }, { value: "deny" }],
      };

      const answered = await call(decisions({ questions: [builtIn] }));

      expect(answered.body).toMatchObject({
        answers: [
          {
            type: "choice",
            name: "pick",
            choice: "deny",
            probabilities: [
              { value: "toString", probability: 0 },
              { value: "deny", probability: 1 },
            ],
          },
        ],
      });
    });
  });

  describe("when a decisions call asks a score question", () => {
    /** @scenario "A score question on a LangWatch model is refused by name" */
    it("refuses with 400 operation_unsupported naming the question, charging nothing", async () => {
      const { judge, call } = doorOver();
      const score = {
        type: "score",
        name: "q1",
        instructions: "How risky?",
        levels: [{ label: "low" }, { label: "high" }],
      };

      const answered = await call(decisions({ questions: [PREDICATE, score] }));

      expect(answered.status).toBe(400);
      expect(errorCodeOf(answered)).toBe("operation_unsupported");
      expect(messageOf(answered)).toContain('"q1"');
      expect(judge.judge).not.toHaveBeenCalled();
    });
  });

  describe("when decisions calls on Instant and Evals are answered", () => {
    /** @scenario "A decisions call on a LangWatch model is charged once, under that model" */
    it("asks the judge once each, Instant with no route and Evals through the router, reporting its price", async () => {
      const judge = judgeDouble((sent) => ({
        ...judged(),
        priceUsd: sent.route ? 0.0012 : 0.0000429,
      }));
      const { call } = doorOver({ judge });

      const instant = await call(decisions());
      const evals = await call(decisions({ model: "langwatch/evals-preview" }));

      const sent = judge.judge.mock.calls.map(([call]) => call);
      expect(sent).toHaveLength(2);
      expect(sent[0]).toMatchObject({ projectId: "project-1" });
      expect(sent[0]).not.toHaveProperty("route");
      expect(sent[1]).toMatchObject({ projectId: "project-1", route: { job: "llm_judge" } });
      expect(sent[0]?.requestKey).toMatch(/^langwatch-models:decisions:project-1:/);
      expect(instant.body).toMatchObject({ usage: { cost_usd: 0.0000429 } });
      expect(evals.body).toMatchObject({ usage: { cost_usd: 0.0012 } });
    });
  });

  describe.each([
    ["langwatch/instant-preview", "langwatch/instant-preview"],
    ["langwatch/instant-evals", "langwatch/instant-preview"],
    ["langwatch/evals-preview", "langwatch/evals-preview"],
  ])("when a decisions call names %s", (requested, publicId) => {
    /** @scenario "A decisions call's spend row names the public model the client called" */
    it(`asks the judge to record its spend under ${publicId}`, async () => {
      const { judge, call } = doorOver();

      await call(decisions({ model: requested }));

      expect(judge.judge).toHaveBeenCalledWith(expect.objectContaining({ spendModel: publicId }));
    });
  });

  describe("when a decisions call names a LangWatch model that answers no questions", () => {
    /** @scenario "A LangWatch model that answers no Decisions questions is refused" */
    it.each(["langwatch/pii-redaction-1", "langwatch/judge-preview"])(
      "refuses %s with model_not_allowed, charging nothing",
      async (model) => {
        const { judge, call } = doorOver();

        const answered = await call(decisions({ model }));

        expect(answered.status).toBe(400);
        expect(errorCodeOf(answered)).toBe("model_not_allowed");
        expect(judge.judge).not.toHaveBeenCalled();
      },
    );
  });

  describe("when a decisions body is malformed", () => {
    /** @scenario "A malformed decisions body on a LangWatch model is refused and not charged" */
    it.each([
      ["no questions", decisions({ questions: [] }), "invalid_request", "question"],
      [
        "a question of an unknown type",
        decisions({ questions: [{ type: "ranking", name: "r", instructions: "Rank" }] }),
        "invalid_request",
        "ranking",
      ],
      ["an unknown field", decisions({ temperature: 0 }), "unsupported_parameter", "temperature"],
      [
        "an unknown field on a question",
        decisions({ questions: [{ ...PREDICATE, weight: 2 }] }),
        "unsupported_parameter",
        "weight",
      ],
      [
        "no input",
        { model: "langwatch/instant-preview", questions: [PREDICATE] },
        "invalid_request",
        "input",
      ],
    ])(
      "refuses %s with 400 in Decisions terms, charging nothing",
      async (_, payload, code, named) => {
        const { judge, call } = doorOver();

        const answered = await call(payload);

        expect(answered.status).toBe(400);
        expect(errorCodeOf(answered)).toBe(code);
        expect(messageOf(answered)).toContain(named);
        expect(messageOf(answered)).not.toContain("System One");
        expect(judge.judge).not.toHaveBeenCalled();
      },
    );
  });

  describe("when a decisions call names an end user", () => {
    /** @scenario "An end-user id on a LangWatch model is refused, not dropped" */
    it("refuses safety_identifier with 400 unsupported_parameter naming the field", async () => {
      const { judge, call } = doorOver();

      const answered = await call(decisions({ safety_identifier: "member-42" }));

      expect(answered.status).toBe(400);
      expect(errorCodeOf(answered)).toBe("unsupported_parameter");
      expect(messageOf(answered)).toContain("safety_identifier");
      expect(judge.judge).not.toHaveBeenCalled();
    });
  });

  describe("when a decisions call asks to stream", () => {
    // supports: "A decisions call on a LangWatch model asking to stream is refused"
    it("refuses with operation_unsupported, charging nothing", async () => {
      const { judge, call } = doorOver();

      const answered = await call(decisions({ stream: true }));

      expect(answered.status).toBe(400);
      expect(errorCodeOf(answered)).toBe("operation_unsupported");
      expect(judge.judge).not.toHaveBeenCalled();
    });
  });

  describe("when the organization used its free LangWatch models allowance", () => {
    /** @scenario "A decisions call over the free allowance is refused as for System One" */
    it("refuses with 402 budget_exceeded and charges nothing", async () => {
      const judge = judgeDouble(() => ({
        outcome: "refused",
        code: "instant_eval_free_budget_exhausted",
        message: "the free Instant Evals budget is used up",
      }));
      const { call } = doorOver({ judge });

      const answered = await call(decisions());

      expect(answered.status).toBe(402);
      expect(errorCodeOf(answered)).toBe("budget_exceeded");
      expect(answered.body).not.toHaveProperty("usage");
    });
  });

  describe("when the judge router is stopped at the door's deadline after paying", () => {
    /** @scenario "A decisions call the judge could not finish names what it was charged" */
    it("answers 422 model_call_incomplete with the charge in usage", async () => {
      const judge = judgeDouble();
      judge.judge.mockRejectedValueOnce(
        new InstantEvalJudgeStoppedError({
          inputTokens: 700,
          costNanoUsd: 500_000,
          priceUsd: 0.00065,
          cause: new Error("deadline"),
        }),
      );
      const { call } = doorOver({ judge });

      const answered = await call(decisions({ model: "langwatch/evals-preview" }));

      expect(answered.status).toBe(422);
      expect(answered.body).toMatchObject({
        error: { code: "model_call_incomplete" },
        usage: { input_tokens: 700, output_tokens: 0, cost_usd: 0.00065 },
      });
    });
  });

  describe("when the judge could not answer and spent nothing", () => {
    /** @scenario "A decisions call that could not be answered and cost nothing can be retried" */
    it("answers 503 hosted_service_unavailable", async () => {
      const judge = judgeDouble(() => ({
        outcome: "judged",
        judgement: {
          verdicts: [],
          inputTokens: 0,
          isTextTruncated: false,
          skippedReason: "classifier_failed",
        },
        priceUsd: 0,
      }));
      const { call } = doorOver({ judge });

      const answered = await call(decisions());

      expect(answered.status).toBe(503);
      expect(errorCodeOf(answered)).toBe("hosted_service_unavailable");
      expect(answered.body).not.toHaveProperty("usage");
    });
  });

  describe("when a decisions call on Evals asks 21 questions", () => {
    /** @scenario "A decisions call on Evals is capped at 20 questions" */
    it("refuses with 400 and never reaches the judge router, while 20 still pass", async () => {
      const { judge, call } = doorOver();
      const questions = (count: number) =>
        Array.from({ length: count }, (_, at) => ({ ...PREDICATE, name: `q${at}` }));

      const over = await call(
        decisions({ model: "langwatch/evals-preview", questions: questions(21) }),
      );
      const chargedBeforeWithin = judge.judge.mock.calls.length;
      const within = await call(
        decisions({ model: "langwatch/evals-preview", questions: questions(20) }),
      );

      expect(over.status).toBe(400);
      expect(errorCodeOf(over)).toBe("invalid_request");
      expect(chargedBeforeWithin).toBe(0);
      expect(within.status).toBe(200);
    });
  });
});
