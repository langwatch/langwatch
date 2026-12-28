/**
 * The LangWatch models door sends yes or no Instant calls on the search route behind the routed
 * Instant flag (ADR-190 decision 14). Specs: specs/ai-gateway/decisions-endpoint and
 * systemone-langwatch-models (.feature).
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  InstantEvalJudgeStoppedError,
  type InstantEvalJudgeAnswer,
  type InstantEvalJudgeApi,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { LangwatchModelsDoorService } from "../langwatch-models-door.service.ts";
import {
  INSTANT_ROUTING_READ_WAIT_MS,
  type LangwatchModelsRoutedFlagRead,
} from "../langwatch-models-instant-routing.service.ts";
import { modelCreditsNotReleased } from "./langwatch-models-payer.fixture.ts";

const PREDICATE = { type: "predicate", name: "backs_it", instructions: "Does it back it?" };
const CHOICE = {
  type: "choice",
  name: "release",
  instructions: "Release it?",
  choices: [
    { value: "allow", description: "Release it" },
    { value: "deny", description: "Keep it" },
  ],
};
const YES_NO = { id: "q1", kind: "yes_no", question: "Is the reply polite?" };
const SCORE = { id: "q2", kind: "score", question: "How helpful?", min: 1, max: 5 };

const judged: InstantEvalJudgeAnswer = {
  outcome: "judged",
  judgement: {
    verdicts: [{ questionId: "backs_it", probability: 1 }],
    inputTokens: 1_800,
    outputTokens: 0,
    isTextTruncated: false,
  },
  priceUsd: 0.0004,
};

function doorOver({
  isFlagOn = true,
  isEveryCallOn = false,
  flagFailure,
  routed = { outcome: "routed", ceilingNanoUsd: 5_000 },
  answer = judged,
}: {
  isFlagOn?: boolean;
  isEveryCallOn?: boolean;
  flagFailure?: Error;
  routed?: Awaited<ReturnType<InstantEvalJudgeApi["routedSearchCall"]>>;
  answer?: InstantEvalJudgeAnswer;
} = {}) {
  const judge = vi.fn<InstantEvalJudgeApi["judge"]>(async () => answer);
  const routedSearchCall = vi.fn<InstantEvalJudgeApi["routedSearchCall"]>(async () => routed);
  const isInstantRouted = vi.fn<LangwatchModelsRoutedFlagRead>(async ({ isEveryCall }) => {
    if (flagFailure) throw flagFailure;
    return isEveryCall ? isEveryCallOn : isFlagOn;
  });
  const door = LangwatchModelsDoorService.create({
    judge: createApiFixture<InstantEvalJudgeApi>({ judge, routedSearchCall }),
    pii: createApiFixture<DataPrivacyApi>({}),
    payer: modelCreditsNotReleased(),
    isInstantRouted,
    isModelsApiReleased: async () => true,
    licenceOf: async () => "none" as const,
  });
  const call = (operation: "decisions" | "systemone", payload: unknown) =>
    door.answer({
      operation,
      raw: JSON.stringify({
        virtual_key_id: "vk-1",
        organization_id: "org-1",
        project_id: "project-1",
        payload,
      }),
    });
  return { judge, routedSearchCall, isInstantRouted, call };
}

const decisions = (questions: unknown[], model = "langwatch/instant-preview") => ({
  model,
  input: "Can the agent read the password?",
  questions,
});
const systemOne = (questions: unknown[], model = "langwatch/instant-preview") => ({
  model,
  text: "Thanks, have a great day!",
  questions,
});

describe("the LangWatch models door with routed Instant", () => {
  describe("when the flag is on and the judge says the call routes", () => {
    /** @scenario "With routed Instant on, a predicate-only decisions call on Instant sends the search route" */
    it("sends the search route on a predicate decisions call, answered with the same shape", async () => {
      const { judge, call, isInstantRouted, routedSearchCall } = doorOver();

      const answered = await call("decisions", decisions([PREDICATE]));

      expect(judge.mock.calls[0]?.[0]).toMatchObject({
        projectId: "project-1",
        route: { job: "search" },
      });
      expect(isInstantRouted).toHaveBeenCalledWith({
        organizationId: "org-1",
        projectId: "project-1",
      });
      expect(routedSearchCall).toHaveBeenCalledWith({
        text: "Can the agent read the password?",
        questions: [expect.objectContaining({ id: "backs_it", kind: "boolean" })],
      });
      expect(answered.status).toBe(200);
      expect(answered.headers?.["x-langwatch-route"]).toBe("decision");
      expect(answered.body).toEqual({
        model: "langwatch/instant-preview",
        answers: [{ type: "predicate", name: "backs_it", probability: 1 }],
        usage: { input_tokens: 1_800, output_tokens: 0, cost_usd: 0.0004 },
      });
    });

    /** @scenario "With routed Instant on, a yes or no System One call on Instant sends the search route" */
    it("sends the search route on a yes or no System One call", async () => {
      const { judge, call } = doorOver();

      const answered = await call("systemone", systemOne([YES_NO]));

      expect(judge.mock.calls[0]?.[0]).toMatchObject({ route: { job: "search" } });
      expect(judge.mock.calls[0]?.[0].requestKey).toMatch(/^langwatch-models:systemone:project-1:/);
      expect(answered.status).toBe(200);
      expect(answered.headers?.["x-langwatch-route"]).toBe("decision");
    });
  });

  describe("when only the every-call flag is on", () => {
    /** @scenario "With the every-call flag, a choice or score on Instant sends the search route" */
    it("asks about every call and sends the search route for a choice and a score", async () => {
      const { judge, call, routedSearchCall } = doorOver({ isFlagOn: false, isEveryCallOn: true });

      await call("decisions", decisions([CHOICE]));
      await call("systemone", systemOne([SCORE]));

      expect(judge).toHaveBeenCalledTimes(2);
      for (const [sent] of judge.mock.calls) expect(sent.route).toEqual({ job: "search" });
      for (const [asked] of routedSearchCall.mock.calls) expect(asked.coverage).toBe("every_call");
    });
  });

  describe("when the judge says the call does not route", () => {
    /** @scenario "A decisions call with a choice, or the routed flag off, keeps today's single call" */
    it("sends no route", async () => {
      const { judge, call } = doorOver({ routed: { outcome: "unrouted" } });

      await call("decisions", decisions([PREDICATE, CHOICE]));
      await call("systemone", systemOne([YES_NO, SCORE]));

      for (const [sent] of judge.mock.calls) expect(sent).not.toHaveProperty("route");
    });
  });

  describe("when the flag is off", () => {
    /** @scenario "A decisions call with a choice, or the routed flag off, keeps today's single call" */
    it("sends no route and asks the judge's table nothing", async () => {
      const { judge, call, routedSearchCall } = doorOver({ isFlagOn: false });

      await call("decisions", decisions([PREDICATE]));
      await call("systemone", systemOne([YES_NO]));

      for (const [sent] of judge.mock.calls) expect(sent).not.toHaveProperty("route");
      expect(routedSearchCall).not.toHaveBeenCalled();
    });
  });

  describe("when the call names Evals", () => {
    /** @scenario "A decisions call with a choice, or the routed flag off, keeps today's single call" */
    it("keeps the llm_judge route and never reads the flag", async () => {
      const { judge, call, isInstantRouted } = doorOver();

      await call("decisions", decisions([PREDICATE], "langwatch/evals-preview"));

      expect(judge.mock.calls[0]?.[0]).toMatchObject({ route: { job: "llm_judge" } });
      expect(isInstantRouted).not.toHaveBeenCalled();
    });
  });

  describe("when the flag read or the judge's routed read fails", () => {
    /** @scenario "A failing routed Instant read leaves the call unrouted" */
    it("answers an unrouted call for a failing flag", async () => {
      const { judge, call } = doorOver({ flagFailure: new Error("flag store down") });

      const answered = await call("decisions", decisions([PREDICATE]));

      expect(answered.status).toBe(200);
      expect(judge.mock.calls[0]?.[0]).not.toHaveProperty("route");
    });

    /** @scenario "A failing routed Instant read leaves the call unrouted" */
    it("answers an unrouted call for a failing table read", async () => {
      const { judge, call, routedSearchCall } = doorOver();
      routedSearchCall.mockRejectedValue(new Error("table unreadable"));

      const answered = await call("systemone", systemOne([YES_NO]));

      expect(answered.status).toBe(200);
      expect(judge.mock.calls[0]?.[0]).not.toHaveProperty("route");
    });
  });

  describe("when the flag read never answers", () => {
    /** @scenario "A routed Instant read that does not answer in time leaves the call unrouted" */
    it("stops waiting and answers the call unrouted", async () => {
      vi.useFakeTimers();
      try {
        const { judge, call, isInstantRouted } = doorOver();
        isInstantRouted.mockReturnValue(new Promise(() => {}));

        const answering = call("decisions", decisions([PREDICATE]));
        await vi.advanceTimersByTimeAsync(INSTANT_ROUTING_READ_WAIT_MS - 1);
        expect(judge).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);

        expect(judge).toHaveBeenCalledTimes(1);
        expect(judge.mock.calls[0]?.[0]).not.toHaveProperty("route");
        expect((await answering).status).toBe(200);
      } finally {
        vi.useRealTimers();
      }
    });

    /** @scenario "A routed Instant read that does not answer in time leaves the call unrouted" */
    it.each([
      { late: "routed", stalled: undefined },
      { late: "every-call", stalled: true },
    ])("still routes on the other flag when the $late one never answers", async ({ stalled }) => {
      vi.useFakeTimers();
      try {
        const { judge, call, isInstantRouted } = doorOver();
        isInstantRouted.mockImplementation(({ isEveryCall }) =>
          isEveryCall === stalled ? new Promise(() => {}) : Promise.resolve(true),
        );

        const answering = call("decisions", decisions([PREDICATE]));
        await vi.advanceTimersByTimeAsync(INSTANT_ROUTING_READ_WAIT_MS);
        await answering;

        expect(judge.mock.calls[0]?.[0]).toMatchObject({ route: { job: "search" } });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("when a routed call is charged without an answer or stopped", () => {
    /** @scenario "A System One call on Instant that the judge could not finish is charged what it names" */
    it("refuses with 422 naming the charge", async () => {
      const { call } = doorOver({
        answer: {
          outcome: "judged",
          judgement: {
            verdicts: [],
            inputTokens: 900,
            isTextTruncated: false,
            skippedReason: "classifier_failed",
          },
          priceUsd: 0.0002,
        },
      });

      const answered = await call("systemone", systemOne([YES_NO]));

      expect(answered.status).toBe(422);
      expect(answered.body).toMatchObject({ usage: { input_tokens: 900, cost_usd: 0.0002 } });
    });

    /** @scenario "A System One call stopped at the door's time limit names what it was charged" */
    it("still answers a stop as it does for an unrouted call", async () => {
      const { judge, call } = doorOver();
      judge.mockRejectedValue(
        new InstantEvalJudgeStoppedError({
          inputTokens: 700,
          costNanoUsd: 3000,
          priceUsd: 0.0003,
          cause: new DOMException("deadline", "TimeoutError"),
        }),
      );

      const answered = await call("systemone", systemOne([YES_NO]));

      expect(answered.status).toBe(422);
      expect(answered.body).toMatchObject({ usage: { input_tokens: 700, cost_usd: 0.0003 } });
    });
  });
});
