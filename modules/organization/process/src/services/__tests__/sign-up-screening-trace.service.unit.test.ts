/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The screening's outcome on its gateway trace, in the screening prompt project (ADR-223).
 */
import type { SignUpScreenedEventData } from "@langwatch/organization-contract";
import type { RecordSpanCommandData } from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { MemorySignUpScreeningTraceChannel } from "../../channels/memory/memory.sign-up-screening-trace.channel.ts";
import { signUpScreeningTraceOf } from "../../rules/sign-up-screening-trace.rules.ts";
import { SignUpScreeningTraceService } from "../sign-up-screening-trace.service.ts";
import { PROMPT_SOURCE } from "./support/sign-up-decision-prompt.ts";
import { screeningWorld } from "./support/sign-up-screening-world.ts";

const PROJECT = "project_screening";
const SCREENED_AT = Date.UTC(2026, 11, 4, 12, 0, 0);
const RECORDED_AT = SCREENED_AT + 640;

const ANSWERED: SignUpScreenedEventData = {
  screeningId: "signupscreening_1",
  door: "email",
  decision: "unsure",
  decidedBy: "model",
  signalIds: ["random_address"],
  underReview: true,
  occurredAt: SCREENED_AT,
  modelAnswer: "unsure",
  modelRefuseProbability: 0.55,
  promptHandle: "screening/account-question",
  promptVersion: 3,
};

/** The span's attributes as a plain map, each OTLP value read back to its own type. */
function attributesOf(recorded: RecordSpanCommandData | undefined): Record<string, unknown> {
  return Object.fromEntries(
    (recorded?.span.attributes ?? []).map(({ key, value }) => [
      key,
      value.stringValue ?? value.doubleValue ?? value.intValue ?? value.boolValue,
    ]),
  );
}

