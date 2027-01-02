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
  type InstantEvalJudgeRouting,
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
  logged = vi.fn(),
}: {
  isFlagOn?: boolean;
  isEveryCallOn?: boolean;
  flagFailure?: Error;
  routed?: Awaited<ReturnType<InstantEvalJudgeApi["routedSearchCall"]>>;
  answer?: InstantEvalJudgeAnswer;
  logged?: (fields: Record<string, unknown>, message: string) => void;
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
    logger: { info: logged } as never,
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

/** A routed search judgement on one yes or no question, answered as `routing` says. */
function judgedVia(
  routing: Partial<InstantEvalJudgeRouting>,
  questionId = "q1",
): InstantEvalJudgeAnswer {
  return {
    outcome: "judged",
    judgement: {
      verdicts: [{ questionId, probability: 0.8 }],
      inputTokens: 637,
      outputTokens: 89,
      isTextTruncated: false,
      routing: {
        answeredBy: { decisions: 1 },
        escalated: 0,
        mode: "instant",
        slot: "search",
        inputView: "text",
        flags: [],
        isLlmAnswered: false,
        legMs: { decisions: 640 },
        ...routing,
      },
    },
    priceUsd: 0.00014066,
  };
}

const BACKEND_NAMES = /decisions|llm_high|llm_fallback|luna|haiku|azure|anthropic/i;

describe("the LangWatch models door with routed Instant", () => {
  describe("when the judge says how a routed call was answered", () => {
    /** @scenario "A routed Instant call says how it was answered" */
    it("answers decision when the decision model answered alone", async () => {
      const logged = vi.fn();
      const { call } = doorOver({ answer: judgedVia({}), logged });

      const answered = await call("systemone", systemOne([YES_NO]));

      expect(answered.status).toBe(200);
      expect(answered.headers?.["x-langwatch-route"]).toBe("decision");
      expect(answered.body).toMatchObject({
        usage: { input_tokens: 637, output_tokens: 89, escalated: false, fallback: false },
      });
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged.mock.calls[0]?.[0]).toMatchObject({
        operation: "systemone",
        route: "decision",
        escalated: 0,
        fallback: false,
        legMs: { decisions: 640 },
        timedOut: [],
        refused: {},
      });
    });

    /** @scenario "A System One call the model refused asks for another model" */
    it("logs which backend refused how many questions, and never names it in the answer", async () => {
      const logged = vi.fn();
      const { call } = doorOver({
        answer: judgedVia({
          answeredBy: { llm_fallback: 1 },
          flags: ["decisions_failed:classifier_refused", "fallback:decisions->llm_fallback"],
          refused: { decisions: 1 },
        }),
        logged,
      });

      const answered = await call("systemone", systemOne([YES_NO]));

      expect(answered.status).toBe(200);
      expect(JSON.stringify(answered.body)).not.toMatch(BACKEND_NAMES);
      expect(logged.mock.calls[0]?.[0]).toMatchObject({
        refused: { decisions: 1 },
        flags: expect.arrayContaining(["decisions_failed:classifier_refused"]),
      });
    });

    /** @scenario "A routed Instant call says how it was answered" */
    it("answers escalated when an unsure question went on to an LLM", async () => {
      const logged = vi.fn();
      const { call } = doorOver({
        answer: judgedVia(
          {
            answeredBy: { llm_high: 1 },
            escalated: 1,
            isLlmAnswered: true,
            legMs: { decisions: 650, llm_high: 1700 },
          },
          "backs_it",
        ),
        logged,
      });

      const answered = await call("decisions", decisions([PREDICATE]));

      expect(answered.headers?.["x-langwatch-route"]).toBe("escalated");
      expect(answered.body).toMatchObject({
        answers: [{ type: "predicate", name: "backs_it", probability: 0.8 }],
        usage: { escalated: true, fallback: false },
      });
      expect(JSON.stringify(answered.body)).not.toMatch(BACKEND_NAMES);
      expect(logged.mock.calls[0]?.[0]).toMatchObject({
        operation: "decisions",
        route: "escalated",
        escalated: 1,
        legMs: { decisions: 650, llm_high: 1700 },
      });
    });

    /** @scenario "A routed Instant call says how it was answered" */
    it("answers fallback when an escalation timed out and its fallback answered", async () => {
      const logged = vi.fn();
      const { call } = doorOver({
        answer: judgedVia({
          answeredBy: { llm_fallback: 1 },
          escalated: 1,
          isLlmAnswered: true,
          flags: [
            "llm_high_failed:classifier_provider_unavailable",
            "fallback:llm_high->llm_fallback",
          ],
          legMs: { decisions: 700, llm_high: 22_000, llm_fallback: 7_000 },
          timedOut: ["llm_high"],
        }),
        logged,
      });

      const answered = await call("systemone", systemOne([YES_NO]));

      expect(answered.status).toBe(200);
      expect(answered.headers?.["x-langwatch-route"]).toBe("fallback");
      expect(answered.body).toMatchObject({ usage: { escalated: true, fallback: true } });
      expect(JSON.stringify(answered.body)).not.toMatch(BACKEND_NAMES);
      const [fields] = logged.mock.calls[0] ?? [];
      expect(fields).toMatchObject({
        route: "fallback",
        fallback: true,
        timedOut: ["llm_high"],
        flags: expect.arrayContaining(["fallback:llm_high->llm_fallback"]),
        legMs: { decisions: 700, llm_high: 22_000, llm_fallback: 7_000 },
      });
      expect(JSON.stringify(fields)).not.toContain("Thanks, have a great day!");
      expect(JSON.stringify(fields)).not.toContain("vk-1");
    });

    /** @scenario "A routed Instant call says how it was answered" */
    it("answers escalated when a gate's hard branch sent the question straight to an LLM", async () => {
      const { call } = doorOver({
        answer: judgedVia({
          answeredBy: { llm_high: 1 },
          escalated: 0,
          isLlmAnswered: true,
          flags: ["gate:hard"],
        }),
      });

      const answered = await call("systemone", systemOne([YES_NO]));

      expect(answered.headers?.["x-langwatch-route"]).toBe("escalated");
      expect(answered.body).toMatchObject({ usage: { escalated: true, fallback: false } });
    });

    /** @scenario "A routed Instant call says how it was answered" */
    it("answers decision when a second decision model, not an LLM, settled the question", async () => {
      const { call } = doorOver({
        answer: judgedVia({ answeredBy: { decisions_b: 1 }, escalated: 1, isLlmAnswered: false }),
      });

      const answered = await call("systemone", systemOne([YES_NO]));

      expect(answered.headers?.["x-langwatch-route"]).toBe("decision");
      expect(answered.body).toMatchObject({ usage: { escalated: false, fallback: false } });
    });

    /** @scenario "A routed Instant call says how it was answered" */
    it("logs no route for a call refused with no answer", async () => {
      const logged = vi.fn();
      const { call } = doorOver({
        answer: { outcome: "refused", code: "classifier_not_configured", message: "off" },
        logged,
      });

      const answered = await call("systemone", systemOne([YES_NO]));

      expect(answered.status).not.toBe(200);
      expect(logged.mock.calls[0]?.[0]).toMatchObject({ route: null, status: answered.status });
    });
  });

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
        usage: {
          input_tokens: 1_800,
          output_tokens: 0,
          cost_usd: 0.0004,
          escalated: false,
          fallback: false,
        },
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
