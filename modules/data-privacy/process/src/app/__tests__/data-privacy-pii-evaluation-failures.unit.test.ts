/**
 * @vitest-environment node
 * An evaluator's text the PII model does not answer: failed by reason, not billed, not Presidio.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { describe, expect, it, vi } from "vitest";

import { dataPrivacyOverMemory } from "../../__tests__/testing.ts";

/** 40 characters, holding one email address. */
const TEXT = "Reach me at ana@example.com any weekday.";

const CHECK = {
  projectId: "project-1",
  text: TEXT,
  entities: ["email_address", "phone_number"],
  minThreshold: 0.5,
} as const;

describe("given an evaluator text checked on the PII model", () => {
  describe("when the model does not answer", () => {
    /** @scenario "A model failure ends the check in error and is not billed" */
    it("answers failed after one retry, records nothing and never calls Presidio", async () => {
      const org = await dataPrivacyOverMemory({ failures: ["refused", "refused"] });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({ kind: "failed", reason: "error" });
      expect(org.modelCalls()).toHaveLength(2);
      expect(org.presidioCalls()).toEqual([]);
      expect(await org.priced()).toEqual([]);
    });

    /** @scenario "A timeout opens the breaker, so the next check fails without a call" */
    it("fails the next check without a call after the model timed out on its retry too", async () => {
      const org = await dataPrivacyOverMemory({ failures: ["aborted", "aborted"] });

      const first = await org.app.evaluatePiiOnModel(CHECK);
      const next = await org.app.evaluatePiiOnModel(CHECK);

      expect(first).toEqual({ kind: "failed", reason: "timeout" });
      expect(next).toEqual({ kind: "failed", reason: "breaker_open" });
      expect(org.modelCalls()).toHaveLength(2);
      expect(org.presidioCalls()).toEqual([]);
    });

    /** @scenario "A model call that fails is tried once more before the check fails" */
    it.each(["refused", "aborted", "throttled"] as const)(
      "answers from the retry after one %s call, priced once and logged as retried",
      async (failure) => {
        const org = await dataPrivacyOverMemory({ failures: [failure] });

        const answer = await org.app.evaluatePiiOnModel(CHECK);
        const next = await org.app.evaluatePiiOnModel(CHECK);

        expect(answer.kind).toBe("answered");
        expect(next.kind).toBe("answered");
        expect(org.modelCalls()).toHaveLength(3);
        expect(await org.priced()).toHaveLength(2);
      },
    );

    /** @scenario "A throttled check is tried once more at once and leaves the breaker alone" */
    it("makes two calls with no wait for a throttled check, and calls the model for the next", async () => {
      const org = await dataPrivacyOverMemory({ failures: ["throttled", "throttled"] });
      const waits = vi.spyOn(globalThis, "setTimeout");

      const throttled = await org.app.evaluatePiiOnModel(CHECK);
      const longestWaitMs = Math.max(
        0,
        ...waits.mock.calls.map(([, ms]) => ms ?? 0).filter((ms) => ms < 50_000),
      );
      waits.mockRestore();
      const calls = org.modelCalls().length;
      const next = await org.app.evaluatePiiOnModel(CHECK);

      expect(throttled).toEqual({ kind: "failed", reason: "throttled" });
      expect(longestWaitMs).toBe(0);
      expect(calls).toBe(2);
      expect(next.kind).toBe("answered");
      expect(org.presidioCalls()).toEqual([]);
    });

    /** @scenario "A check past the caller's deadline fails as a timeout and leaves the breaker alone" */
    it("fails a check past the caller's deadline as a timeout and keeps calling the model", async () => {
      const cancelled = new AbortController();
      const org = await dataPrivacyOverMemory({
        failures: ["aborted"],
        onModelCall: () => cancelled.abort(),
      });

      const first = await org.app.evaluatePiiOnModel({ ...CHECK, signal: cancelled.signal });
      const next = await org.app.evaluatePiiOnModel(CHECK);

      expect(first).toEqual({ kind: "failed", reason: "timeout" });
      expect(next.kind).toBe("answered");
      expect(org.modelCalls()).toHaveLength(2);
    });

    /** @scenario "A check past the caller's deadline fails as a timeout and leaves the breaker alone" */
    it("fails as a timeout, unbilled, when the model answers after the caller's deadline", async () => {
      const cancelled = new AbortController();
      const org = await dataPrivacyOverMemory({ onModelCall: () => cancelled.abort() });

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, signal: cancelled.signal });

      expect(answer).toEqual({ kind: "failed", reason: "timeout" });
      expect(org.modelCalls()).toHaveLength(1);
      expect(await org.priced()).toEqual([]);
    });

    /** @scenario "A probe the model answers after the caller's deadline closes the breaker" */
    it("closes the breaker a timeout opened when the model answers its retry too late", async () => {
      const cancelled = new AbortController();
      let calls = 0;
      const org = await dataPrivacyOverMemory({
        failures: ["aborted"],
        onModelCall: () => {
          calls += 1;
          if (calls === 2) cancelled.abort();
        },
      });

      const late = await org.app.evaluatePiiOnModel({ ...CHECK, signal: cancelled.signal });
      const pricedLate = await org.priced();
      // Together: a breaker still open would let one of them probe and refuse the other.
      const next = await Promise.all([
        org.app.evaluatePiiOnModel(CHECK),
        org.app.evaluatePiiOnModel(CHECK),
      ]);

      expect(late).toEqual({ kind: "failed", reason: "timeout" });
      expect(pricedLate).toEqual([]);
      expect(next.map(({ kind }) => kind)).toEqual(["answered", "answered"]);
      expect(org.modelCalls()).toHaveLength(4);
    });

    /** @scenario "A check whose retry the caller's deadline ends fails as a timeout" */
    it("fails as a timeout when the caller's deadline ends the retry of a refused call", async () => {
      const cancelled = new AbortController();
      let calls = 0;
      const org = await dataPrivacyOverMemory({
        failures: ["refused", "aborted"],
        onModelCall: () => {
          calls += 1;
          if (calls === 2) cancelled.abort();
        },
      });

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, signal: cancelled.signal });

      expect(answer).toEqual({ kind: "failed", reason: "timeout" });
      expect(org.modelCalls()).toHaveLength(2);
    });

    /** @scenario "A check whose retry the caller's deadline ends fails as a timeout" */
    it.each(Array.from({ length: 8 }, (_, step) => step))(
      "fails as a timeout when the deadline passes %i steps after the refused call started",
      async (steps) => {
        const cancelled = new AbortController();
        const passDeadline = async () => {
          for (let step = 0; step < steps; step++) await Promise.resolve();
          cancelled.abort();
        };
        const org = await dataPrivacyOverMemory({
          failures: ["refused", "refused"],
          onModelCall: () => void passDeadline(),
        });

        const answer = await org.app.evaluatePiiOnModel({ ...CHECK, signal: cancelled.signal });

        expect(answer).toEqual({ kind: "failed", reason: "timeout" });
      },
    );

    /** @scenario "A check already past its deadline never reaches the model or the breaker" */
    it.each([
      ["a short text", TEXT],
      ["a split text", "lorem ipsum ".repeat(1_000)],
    ])(
      "fails %s as a timeout without a call when its deadline already passed",
      async (_what, text) => {
        const org = await dataPrivacyOverMemory();

        const first = await org.app.evaluatePiiOnModel({
          ...CHECK,
          text,
          signal: AbortSignal.abort(),
        });

        expect(first).toEqual({ kind: "failed", reason: "timeout" });
        expect(org.modelCalls()).toEqual([]);
        const next = await org.app.evaluatePiiOnModel({ ...CHECK, text });
        expect(next.kind).toBe("answered");
      },
    );

    /** @scenario "A caller who stops while the organization's plan is read is answered at once" */
    it("fails as a timeout without waiting for routing when the caller stops during it", async () => {
      let answerPlan = () => undefined as void;
      const held = new Promise<void>((done) => (answerPlan = done));
      let planReadsStarted = 0;
      const planRead = () => {
        planReadsStarted += 1;
        return held;
      };
      const cancelled = new AbortController();
      const org = await dataPrivacyOverMemory({ planRead });

      const checking = org.app.evaluatePiiOnModel({ ...CHECK, signal: cancelled.signal });
      await vi.waitFor(() => expect(planReadsStarted).toBe(1));
      cancelled.abort();
      const answer = await checking;
      answerPlan();

      expect(answer).toEqual({ kind: "failed", reason: "timeout" });
      expect(org.modelCalls()).toEqual([]);
      expect((await org.app.evaluatePiiOnModel(CHECK)).kind).toBe("answered");
    });

    it("answers failed when the model sends no list of findings, retry included", async () => {
      const org = await dataPrivacyOverMemory({ failures: ["unlisted", "unlisted"] });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({ kind: "failed", reason: "error" });
      expect(await org.priced()).toEqual([]);
    });

    /** @scenario "A deployment without the model fails the check" */
    it("answers failed as not configured when the deployment names no model", async () => {
      const org = await dataPrivacyOverMemory({ modelConfigured: false });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({ kind: "failed", reason: "not_configured" });
      expect(org.presidioCalls()).toEqual([]);
    });
  });
});
