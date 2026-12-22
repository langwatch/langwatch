/**
 * When LangWatch stops paying for an organization's PII model, and the monthly price an admin is
 * shown. Spec: modules/data-privacy/specs/pii-model-financing.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryPiiRedactionOutcomeRepository } from "../../repositories/memory/memory.pii-redaction-outcome.repository.ts";
import { PII_REDACTION_MODEL_FREE_FLAG } from "../../rules/pii-redaction-model.rules.ts";
import { financingOverMemory, freeCalls } from "./pii-model-financing.fixture.ts";

const ACME = "organization-acme";
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;
const DECEMBER_30 = Date.UTC(2026, 11, 30);
const JANUARY_1 = Date.UTC(2027, 0, 1);
const USD = 1_000_000_000;

const freeListed = createApiFixture<FeatureFlagApi>({
  isEnabled: async (key) => key === PII_REDACTION_MODEL_FREE_FLAG,
});

async function financedOrganization({
  days,
  now,
  sendNotice,
}: {
  days: { day: number; characters?: number; costUsd?: number }[];
  now: number;
  sendNotice?: () => Promise<boolean>;
}) {
  const clock = { now };
  const usage = MemoryPiiRedactionOutcomeRepository.create();
  await usage.addTallies(
    days.map(({ day, characters = 0, costUsd = 0 }) =>
      freeCalls({ organizationId: ACME, day, characters, costNanoUsd: costUsd * USD }),
    ),
  );
  const { financing, notices } = financingOverMemory({
    featureFlags: freeListed,
    usage,
    sendNotice,
    now: () => clock.now,
  });
  const stateIn = async (ms: number) => {
    clock.now += ms;
    return (await financing.stateOf({ organizationId: ACME })).state;
  };
  return { financing, notices, stateIn };
}

describe("given a financed organization past the cap", () => {
  describe("when the notice fails to send, then sends", () => {
    /** @scenario "A notice that was not sent is tried again and never fails a trace" */
    it("keeps answering capped and asks again until it is sent, then no more", async () => {
      const answers = [
        async () => {
          throw new Error("billing unreachable");
        },
        async () => false,
        async () => true,
      ];
      const { notices, stateIn } = await financedOrganization({
        days: [{ day: DECEMBER_30, costUsd: 31 }],
        now: DECEMBER_30 + DAY_MS / 2,
        sendNotice: () => (answers.shift() ?? (async () => true))(),
      });

      const states = [];
      for (let read = 0; read < 5; read++) states.push(await stateIn(MINUTE_MS));

      expect(states).toEqual(["capped", "capped", "capped", "capped", "capped"]);
      expect(notices).toHaveLength(3);
    });
  });

  describe("when the next month starts", () => {
    /** @scenario "The cap starts again each month" */
    it("pays again from the first of the month", async () => {
      const { stateIn } = await financedOrganization({
        days: [{ day: DECEMBER_30, costUsd: 31 }],
        now: JANUARY_1 - MINUTE_MS,
      });

      await expect(stateIn(0)).resolves.toBe("capped");
      await expect(stateIn(MINUTE_MS)).resolves.toBe("financed");
    });
  });

  it("still pays at exactly the cap", async () => {
    const { stateIn } = await financedOrganization({
      days: [{ day: DECEMBER_30, costUsd: 30 }],
      now: DECEMBER_30 + MINUTE_MS,
    });

    await expect(stateIn(0)).resolves.toBe("financed");
  });
});

describe("given the monthly price an admin is shown", () => {
  /** @scenario "A history shorter than 30 days is scaled up to a month" */
  it("scales three days of use up to thirty, and has no figure without use", async () => {
    const threeDays = await financedOrganization({
      days: [
        { day: DECEMBER_30 - 2 * DAY_MS, characters: 400_000 },
        { day: DECEMBER_30 - DAY_MS, characters: 600_000 },
      ],
      now: DECEMBER_30 + DAY_MS,
    });
    const unused = await financedOrganization({ days: [], now: DECEMBER_30 });
    const read = { organizationId: ACME, canAccept: true };

    await expect(threeDays.financing.describe(read)).resolves.toEqual({
      kind: "financed",
      estimatedMonthlyNanoUsd: 5 * USD,
      canAccept: true,
    });
    await expect(unused.financing.describe(read)).resolves.toEqual({
      kind: "financed",
      estimatedMonthlyNanoUsd: null,
      canAccept: true,
    });
  });
});
