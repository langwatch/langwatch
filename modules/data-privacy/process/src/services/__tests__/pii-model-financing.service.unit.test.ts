/**
 * When LangWatch stops paying for an organization's PII model, and the monthly price an admin is
 * shown. Spec: modules/data-privacy/specs/pii-model-financing.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { MemoryPiiModelFinancingRepository } from "../../repositories/memory/memory.pii-model-financing.repository.ts";
import { MemoryPiiRedactionOutcomeRepository } from "../../repositories/memory/memory.pii-redaction-outcome.repository.ts";
import {
  PII_FINANCING_CAP_LIFTED_FLAG,
  PII_REDACTION_MODEL_FREE_FLAG,
} from "../../rules/pii-redaction-model.rules.ts";
import { financingOverMemory, freeCalls } from "./pii-model-financing.fixture.ts";

const ACME = "organization-acme";
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;
const DECEMBER_30 = Date.UTC(2026, 11, 30);
const JANUARY_1 = Date.UTC(2027, 0, 1);
const USD = 1_000_000_000;

async function financedOrganization({
  days,
  now,
  sendNotice,
  repository,
}: {
  days: { day: number; characters?: number; costUsd?: number; cappedCharacters?: number }[];
  now: number;
  sendNotice?: () => Promise<boolean>;
  repository?: MemoryPiiModelFinancingRepository;
}) {
  const clock = { now };
  const operator = { liftedCap: false };
  const usage = MemoryPiiRedactionOutcomeRepository.create();
  await usage.addTallies(
    days.flatMap(({ day, characters = 0, costUsd = 0, cappedCharacters = 0 }) => {
      const free = { organizationId: ACME, day, characters, costNanoUsd: costUsd * USD };
      const capped = {
        ...freeCalls({ ...free, characters: 0, costNanoUsd: 0 }),
        outcome: "financing_capped",
        characters: cappedCharacters,
      };
      return cappedCharacters > 0 ? [freeCalls(free), capped] : [freeCalls(free)];
    }),
  );
  const { financing, notices } = financingOverMemory({
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (key) =>
        key === PII_REDACTION_MODEL_FREE_FLAG ||
        (operator.liftedCap && key === PII_FINANCING_CAP_LIFTED_FLAG),
    }),
    usage,
    sendNotice,
    ...(repository ? { repository } : {}),
    now: () => clock.now,
  });
  const stateIn = async (ms: number) => {
    clock.now += ms;
    return (await financing.stateOf({ organizationId: ACME })).state;
  };
  const spend = (costUsd: number) =>
    usage.addTallies([
      freeCalls({
        organizationId: ACME,
        day: days[0]?.day ?? now,
        characters: 0,
        costNanoUsd: costUsd * USD,
      }),
    ]);
  return { financing, notices, operator, spend, stateIn };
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

  describe("when the notice hangs", () => {
    /** @scenario "A notice that was not sent is tried again and never fails a trace" */
    it("answers capped without waiting for it", async () => {
      const { notices, stateIn } = await financedOrganization({
        days: [{ day: DECEMBER_30, costUsd: 31 }],
        now: DECEMBER_30 + DAY_MS / 2,
        sendNotice: () => new Promise(() => undefined),
      });

      await expect(stateIn(0)).resolves.toBe("capped");
      await vi.waitFor(() => expect(notices).toHaveLength(1));
    });
  });

  describe("when an unsent notice cannot be given back at first", () => {
    /** @scenario "A notice that could not be given back is given back later" */
    it("gives it back at the next read and sends it", async () => {
      const repository = MemoryPiiModelFinancingRepository.create();
      const release = vi
        .spyOn(repository, "releaseCapNotice")
        .mockRejectedValueOnce(new Error("database unreachable"));
      const answers = [false, true];
      const { notices, stateIn } = await financedOrganization({
        days: [{ day: DECEMBER_30, costUsd: 31 }],
        now: DECEMBER_30 + DAY_MS / 2,
        sendNotice: async () => answers.shift() ?? true,
        repository,
      });

      await stateIn(MINUTE_MS);
      expect(notices).toHaveLength(1);
      await stateIn(MINUTE_MS);
      await stateIn(MINUTE_MS);

      expect(release).toHaveBeenCalledTimes(2);
      expect(notices).toHaveLength(2);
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

describe("given a financed organization near the cap", () => {
  const nearCap = (costUsd: number) =>
    financedOrganization({ days: [{ day: DECEMBER_30, costUsd }], now: DECEMBER_30 + MINUTE_MS });

  it("tells nobody below 20 USD", async () => {
    const { notices, stateIn } = await nearCap(19);

    await expect(stateIn(0)).resolves.toBe("financed");
    expect(notices).toEqual([]);
  });

  /** @scenario "Operators hear at 20 USD that an organization nears the cap" */
  it("alerts once at 20 USD while the check runs, and again when the cap stops it", async () => {
    const { notices, spend, stateIn } = await nearCap(20);

    await expect(stateIn(0)).resolves.toBe("financed");
    await expect(stateIn(MINUTE_MS)).resolves.toBe("financed");
    await vi.waitFor(() => expect(notices.map(({ alert }) => alert)).toEqual(["warning"]));

    await spend(11);
    await expect(stateIn(MINUTE_MS)).resolves.toBe("capped");
    await stateIn(MINUTE_MS);
    await vi.waitFor(() => expect(notices.map(({ alert }) => alert)).toEqual(["warning", "cap"]));
    expect(notices[1]).toMatchObject({ at: "2026-12-30T00:03Z", spentNanoUsd: 31 * USD });
  });

  /** @scenario "An operator starts a stopped check again" */
  it("pays again within a minute of the cap being lifted, and says nothing more", async () => {
    const { notices, operator, stateIn } = await nearCap(31);
    await expect(stateIn(0)).resolves.toBe("capped");

    operator.liftedCap = true;

    await expect(stateIn(MINUTE_MS)).resolves.toBe("financed");
    await stateIn(MINUTE_MS);
    expect(notices.map(({ alert }) => alert)).toEqual(["cap"]);
  });

  /** @scenario "With the cap lifted operators still hear at 20 USD each month" */
  it("sends the early alert alone where the cap was lifted before", async () => {
    const { notices, operator, stateIn } = await nearCap(31);
    operator.liftedCap = true;

    await expect(stateIn(0)).resolves.toBe("financed");
    await stateIn(MINUTE_MS);
    await vi.waitFor(() => expect(notices.map(({ alert }) => alert)).toEqual(["warning"]));
  });
});

describe("given the Data privacy page of an organization past the cap", () => {
  const read = { organizationId: ACME, canAccept: true };

  /** @scenario "The page is told until when the Strict check is stopped" */
  it("is told the first of the next month, financed or kept free", async () => {
    const repository = MemoryPiiModelFinancingRepository.create();
    const { financing } = await financedOrganization({
      days: [{ day: DECEMBER_30, costUsd: 31 }],
      now: DECEMBER_30 + MINUTE_MS,
      repository,
    });

    await expect(financing.describe(read)).resolves.toMatchObject({
      kind: "financed",
      stoppedUntil: JANUARY_1,
    });
    await financing.setKeptFree({ organizationId: ACME, keptFree: true });
    await expect(financing.describe(read)).resolves.toMatchObject({
      kind: "kept_free",
      stoppedUntil: JANUARY_1,
    });
  });

  /** @scenario "The page is told until when the Strict check is stopped" */
  it("is told of no stop once an operator lifted the cap, or after an acceptance", async () => {
    const lifted = await financedOrganization({
      days: [{ day: DECEMBER_30, costUsd: 31 }],
      now: DECEMBER_30 + MINUTE_MS,
    });
    lifted.operator.liftedCap = true;
    await expect(lifted.financing.describe(read)).resolves.toMatchObject({ stoppedUntil: null });

    await lifted.financing.acceptPrice({ organizationId: ACME, userId: "user-1" });
    await expect(lifted.financing.describe(read)).resolves.toEqual({ kind: "ended" });
  });
});

describe("given an accepted change that was stored while its record failed", () => {
  /** @scenario "An acceptance whose record failed is finished by saving again" */
  it("ends the financing once the same rule is saved again with the acceptance", async () => {
    const repository = MemoryPiiModelFinancingRepository.create();
    vi.spyOn(repository, "recordEnded").mockRejectedValueOnce(new Error("database unreachable"));
    const { financing, stateIn } = await financedOrganization({
      days: [],
      now: DECEMBER_30,
      repository,
    });
    const strict = { level: "strict" as const };
    const save = (piiAfter: typeof strict | undefined) =>
      financing.writeRule({
        target: {
          organizationId: ACME,
          scope: { scopeType: "ORGANIZATION", scopeId: ACME },
          personalOnly: false,
        },
        piiAfter: () => piiAfter,
        userId: "user-admin",
        acceptPaidPii: true,
        write: async () => "stored",
      });

    await expect(save(strict)).rejects.toThrow("database unreachable");
    await expect(stateIn(MINUTE_MS)).resolves.toBe("financed");
    // The fixture stores no rule, so undefined is the PII it holds: nothing changes this time.
    await expect(save(undefined)).resolves.toBe("stored");

    await expect(stateIn(0)).resolves.toBe("ended");
  });
});

describe("given the monthly price an admin is shown", () => {
  /** @scenario "What the cap kept from the model is part of the estimate" */
  it("counts the traces redacted without the model once the cap was passed", async () => {
    const { financing } = await financedOrganization({
      days: [
        {
          day: DECEMBER_30 - 2 * DAY_MS,
          characters: 300_000,
          costUsd: 31,
          cappedCharacters: 100_000,
        },
        { day: DECEMBER_30 - DAY_MS, cappedCharacters: 600_000 },
      ],
      now: DECEMBER_30 + DAY_MS,
    });

    await expect(
      financing.describe({ organizationId: ACME, canAccept: true }),
    ).resolves.toMatchObject({ estimatedMonthlyNanoUsd: 5 * USD });
  });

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
      checksNeedPayer: false,
      checksNeedPlan: false,
      stoppedUntil: null,
    });
    await expect(unused.financing.describe(read)).resolves.toEqual({
      kind: "financed",
      estimatedMonthlyNanoUsd: null,
      canAccept: true,
      checksNeedPayer: false,
      checksNeedPlan: false,
      stoppedUntil: null,
    });
  });
});