describe("SignUpScreeningTraceService", () => {
  let channel: MemorySignUpScreeningTraceChannel;
  const service = (projectId: string | undefined = PROJECT) =>
    SignUpScreeningTraceService.create({ channel, projectId });

  beforeEach(() => {
    channel = MemorySignUpScreeningTraceChannel.create();
  });

  describe("when a screening asked the model through the gateway", () => {
    /** @scenario "The screening's outcome is recorded on its gateway trace in the screening prompt project" */
    it("records one span in the screening project, as the parent of the gateway's span", async () => {
      await service().recordOutcome({ fact: ANSWERED, recordedAt: RECORDED_AT });

      const trace = signUpScreeningTraceOf({ screeningId: ANSWERED.screeningId });
      expect(channel.recorded).toHaveLength(1);
      const [recorded] = channel.recorded;
      expect(recorded?.tenantId).toBe(PROJECT);
      expect(recorded?.span).toMatchObject({
        traceId: trace.traceId,
        spanId: trace.spanId,
        parentSpanId: null,
        startTimeUnixNano: `${SCREENED_AT}000000`,
        endTimeUnixNano: `${RECORDED_AT}000000`,
      });
    });

    /** @scenario "The screening's outcome is recorded on its gateway trace in the screening prompt project" */
    it("holds the verdict, the deciding layer, the model's answer and probability, and the prompt", async () => {
      await service().recordOutcome({ fact: ANSWERED, recordedAt: RECORDED_AT });

      expect(attributesOf(channel.recorded[0])).toEqual({
        "langwatch.span.type": "workflow",
        "langwatch.metadata.screening_door": "email",
        "langwatch.metadata.screening_verdict": "unsure",
        "langwatch.metadata.screening_decided_by": "model",
        "langwatch.metadata.screening_model_answer": "unsure",
        "langwatch.metadata.screening_refuse_probability": 0.55,
        "langwatch.metadata.screening_prompt_handle": "screening/account-question",
        "langwatch.metadata.screening_prompt_version": "3",
      });
    });

    /** @scenario "The screening's outcome is recorded on its gateway trace in the screening prompt project" */
    it("holds the no-answer reason in place of the answer and the probability", async () => {
      const { modelAnswer: _a, modelRefuseProbability: _p, ...asked } = ANSWERED;

      await service().recordOutcome({
        fact: { ...asked, decidedBy: "score", modelReason: "model_capped" },
        recordedAt: RECORDED_AT,
      });

      const attributes = attributesOf(channel.recorded[0]);
      expect(channel.recorded[0]?.span.status).toEqual({ code: 1, message: "model_capped" });
      expect(attributes["langwatch.metadata.screening_no_answer_reason"]).toBe("model_capped");
      expect(attributes["langwatch.metadata.screening_decided_by"]).toBe("score");
      expect(attributes).not.toHaveProperty("langwatch.metadata.screening_model_answer");
      expect(attributes).not.toHaveProperty("langwatch.metadata.screening_refuse_probability");
    });

    /** @scenario "The screening's outcome is recorded on its gateway trace in the screening prompt project" */
    /** @scenario "A screening that never asked the decision model records no outcome span" */
    it("marks a failed or timed-out call as an error on the span, sent or not", async () => {
      const { modelAnswer: _a, modelRefuseProbability: _p, ...asked } = ANSWERED;

      for (const modelReason of ["model_failed", "model_timed_out"] as const) {
        await service().recordOutcome({
          fact: { ...asked, decidedBy: "score", modelReason },
          recordedAt: RECORDED_AT,
        });
      }

      expect(channel.recorded.map((recorded) => recorded.span.status)).toEqual([
        { code: 2, message: "model_failed" },
        { code: 2, message: "model_timed_out" },
      ]);
    });

    // Same ids and body: trace's ingress keys a span by project, trace and span id: one span.
    /** @scenario "The screening's outcome is recorded on its gateway trace in the screening prompt project" */
    it("records the same span when the same fact is delivered twice", async () => {
      await service().recordOutcome({ fact: ANSWERED, recordedAt: RECORDED_AT });
      await service().recordOutcome({ fact: ANSWERED, recordedAt: RECORDED_AT });

      expect(channel.recorded[1]).toEqual(channel.recorded[0]);
    });
  });

  describe("when a screening never asked the decision model", () => {
    /** @scenario "A screening that never asked the decision model records no outcome span" */
    it.each([
      ["a hard rule decided", { decision: "refuse", decidedBy: "hard_rule" }],
      ["the model is off", { decision: "unsure", decidedBy: "score" }],
      [
        "no gateway key is set",
        { decidedBy: "score", modelReason: "model_unavailable", promptVersion: 3 },
      ],
      ["the prompt could not be read", { decidedBy: "score", modelReason: "prompt_unavailable" }],
    ] as const)("records no span when %s", async (_case, outcome) => {
      const {
        modelAnswer: _a,
        modelRefuseProbability: _p,
        promptHandle: _h,
        promptVersion: _v,
        ...base
      } = ANSWERED;

      await service().recordOutcome({ fact: { ...base, ...outcome }, recordedAt: RECORDED_AT });

      expect(channel.recorded).toEqual([]);
    });

    /** @scenario "A screening that never asked the decision model records no outcome span" */
    it("records no span on a deployment with no screening prompt project", async () => {
      const unset = SignUpScreeningTraceService.create({ channel, projectId: undefined });

      await unset.recordOutcome({ fact: ANSWERED, recordedAt: RECORDED_AT });

      expect(channel.recorded).toEqual([]);
    });
  });

  describe("when a real sign-up and its company are screened", () => {
    /** @scenario "The gateway call joins the screening's own trace and names only the door and the prompt version" */
    it("sends the gateway the trace of the screening id its screened fact carries", async () => {
      const w = screeningWorld();
      w.answers(0.55);
      await w
        .screening({ modelMode: "enforce" })
        .screen({ door: "email", email: "xkqzvbtw@gmail.com" });
      await w.screening({ modelMode: "enforce" }).screenCompany({
        userId: "user_sam",
        companyName: "Acme Robotics",
      });

      expect(w.channel.asked).toHaveLength(2);
      expect(w.sent).toHaveLength(2);
      w.channel.asked.forEach((asked, i) => {
        const fact = w.sent[i];
        if (!fact) throw new Error(`no screened fact for call ${i}`);
        const { traceId, spanId } = signUpScreeningTraceOf({ screeningId: fact.screeningId });
        expect(asked.gatewayTrace.traceparent).toBe(`00-${traceId}-${spanId}-01`);
      });
    });

    /** @scenario "The outcome on the gateway trace holds no personal data" */
    it("puts no address, name, domain, company name or text on the trace or its headers", async () => {
      const w = screeningWorld();
      w.answers(0.55);
      await w.screening({ modelMode: "enforce" }).screen({
        door: "social",
        email: "sam.jones@acme.io",
        name: "Sam Jones",
        providerFacts: { googleHostedDomain: "acme.io" },
      });
      await w.screening({ modelMode: "enforce" }).screenCompany({
        userId: "user_sam",
        companyName: "Acme Robotics",
      });

      for (const fact of w.sent) {
        await service().recordOutcome({ fact, recordedAt: RECORDED_AT });
      }

      expect(w.channel.asked).toHaveLength(2);
      expect(channel.recorded).toHaveLength(2);
      const sent = JSON.stringify({
        spans: channel.recorded,
        headers: w.channel.asked.map((asked) => asked.gatewayTrace),
      });
      const texts = w.channel.asked.map((asked) => asked.text);
      for (const personal of ["sam.jones", "acme.io", "Sam Jones", "Acme Robotics", ...texts]) {
        expect(sent).not.toContain(personal);
      }
      expect(sent).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
      expect(attributesOf(channel.recorded[0])["langwatch.metadata.screening_prompt_handle"]).toBe(
        PROMPT_SOURCE.handle,
      );
    });
  });
});
