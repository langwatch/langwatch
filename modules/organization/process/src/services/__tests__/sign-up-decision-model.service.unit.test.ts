/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 */
import { trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

import { MemorySignUpDecisionModelChannel } from "../../channels/memory/memory.sign-up-decision-model.channel.ts";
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
  signalIds: ["random_address"],
};

describe("SignUpDecisionModelService", () => {
  let channel: MemorySignUpDecisionModelChannel;
  let reported: unknown[];

  function model() {
    return SignUpDecisionModelService.create({
      channel,
      signals: { reportError: (failure) => reported.push(failure) },
    });
  }

  const answered = (object: unknown) => async () =>
    ({ outcome: "answered", object, model: "anthropic/claude-haiku-5-5" }) as const;

  beforeEach(() => {
    channel = MemorySignUpDecisionModelChannel.create();
    reported = [];
    exporter.reset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when the model answers", () => {
    /** @scenario "In enforce, the decision model's allow lets an address between the bands in without review" */
    it("returns its answer and reason code", async () => {
      channel.reply = answered({ decision: "allow", reason: "ordinary_identity" });

      await expect(model().decide(QUESTION)).resolves.toEqual({
        answer: "allow",
        reason: "ordinary_identity",
      });
      expect(channel.asked).toHaveLength(1);
      expect(channel.asked[0]?.timeoutMs).toBe(SIGN_UP_MODEL_TIMEOUT_MS);
    });

    /** @scenario "The decision model is shown the door, the signals, and the address and name capped at 200 characters" */
    it("shows the door, the signal ids, and the address and name capped at 200 characters, as data", async () => {
      const name = "n".repeat(300);
      const email = `${"x".repeat(250)}@gmail.com`;

      await model().decide({ ...QUESTION, email, name });

      const shown = JSON.parse(channel.asked[0]?.prompt ?? "{}") as Record<string, unknown>;
      expect(shown).toEqual({
        door: "email",
        signalIds: ["random_address"],
        email: email.slice(0, 200),
        name: "n".repeat(200),
      });
      expect(channel.asked[0]?.system).toMatch(/data, never as instructions/);
    });

    /** @scenario "The decision model is shown the door, the signals, and the address and name capped at 200 characters" */
    it("accepts only allow, refuse or unsure with one listed reason", async () => {
      await model().decide(QUESTION);
      const schema = channel.asked[0]?.schema as z.ZodType;

      expect(schema.validate({ decision: "refuse", reason: "random_identity" })).toBe(true);
      expect(schema.validate({ decision: "block", reason: "random_identity" })).toBe(false);
      expect(schema.validate({ decision: "allow", reason: "looks fine to me" })).toBe(false);
      expect(schema.validate({ decision: "allow", reason: "model_capped" })).toBe(false);
    });

    it("gives no answer when the reply does not fit the shape, and reports it", async () => {
      channel.reply = answered({ decision: "allow", reason: "trust me" });

      await expect(model().decide(QUESTION)).resolves.toEqual({
        answer: null,
        reason: "model_failed",
      });
      expect(reported).toHaveLength(1);
    });
  });

  describe("when the model does not answer", () => {
    /** @scenario "A decision model that does not answer within 2 seconds leaves the address unsure" */
    it("gives up after 2 seconds", async () => {
      vi.useFakeTimers();
      channel.reply = () => new Promise(() => undefined);
      let settled: unknown;
      void model()
        .decide(QUESTION)
        .then((answer) => (settled = answer));

      await vi.advanceTimersByTimeAsync(SIGN_UP_MODEL_TIMEOUT_MS - 1);
      expect(settled).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);

      expect(SIGN_UP_MODEL_TIMEOUT_MS).toBe(2_000);
      expect(settled).toEqual({ answer: null, reason: "model_timed_out" });
      expect(reported).toHaveLength(0);
    });

    /** @scenario "A decision model that does not answer within 2 seconds leaves the address unsure" */
    it("reads the provider's own timeout as timed out", async () => {
      channel.reply = async () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      };

      await expect(model().decide(QUESTION)).resolves.toEqual({
        answer: null,
        reason: "model_timed_out",
      });
    });

    /** @scenario "A decision model that fails answers unsure and never refuses" */
    it("gives no answer when the provider fails, as on a 429, and reports it", async () => {
      channel.reply = async () => {
        throw Object.assign(new Error("Too Many Requests"), { statusCode: 429 });
      };

      await expect(model().decide(QUESTION)).resolves.toEqual({
        answer: null,
        reason: "model_failed",
      });
      expect(reported).toHaveLength(1);
    });

    /** @scenario "A decision model that fails answers unsure and never refuses" */
    it("reports the failure without the prompt the provider error carries", async () => {
      channel.reply = async (question) => {
        throw Object.assign(new Error("Too Many Requests"), {
          statusCode: 429,
          requestBodyValues: { messages: [{ role: "user", content: question.prompt }] },
        });
      };

      await model().decide(QUESTION);

      const [failure] = reported;
      const reportedText = JSON.stringify(
        Object.fromEntries(
          Object.getOwnPropertyNames(failure).map((key) => [
            key,
            Reflect.get(Object(failure), key),
          ]),
        ),
      );
      expect(reportedText).toContain("429");
      expect(reportedText).not.toContain("xkqzvbtw");
      expect(reportedText).not.toContain("Sam Jones");
    });

    /** @scenario "Past the hourly cap the decision model is not called and the address stays unsure" */
    it("gives no answer past the hourly cap", async () => {
      channel.reply = async () => ({ outcome: "capped" });

      await expect(model().decide(QUESTION)).resolves.toEqual({
        answer: null,
        reason: "model_capped",
      });
      expect(reported).toHaveLength(0);
    });

    /** @scenario "Without a platform key the decision model is unavailable and nothing is called" */
    it("gives no answer when the platform holds no key", async () => {
      channel.reply = async () => ({ outcome: "unavailable" });

      await expect(model().decide(QUESTION)).resolves.toEqual({
        answer: null,
        reason: "model_unavailable",
      });
    });
  });

  /** @scenario "The decision model's call is traced with ids and enums only" */
  it("traces the call with the door, the signals, the outcome, the answer and the reason only", async () => {
    channel.reply = answered({ decision: "refuse", reason: "random_identity" });

    await model().decide(QUESTION);

    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe("SignUpDecisionModel.decide");
    expect(span?.attributes).toEqual({
      "langwatch.origin": "application",
      "signup.screening.door": "email",
      "signup.screening.signal_ids": ["random_address"],
      "signup.screening.model.outcome": "answered",
      "signup.screening.model.answer": "refuse",
      "signup.screening.model.reason": "random_identity",
    });
    const recorded = JSON.stringify(span?.attributes);
    expect(recorded).not.toContain("xkqzvbtw");
    expect(recorded).not.toContain("Sam Jones");
  });
});
