import type { PiiRedactionSpendPricedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { QueueStagingClosedError } from "@langwatch/group-queue";
import { afterEach, describe, expect, it, vi } from "vitest";

import { piiRedactionRequestIdKey } from "../../rules/pii-redaction-spend.rules.ts";
import { PiiRedactionSpendService } from "../pii-redaction-spend.service.ts";

const ORGANIZATION_ID = "org_1";
const PROJECT_ID = "project_1";
const NOW = 1_700_000_000_000;

/** The recorder takes no flag reader: a call is priced as its routing decided (ADR-201). */
function setup({
  dispatchFails = false,
  failingWrites = 0,
  stagingClosed = false,
  noKey = false,
  stalls = false,
}: {
  dispatchFails?: boolean;
  /** Every write hangs, never answering. */
  stalls?: boolean;
  /** How many writes fail before one goes through. */
  failingWrites?: number;
  stagingClosed?: boolean;
  noKey?: boolean;
} = {}) {
  const facts: PiiRedactionSpendPricedEventData[] = [];
  const attempts: PiiRedactionSpendPricedEventData[] = [];
  const waits: number[] = [];
  const errors: { fields: Record<string, unknown>; message: string }[] = [];
  const warnings: { fields: Record<string, unknown>; message: string }[] = [];
  let failuresLeft = failingWrites;
  const spend = PiiRedactionSpendService.create({
    requestIdKey: noKey ? undefined : piiRedactionRequestIdKey("test-key-pepper"),
    recordSpendPriced: async (fact) => {
      attempts.push(fact);
      if (stalls) return new Promise<void>(() => {});
      if (dispatchFails) throw new Error("queue unreachable");
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new Error("queue unreachable");
      }
      if (stagingClosed) {
        throw new QueueStagingClosedError({
          queueName: "{event-sourcing/jobs}",
          operation: "send",
        });
      }
      facts.push(fact);
    },
    log: {
      error: (fields, message) => errors.push({ fields, message }),
      warn: (fields, message) => warnings.push({ fields, message }),
    },
    now: () => NOW,
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  return { spend, facts, attempts, waits, errors, warnings };
}

const call = {
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
  texts: ["a".repeat(1_000)],
  recordKey: "trace-1:span-1",
  callDurationsMs: [1_000],
  priced: true,
};

describe("PiiRedactionSpendService", () => {
  describe("when it was built with no request-id key", () => {
    it("records nothing and logs the unbilled call at error", async () => {
      const { spend, facts, errors } = setup({ noKey: true });

      await expect(spend.record(call)).resolves.toEqual({ billed: false, mayLand: false });

      expect(facts).toEqual([]);
      expect(errors).toEqual([
        {
          fields: { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID, priceNanoUsd: 500_000 },
          message:
            "PII redaction model call not billed: no key pepper to derive its request id from",
        },
      ]);
    });
  });

  describe("when the model answers a priced batch of 1,000 characters", () => {
    /** @scenario "An answered batch is priced at the published rate per character" */
    it("records one priced fact at 500,000 nano dollars with our cost beside it", async () => {
      const { spend, facts } = setup();

      await expect(spend.record(call)).resolves.toEqual({ billed: true, mayLand: false });

      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        characters: 1_000,
        texts: 1,
        priceNanoUsd: 500_000,
        costNanoUsd: 93_534,
        rateVersion: "pii_redaction@500nano_per_char",
        occurredAt: NOW,
      });
    });
  });

  describe("when the model answers a batch routed as free", () => {
    /** @scenario "A free organization's call is recorded at a price of zero" */
    /** @scenario "The spend recorder prices a call as it was routed and reads no flag" */
    it("records the call at a price of zero and keeps our cost", async () => {
      const { spend, facts } = setup();

      await spend.record({ ...call, priced: false });

      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({ priceNanoUsd: 0, costNanoUsd: 93_534, characters: 1_000 });
    });
  });

  describe("when the priced fact cannot be dispatched", () => {
    /** @scenario "A priced fact that cannot be recorded never fails the redaction" */
    it("resolves and logs the organization, the project, the request id and the price", async () => {
      const { spend, errors, attempts } = setup({ dispatchFails: true });

      await expect(spend.record(call)).resolves.toEqual({ billed: false, mayLand: true });

      expect(attempts).toHaveLength(3);
      expect(errors).toHaveLength(1);
      expect(errors[0]?.fields).toEqual({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: expect.stringMatching(/^piiredaction_/),
        priceNanoUsd: 500_000,
        errorName: "Error",
      });
    });
  });

  describe("when the first write of a priced fact may have landed and later ones are refused", () => {
    /** @scenario "A priced fact that cannot be recorded never fails the redaction" */
    it("reports the call as one whose fact may still land", async () => {
      const { spend, attempts } = setup({ failingWrites: 1, stagingClosed: true });

      await expect(spend.record(call)).resolves.toEqual({ billed: false, mayLand: true });

      // A closed staging is final, so the second attempt is the last.
      expect(attempts).toHaveLength(2);
    });
  });

  describe("when the first write of a priced fact fails", () => {
    /** @scenario "A failed priced spend write is retried under the same request id" */
    it("writes it again after a short wait, the same fact under the same request id", async () => {
      const { spend, facts, attempts, waits, errors } = setup({ failingWrites: 2 });

      await spend.record(call);

      expect(attempts).toHaveLength(3);
      expect(new Set(attempts.map(({ requestId }) => requestId)).size).toBe(1);
      expect(attempts.every((attempt) => attempt === attempts[0])).toBe(true);
      expect(waits).toEqual([100, 200]);
      expect(facts).toEqual([attempts[0]]);
      expect(errors).toEqual([]);
    });
  });

  describe("when every write of a priced fact stalls", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario "A spend write that stalls is given up within a bound" */
    it("abandons each write after 500 ms, writes three times, then logs it as not billed", async () => {
      vi.useFakeTimers();
      const { spend, attempts, waits, errors } = setup({ stalls: true });
      let settled = false;

      const recording = spend.record(call).then((outcome) => {
        settled = true;
        return outcome;
      });
      await vi.advanceTimersByTimeAsync(1_499);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const outcome = await recording;

      expect(outcome).toEqual({ billed: false, mayLand: true });
      expect(attempts).toHaveLength(3);
      expect(new Set(attempts.map(({ requestId }) => requestId)).size).toBe(1);
      expect(waits).toEqual([100, 200]);
      expect(errors).toHaveLength(1);
      expect(errors[0]?.fields).toMatchObject({
        priceNanoUsd: 500_000,
        errorName: "SpendWriteDeadlineError",
      });
    });
  });

  describe("when a free call's spend write fails", () => {
    /** @scenario "A free call's spend write keeps today's handling" */
    it("writes it once, waits for nothing, and logs it as before", async () => {
      const { spend, attempts, waits, errors } = setup({ failingWrites: 1 });

      await spend.record({ ...call, priced: false });

      expect(attempts).toHaveLength(1);
      expect(waits).toEqual([]);
      expect(errors).toHaveLength(1);
      expect(errors[0]?.fields).toMatchObject({ priceNanoUsd: 0, errorName: "Error" });
    });
  });

  describe("when shutdown closed queue staging before a free call's fact was sent", () => {
    /** @scenario "A free call's fact refused at shutdown is a warning, not an error" */
    it("warns with the request id, and logs no error since nothing billable was lost", async () => {
      const { spend, errors, warnings } = setup({ stagingClosed: true });

      await expect(spend.record({ ...call, priced: false })).resolves.toEqual({
        billed: false,
        mayLand: false,
      });

      expect(errors).toEqual([]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.fields).toEqual({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: expect.stringMatching(/^piiredaction_/),
        priceNanoUsd: 0,
      });
    });
  });

  describe("when shutdown closed queue staging before a priced call's fact was sent", () => {
    /** @scenario "A priced call's fact refused at shutdown stays an error" */
    it("still logs the unbilled call at error, since nothing retries it on every path", async () => {
      const { spend, errors, warnings, attempts } = setup({ stagingClosed: true });

      await expect(spend.record(call)).resolves.toEqual({ billed: false, mayLand: false });

      // A closed staging refuses every further write too, so it is not written again.
      expect(attempts).toHaveLength(1);
      expect(warnings).toEqual([]);
      expect(errors).toHaveLength(1);
      expect(errors[0]?.fields).toMatchObject({
        priceNanoUsd: 500_000,
        errorName: "QueueStagingClosedError",
      });
    });
  });
});
