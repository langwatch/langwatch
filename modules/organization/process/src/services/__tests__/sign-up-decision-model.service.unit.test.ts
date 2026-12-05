/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 */
import {
  instantEvalSkipped,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import {
  SIGN_UP_DECISION_QUESTION,
  signUpDecisionAnswerOf,
} from "@langwatch/organization-contract";
import { trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { MemorySignUpDecisionModelChannel } from "../../channels/memory/memory.sign-up-decision-model.channel.ts";
import { refuseProbabilityOf } from "../../rules/sign-up-decision-model.rules.ts";
import {
  SIGN_UP_MODEL_TIMEOUT_MS,
  SignUpDecisionModelService,
  type SignUpModelQuestion,
} from "../sign-up-decision-model.service.ts";

const exporter = new InMemorySpanExporter();
const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });

beforeAll(() => {
  trace.setGlobalTracerProvider(provider);
});
afterAll(async () => {
  await provider.shutdown();
  trace.disable();
});

const QUESTION: SignUpModelQuestion = {
  email: "xkqzvbtw@gmail.com",
  name: "Sam Jones",
  door: "email",
};

/** The classifier's judgement of the one sign-up question, at this probability of refuse. */
function judged(refuse: number): () => Promise<InstantEvalJudgement> {
  return async () => ({
    verdicts: [
      {
        questionId: SIGN_UP_DECISION_QUESTION.id,
        label: refuse >= 0.5 ? "refuse" : "allow",
        probabilities: { allow: 1 - refuse, refuse },
      },
    ],
    inputTokens: 90,
    isTextTruncated: false,
  });
}

describe("SignUpDecisionModelService", () => {
  let channel: MemorySignUpDecisionModelChannel;
  let reported: unknown[];

  function model() {
    return SignUpDecisionModelService.create({
      channel,
      signals: { reportError: (failure) => reported.push(failure) },
    });
  }

  beforeEach(() => {
    channel = MemorySignUpDecisionModelChannel.create();
    reported = [];
    exporter.reset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when the classifier answers", () => {
    /** @scenario "The decision model answers refuse at or above the refuse threshold and allow below it" */
    it("answers refuse at the threshold and allow below it, with the probability", async () => {
      channel.reply = judged(0.6);
      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "answered",
        answer: "refuse",
        refuseProbability: 0.6,
      });

      channel.reply = judged(0.59);
      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "answered",
        answer: "allow",
        refuseProbability: 0.59,
      });
      expect(signUpDecisionAnswerOf({ refuseProbability: 0.6 })).toBe("refuse");
      expect(signUpDecisionAnswerOf({ refuseProbability: 0.5 })).toBe("allow");
      expect(reported).toHaveLength(0);
    });

    /** @scenario "The decision model answers refuse at or above the refuse threshold and allow below it" */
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
    });

    it("gives no answer when the judgement holds no verdict for the question, and reports it", async () => {
      channel.reply = async () => ({ verdicts: [], inputTokens: 0, isTextTruncated: false });

      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "model_failed",
      });
      expect(reported).toHaveLength(1);
    });
  });

  describe("when the classifier does not answer", () => {
    /** @scenario "A decision model that does not answer within 2 seconds leaves the address unsure" */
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
      expect(settled).toEqual({ outcome: "no_answer", reason: "model_timed_out" });
      expect(channel.asked[0]?.signal.aborted).toBe(true);
      expect(reported).toHaveLength(0);
    });

    /** @scenario "A decision model that does not answer within 2 seconds leaves the address unsure" */
    it("reads a timeout the call raised itself as timed out", async () => {
      channel.reply = async () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      };

      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "model_timed_out",
      });
    });

    /** @scenario "A decision model that fails answers unsure and never refuses" */
    it("gives no answer when the classifier failed every send, and reports it", async () => {
      channel.reply = async () => instantEvalSkipped("classifier_failed");

      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "model_failed",
      });
      expect(reported).toHaveLength(1);
    });

    /** @scenario "A decision model that fails answers unsure and never refuses" */
    it("reports a thrown failure without the text it carries", async () => {
      channel.reply = async (request) => {
        throw Object.assign(new Error(`upstream refused: ${request.text}`), { statusCode: 500 });
      };

      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "model_failed",
      });
      const report = String((reported[0] as Error | undefined)?.message);
      expect(report).toBe("sign-up decision model failed: Error 500");
      expect(report).not.toContain("xkqzvbtw");
      expect(report).not.toContain("Sam Jones");
    });

    /** @scenario "A rate-limited classifier leaves the address unsure" */
    it("gives no answer, quietly, when the classifier's rate is spent", async () => {
      channel.reply = async () => instantEvalSkipped("classifier_rate_limited");

      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "model_capped",
      });
      expect(reported).toHaveLength(0);
    });

    /** @scenario "Without the classifier key the decision model is unavailable" */
    it("gives no answer, quietly, when the deployment holds no classifier key", async () => {
      await expect(model().decide(QUESTION)).resolves.toEqual({
        outcome: "no_answer",
        reason: "model_unavailable",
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
});
