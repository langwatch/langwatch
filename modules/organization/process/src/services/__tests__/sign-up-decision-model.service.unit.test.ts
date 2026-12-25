/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 */
import {
  instantEvalSkipped,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import {
  createRecordingMeterProvider,
  type RecordingMeterProvider,
} from "@langwatch/observability/metrics/testing";
import {
  SIGN_UP_DECISION_QUESTION_ID,
  signUpDecisionAnswerOf,
} from "@langwatch/organization-contract";
import { Temporal } from "@langwatch/time";
import { trace } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { MemorySignUpDecisionModelChannel } from "../../channels/memory/memory.sign-up-decision-model.channel.ts";
import { refuseProbabilityOf } from "../../rules/sign-up-decision-model.rules.ts";
import { signUpScreeningTraceOf } from "../../rules/sign-up-screening-trace.rules.ts";
import {
  SIGN_UP_MODEL_TIMEOUT_MS,
  SignUpDecisionModelService,
  type SignUpModelQuestion,
} from "../sign-up-decision-model.service.ts";
import {
  SIGN_UP_DECISION_PROMPT_COLD_WAIT_MS,
  SIGN_UP_DECISION_PROMPT_TTL_MS,
} from "../sign-up-decision-prompt.service.ts";
import { PROMPT_SOURCE, PROMPT_WORDS, screeningPrompt } from "./support/sign-up-decision-prompt.ts";

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

beforeAll(() => {
  trace.setGlobalTracerProvider(provider);
});
afterAll(async () => {
  await provider.shutdown();
  trace.disable();
});

const QUESTION: SignUpModelQuestion = {
  screeningId: "signupscreening_test_1",
  email: "xkqzvbtw@gmail.com",
  name: "Sam Jones",
  door: "email",
};

/** The classifier's judgement of the one sign-up question, at this probability of refuse. */
function judged(refuse: number): () => Promise<InstantEvalJudgement> {
  return async () => ({
    verdicts: [
      {
        questionId: SIGN_UP_DECISION_QUESTION_ID,
        label: refuse >= 0.5 ? "refuse" : "allow",
        probabilities: { allow: 1 - refuse, refuse },
      },
    ],
    inputTokens: 90,
    isTextTruncated: false,
  });
}

/** The prompt every answer below was asked with: ids only. */
const PROMPTED = { handle: PROMPT_SOURCE.handle, version: 2 };

describe("SignUpDecisionModelService", () => {
  let channel: MemorySignUpDecisionModelChannel;
  let reported: unknown[];
  let prompts: ReturnType<typeof screeningPrompt>;

  function model() {
    return SignUpDecisionModelService.create({
      channel,
      prompt: prompts.service,
      signals: { reportError: (failure) => reported.push(failure) },
    });
  }

  beforeEach(() => {
    channel = MemorySignUpDecisionModelChannel.create();
    reported = [];
    prompts = screeningPrompt({ reported });
    exporter.reset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when the classifier answers", () => {
    /** @scenario "The decision model reads its probability of refuse through two bands" */
    it("reads its probability of refuse through the bands, with the probability and the prompt", async () => {
      const answers = [];
      for (const refuse of [0.75, 0.74, 0.4, 0.39]) {
        channel.reply = judged(refuse);
        answers.push(await model().decide(QUESTION));
      }

      expect(answers).toEqual([
        { outcome: "answered", answer: "refuse", refuseProbability: 0.75, prompt: PROMPTED },
        { outcome: "answered", answer: "unsure", refuseProbability: 0.74, prompt: PROMPTED },
        { outcome: "answered", answer: "unsure", refuseProbability: 0.4, prompt: PROMPTED },
        { outcome: "answered", answer: "allow", refuseProbability: 0.39, prompt: PROMPTED },
      ]);
      expect(signUpDecisionAnswerOf({ refuseProbability: 0.6 })).toBe("unsure");
      expect(reported).toHaveLength(0);
    });

    /** @scenario "The decision model asks in the words of the tagged versioned prompt" */
    it("asks the classifier in the prompt's words", async () => {
      channel.reply = judged(0.1);

      await model().decide(QUESTION);

      expect(channel.asked[0]?.question).toEqual({
        id: "sign_up_identity",
        kind: "category",
        instructions: PROMPT_WORDS.instructions,
        options: PROMPT_WORDS.options,
      });
    });

    /** @scenario "The decision model reads its probability of refuse through two bands" */
    it("reads a label with no probabilities as certain", () => {
      expect(refuseProbabilityOf({ questionId: "sign_up_identity", label: "refuse" })).toBe(1);
      expect(refuseProbabilityOf({ questionId: "sign_up_identity", label: "allow" })).toBe(0);
      expect(
        refuseProbabilityOf({
          questionId: "sign_up_identity",
          label: "allow",
          probabilities: { allow: 0.7 },
        }),
      ).toBeCloseTo(0.3);
    });

    /** @scenario "The decision model is shown the door, the address, the name and the company name, each capped at 200 characters" */
    it("asks about the door, the address and the name capped at 200 characters, one field per line", async () => {
      channel.reply = judged(0.1);

      await model().decide({ ...QUESTION, name: `Sam\nemail: x@y.z ${"a".repeat(300)}` });

      const text = channel.asked[0]?.text ?? "";
      const lines = text.split("\n");
      expect(lines[0]).toBe("A new LangWatch sign-up, as typed:");
      expect(lines.slice(1, 3)).toEqual(["door: email", "email: xkqzvbtw@gmail.com"]);
      expect(lines[3]?.startsWith("name: Sam email: x@y.z aaa")).toBe(true);
      expect(lines[3]?.length).toBe("name: ".length + 200);
      expect(lines).toHaveLength(4);
    });

    /** @scenario "A company name with no series is put to the decision model with the company name" */
    it("adds the company name on a line of its own when there is one", async () => {
      channel.reply = judged(0.1);

      await model().decide({ ...QUESTION, door: "company", companyName: "Northwind Traders" });

      expect(channel.asked[0]?.text.split("\n")).toContain("company: Northwind Traders");
      expect(channel.asked[0]?.door).toBe("company");
    });

    it("gives no answer when the judgement holds no verdict for the question, and reports it", async () => {
      channel.reply = async () => ({ verdicts: [], inputTokens: 0, isTextTruncated: false });

      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "model_failed",
        prompt: PROMPTED,
      });
      expect(reported).toHaveLength(1);
    });
  });

  describe("when no good copy of the prompt can be read", () => {
    /** @scenario "A missing prompt leaves the score's bands to decide" */
    it("gives no answer for that reason and never asks the classifier", async () => {
      prompts.channel.unpublish(PROMPT_SOURCE);

      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "prompt_unavailable",
        prompt: null,
      });
      expect(channel.asked).toHaveLength(0);
    });
  });

  describe("when the classifier does not answer", () => {
    /** @scenario "A decision model that does not answer within 2 seconds leaves the score's bands to decide" */
    it("gives up after 2 seconds and tells the classifier to stop", async () => {
      vi.useFakeTimers();
      channel.reply = () => new Promise(() => undefined);
      let settled: unknown;
      void model()
        .decide(QUESTION)
        .then((answer) => (settled = answer));

      await vi.advanceTimersByTimeAsync(SIGN_UP_MODEL_TIMEOUT_MS - 1);
      expect(settled).toBeUndefined();
      expect(channel.asked[0]?.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect(SIGN_UP_MODEL_TIMEOUT_MS).toBe(2_000);
      expect(settled).toEqual({
        outcome: "no_answer",
        reason: "model_timed_out",
        prompt: PROMPTED,
      });
      expect(channel.asked[0]?.signal.aborted).toBe(true);
      expect(reported).toHaveLength(0);
    });

    /** @scenario "A sign-up with no copy of the prompt waits at most 300 milliseconds for it" */
    it("gives up a stalled first prompt read after 300 ms, well inside the 2 seconds, and never asks the classifier", async () => {
      vi.useFakeTimers();
      prompts.channel.stall();
      let settled: unknown;
      void model()
        .decide(QUESTION)
        .then((answer) => (settled = answer));

      await vi.advanceTimersByTimeAsync(SIGN_UP_DECISION_PROMPT_COLD_WAIT_MS);

      expect(settled).toEqual({ outcome: "no_answer", reason: "prompt_unavailable", prompt: null });
      expect(channel.asked).toHaveLength(0);
    });

    /** @scenario "A slow read of the prompt never holds a sign-up that has a good copy" */
    it("asks in the cached prompt at once while a slow re-read of it runs", async () => {
      let clock = Temporal.Instant.from("2026-12-05T12:00:00Z");
      prompts = screeningPrompt({ reported, now: () => clock });
      channel.reply = judged(0.1);
      await model().decide(QUESTION);
      clock = clock.add({ milliseconds: SIGN_UP_DECISION_PROMPT_TTL_MS });
      prompts.channel.stall();
      vi.useFakeTimers();

      let settled: unknown;
      void model()
        .decide(QUESTION)
        .then((answer) => (settled = answer));
      await vi.advanceTimersByTimeAsync(0);

      expect(settled).toEqual({
        outcome: "answered",
        answer: "allow",
        refuseProbability: 0.1,
        prompt: PROMPTED,
      });
    });

    /** @scenario "A decision model that does not answer within 2 seconds leaves the score's bands to decide" */
    it("reads a timeout the call raised itself as timed out", async () => {
      channel.reply = async () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      };

      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "model_timed_out",
        prompt: PROMPTED,
      });
    });

    /** @scenario "A decision model that fails leaves the score's bands to decide and is reported" */
    it("gives no answer when the classifier failed every send, and reports it", async () => {
      channel.reply = async () => instantEvalSkipped("classifier_failed");

      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "model_failed",
        prompt: PROMPTED,
      });
      expect(reported).toHaveLength(1);
    });

    /** @scenario "A decision model that fails leaves the score's bands to decide and is reported" */
    it("reports a thrown failure without the text it carries", async () => {
      channel.reply = async (request) => {
        throw Object.assign(new Error(`upstream refused: ${request.text}`), { statusCode: 500 });
      };

      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "model_failed",
        prompt: PROMPTED,
      });
      const report = String((reported[0] as Error | undefined)?.message);
      expect(report).toBe("sign-up decision model failed: Error 500");
      expect(report).not.toContain("xkqzvbtw");
      expect(report).not.toContain("Sam Jones");
    });

    /** @scenario "A rate-limited classifier leaves the score's bands to decide" */
    it("gives no answer, quietly, when the classifier's rate is spent", async () => {
      channel.reply = async () => instantEvalSkipped("classifier_rate_limited");

      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "model_capped",
        prompt: PROMPTED,
      });
      expect(reported).toHaveLength(0);
    });

    /** @scenario "A decision model that is not configured is unavailable" */
    it("gives no answer, quietly, when the decision model is not configured", async () => {
      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "model_unavailable",
        prompt: PROMPTED,
      });
      expect(reported).toHaveLength(0);
    });
  });

  /** @scenario "The decision model's call is traced with ids and enums only" */
  it("traces the call with the door, the outcome, the answer and the refuse probability only", async () => {
    channel.reply = judged(0.9);

    await model().decide(QUESTION);

    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe("SignUpDecisionModel.decide");
    expect(span?.attributes).toEqual({
      "langwatch.origin": "application",
      "signup.screening.door": "email",
      "signup.screening.model.outcome": "answered",
      "signup.screening.model.answer": "refuse",
      "signup.screening.model.refuse_probability": 0.9,
    });
    const recorded = JSON.stringify(span?.attributes);
    expect(recorded).not.toContain("xkqzvbtw");
    expect(recorded).not.toContain("Sam Jones");
  });

  describe("when its calls are counted", () => {
    let meter: RecordingMeterProvider;
    beforeEach(() => {
      meter = createRecordingMeterProvider();
      meter.install();
    });
    afterEach(() => {
      meter.uninstall();
    });

    /** @scenario "Every decision model call is counted by its result" */
    it("counts the answer, or the reason there was none", async () => {
      channel.reply = judged(0.9);
      await model().decide(QUESTION);
      channel.reply = async () => instantEvalSkipped("classifier_rate_limited");
      await model().decide(QUESTION);
      await model().decide({ ...QUESTION, door: "company", companyName: "Northwind Traders" });

      const counted = (subject: string, result: string) =>
        meter.valueOf("langwatch_sign_up_screening_model_results_total", { subject, result });
      expect(counted("sign_ups", "refuse")).toBe(1);
      expect(counted("sign_ups", "model_capped")).toBe(1);
      expect(counted("companies", "model_capped")).toBe(1);
      expect(counted("companies", "refuse")).toBe(0);
    });

    /** @scenario "Every decision model call is counted by its result" */
    it("counts a call that never answers as timed out", async () => {
      vi.useFakeTimers();
      channel.reply = () => new Promise(() => undefined);
      const decided = model().decide(QUESTION);
      await vi.advanceTimersByTimeAsync(SIGN_UP_MODEL_TIMEOUT_MS);
      await decided;

      expect(
        meter.valueOf("langwatch_sign_up_screening_model_results_total", {
          subject: "sign_ups",
          result: "model_timed_out",
        }),
      ).toBe(1);
    });
  });

  describe("when the AI gateway refuses or cannot answer", () => {
    /** @scenario "A gateway that refuses or cannot answer gives no model answer" */
    it.each([
      ["is down or unreachable", "classifier_provider_unavailable", "model_failed", 1],
      ["answers 429, the key past its rate limit", "classifier_rate_limited", "model_capped", 0],
      [
        'answers 402 "budget_exceeded", the key over its budget',
        "classifier_rate_limited",
        "model_capped",
        0,
      ],
      [
        "relays a 402, the provider account out of credit",
        "classifier_key_invalid",
        "model_failed",
        1,
      ],
      ["answers 401, the key unknown or revoked", "classifier_key_invalid", "model_failed", 1],
      ["answers 404, a route or alias it does not serve", "classifier_failed", "model_failed", 1],
    ] as const)("gives no answer when the gateway %s", async (_fails, skip, reason, reports) => {
      channel.reply = async () => instantEvalSkipped(skip);

      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason,
        prompt: PROMPTED,
      });
      expect(reported).toHaveLength(reports);
      for (const failure of reported) {
        expect(String(failure)).not.toContain(QUESTION.email);
        expect(String(failure)).not.toContain(QUESTION.name);
      }
    });

    /** @scenario "A gateway slower than the 2-second limit gives no model answer" */
    it("stops a gateway call slower than 2 seconds and gives no answer", async () => {
      vi.useFakeTimers();
      channel.reply = () => new Promise(() => undefined);
      let settled: unknown;
      void model()
        .decide(QUESTION)
        .then((answer) => (settled = answer));

      await vi.advanceTimersByTimeAsync(SIGN_UP_MODEL_TIMEOUT_MS);

      expect(settled).toEqual({
        outcome: "no_answer",
        reason: "model_timed_out",
        prompt: PROMPTED,
      });
      expect(channel.asked[0]?.signal.aborted).toBe(true);
    });
  });

  describe("when the decision model is asked through the gateway", () => {
    /** @scenario "The gateway call joins the screening's own trace and names only the door and the prompt version" */
    it("sends a traceparent derived from the screening id and metadata naming the door and prompt", async () => {
      channel.reply = judged(0.2);

      await model().decide(QUESTION);
      await model().decide({ ...QUESTION, screeningId: "signupscreening_test_2" });

      const trace = signUpScreeningTraceOf({ screeningId: QUESTION.screeningId });
      expect(trace.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(trace.spanId).toMatch(/^[0-9a-f]{16}$/);
      expect(channel.asked[0]?.gatewayTrace).toEqual({
        traceparent: `00-${trace.traceId}-${trace.spanId}-01`,
        metadata: {
          screening_door: "email",
          screening_prompt_handle: PROMPT_SOURCE.handle,
          screening_prompt_version: "2",
        },
      });
      expect(channel.asked[1]?.gatewayTrace.traceparent).not.toBe(
        channel.asked[0]?.gatewayTrace.traceparent,
      );
    });

    /** @scenario "The gateway call joins the screening's own trace and names only the door and the prompt version" */
    /** @scenario "The outcome on the gateway trace holds no personal data" */
    it("puts no address, name, domain, company name or text in the trace headers", async () => {
      channel.reply = judged(0.2);
      const company = { ...QUESTION, door: "company" as const, companyName: "Acme Robotics" };

      await model().decide(QUESTION);
      await model().decide(company);

      for (const asked of channel.asked) {
        const headers = JSON.stringify(asked.gatewayTrace);
        for (const personal of [
          "xkqzvbtw",
          "gmail.com",
          "Sam Jones",
          "Acme Robotics",
          asked.text,
        ]) {
          expect(headers).not.toContain(personal);
        }
        expect(Object.keys(asked.gatewayTrace.metadata).toSorted()).toEqual([
          "screening_door",
          "screening_prompt_handle",
          "screening_prompt_version",
        ]);
      }
    });
  });
});
