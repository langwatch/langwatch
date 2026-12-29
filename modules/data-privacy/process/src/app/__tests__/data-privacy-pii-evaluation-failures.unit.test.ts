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

    /** @scenario "Three timeouts in a row open the breaker, so the next check fails without a call" */
    it("fails the next check without a call after three timeouts in a row and the probe's", async () => {
      const org = await dataPrivacyOverMemory({
        failures: Array.from({ length: 4 }, () => "aborted" as const),
      });

      // The first two are not retried; the third opens the breaker and its retry probes it.
      const timedOut = [
        await org.app.evaluatePiiOnModel(CHECK),
        await org.app.evaluatePiiOnModel(CHECK),
        await org.app.evaluatePiiOnModel(CHECK),
      ];
      const next = await org.app.evaluatePiiOnModel(CHECK);

      expect(timedOut).toEqual(timedOut.map(() => ({ kind: "failed", reason: "timeout" })));
      expect(next).toEqual({ kind: "failed", reason: "breaker_open" });
      expect(org.modelCalls()).toHaveLength(4);
      expect(org.presidioCalls()).toEqual([]);
    });

    /** @scenario "A model call that fails is tried once more before the check fails" */
    it.each([
      { failure: "refused", earlier: 0 },
      // Only the third timeout in a row is retried, as the probe of the cool-down it opened.
      { failure: "aborted", earlier: 2 },
    ] as const)(
      "answers from the retry after a $failure call, priced once and logged as retried",
      async ({ failure, earlier }) => {
        const org = await dataPrivacyOverMemory({
          failures: Array.from({ length: earlier + 1 }, () => failure),
        });
        for (let check = 0; check < earlier; check++) {
          await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({
            reason: "timeout",
          });
        }

        const answer = await org.app.evaluatePiiOnModel(CHECK);
        // Another text: the same one would be answered from the first one's answer (ADR-213 v3).
        const next = await org.app.evaluatePiiOnModel({ ...CHECK, text: `${CHECK.text} again` });

        expect(answer.kind).toBe("answered");
        expect(next.kind).toBe("answered");
        expect(org.modelCalls()).toHaveLength(earlier + 3);
        expect(await org.priced()).toHaveLength(2);
      },
    );

    /** @scenario "A throttled check waits for room and is sent again until the model answers" */
    it("answers a throttled check once the model has room, priced once", async () => {
      const org = await dataPrivacyOverMemory({ failures: ["throttled", "throttled"] });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer.kind).toBe("answered");
      expect(org.modelCalls()).toHaveLength(3);
      expect(await org.priced()).toHaveLength(1);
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
        failures: ["aborted", "aborted", "aborted"],
        onModelCall: () => {
          calls += 1;
          // The retry of the third timeout in a row, which opened the breaker.
          if (calls === 4) cancelled.abort();
        },
      });
      await org.app.evaluatePiiOnModel(CHECK);
      await org.app.evaluatePiiOnModel(CHECK);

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
      expect(org.modelCalls()).toHaveLength(6);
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
    it.each([
      { where: "on Cloud" },
      { where: "self-hosted with the licence", selfHosted: true },
      { where: "self-hosted without a licence", selfHosted: true, paid: false },
    ])("answers failed as not configured when no model is named, $where", async (given) => {
      const { where: _, ...organization } = given;
      const org = await dataPrivacyOverMemory({ ...organization, modelConfigured: false });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({ kind: "failed", reason: "not_configured" });
      expect(org.presidioCalls()).toEqual([]);
    });
  });
});
