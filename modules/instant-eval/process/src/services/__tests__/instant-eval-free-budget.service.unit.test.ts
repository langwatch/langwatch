/**
 * The free Instant Evals budget: one dollar across every project of an organization without a
 * paid plan, counted from the judge's spend total.
 *
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 */

import { INSTANT_EVAL_FREE_BUDGET_USD } from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { MemoryInstantEvalBudgetReservationsRepository } from "../../repositories/memory/memory.instant-eval-budget-reservations.repository.ts";
import {
  InstantEvalFreeBudgetService,
  type InstantEvalBudgetPeers,
} from "../instant-eval-free-budget.service.ts";

const NANO = 1_000_000_000;

function serviceWith({
  spentNanoUsd = 0,
  isFree = true,
  isBounded = true,
  isOwnDecisionModel = false,
  monthlyMaximumUsd,
}: {
  spentNanoUsd?: number;
  isFree?: boolean;
  isBounded?: boolean;
  isOwnDecisionModel?: boolean;
  monthlyMaximumUsd?: number;
} = {}) {
  const clock = { now: 0 };
  const getSpendTotal = vi.fn(async (_input: { organizationId: string }) => ({
    spendNanoUsd: spentNanoUsd,
    ...(monthlyMaximumUsd === undefined ? {} : { monthlyMaximumUsd }),
  }));
  const isFreePlan = vi.fn(async () => isFree);
  const reservations = MemoryInstantEvalBudgetReservationsRepository.create({
    now: () => Temporal.Instant.fromEpochMilliseconds(clock.now),
  });
  const service = InstantEvalFreeBudgetService.create({
    peers: {
      findOrganizationId: async () => "org_1",
      isFreePlan,
      getSpendTotal,
      getMonthlyMaximum: async () => ({ monthlyMaximumUsd: monthlyMaximumUsd ?? null }),
      isOwnDecisionModel: async () => isOwnDecisionModel,
    },
    reservations,
    isBounded,
    now: () => Temporal.Instant.fromEpochMilliseconds(clock.now),
  });

  return { service, getSpendTotal, isFreePlan, reservations, clock };
}

async function codeOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return (error as { code?: unknown }).code;
  }

  return "no error was thrown";
}

describe("given an organization with no paid plan", () => {
  describe("when it has spent 0.99 dollars", () => {
    /** @scenario "Under the budget a run is accepted" */
    it("is within the budget", async () => {
      const { service } = serviceWith({ spentNanoUsd: 0.99 * NANO });

      await expect(service.assertWithinBudget({ projectId: "proj_1" })).resolves.toBeUndefined();
    });
  });

  describe("when it has spent 1.00 dollars", () => {
    /** @scenario "At the budget a run is refused" */
    /** @scenario "At the budget a synchronous judged query is refused" */
    it("is refused, naming what was spent and the budget", async () => {
      const { service } = serviceWith({ spentNanoUsd: 1 * NANO });

      const error = await service
        .assertWithinBudget({ projectId: "proj_1" })
        .catch((thrown: unknown) => thrown);

      expect((error as { code?: unknown }).code).toBe("instant_eval_free_budget_exhausted");
      expect((error as { httpStatus?: unknown }).httpStatus).toBe(402);
      expect((error as { meta?: unknown }).meta).toEqual({
        spentUsd: 1,
        budgetUsd: INSTANT_EVAL_FREE_BUDGET_USD,
      });
    });
  });

  describe("when its projects spent 0.60 and 0.50 dollars", () => {
    /** @scenario "The spend is the judge's spend total for the organization" */
    it("reads the organization's judge spend total and refuses", async () => {
      const { service, getSpendTotal } = serviceWith({ spentNanoUsd: 1.1 * NANO });

      expect(await codeOf(() => service.assertWithinBudget({ projectId: "proj_2" }))).toBe(
        "instant_eval_free_budget_exhausted",
      );
      expect(getSpendTotal).toHaveBeenCalledWith({ organizationId: "org_1" });
    });
  });

  describe("when its standing is asked twice within a minute", () => {
    /** @scenario "The free budget figure is cached per organization for one minute" */
    it("reads the spend once, again once the minute is up, and afresh for every check", async () => {
      const { service, getSpendTotal, clock } = serviceWith({ spentNanoUsd: 0 });

      await service.standing({ projectId: "proj_1" });
      await service.standing({ projectId: "proj_1" });

      expect(getSpendTotal).toHaveBeenCalledTimes(1);
      clock.now = 60_001;
      await service.standing({ projectId: "proj_1" });
      expect(getSpendTotal).toHaveBeenCalledTimes(2);
      await service.assertWithinBudget({ projectId: "proj_1" });
      expect(getSpendTotal).toHaveBeenCalledTimes(3);
    });
  });

  describe("when it has spent 0.40 dollars and asks where it stands", () => {
    /** @scenario "The estimate tells a free organization what is left" */
    it("answers sixty cents remaining", async () => {
      const { service } = serviceWith({ spentNanoUsd: 0.4 * NANO });

      expect(await service.standing({ projectId: "proj_1" })).toEqual({
        isFree: true,
        spentUsd: 0.4,
        budgetUsd: 1,
        remainingUsd: 0.6,
        isMonthly: false,
      });
    });
  });
});

describe("given an organization on a paid plan", () => {
  describe("when it has spent ten dollars", () => {
    /** @scenario "A paid organization has no budget" */
    /** @scenario "The estimate tells a paid organization nothing about a free budget" */
    it("has no budget to be within, and reads no spend", async () => {
      const { service, getSpendTotal } = serviceWith({
        spentNanoUsd: 10 * NANO,
        isFree: false,
      });

      await expect(service.assertWithinBudget({ projectId: "proj_1" })).resolves.toBeUndefined();
      expect((await service.standing({ projectId: "proj_1" })).remainingUsd).toBeNull();
      expect(getSpendTotal).not.toHaveBeenCalled();
    });
  });

  describe("when a run reserves and releases", () => {
    /** @scenario "A paid organization has no budget" */
    it("holds nothing and refuses nothing", async () => {
      const { service, reservations } = serviceWith({
        isFree: false,
        spentNanoUsd: 10 * NANO,
      });

      await service.reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 50 });
      await service.release({ projectId: "proj_1", reservationId: "run_a" });

      await expect(reservations.heldNanoUsd({ organizationId: "org_1" })).resolves.toBe(0);
    });
  });
});

describe("given a paid organization the meter does not bill, one dollar spent on Instant Evals", () => {
  describe("when it starts a run in wave 1", () => {
    /** @scenario "A paid organization on tiered pricing keeps today's run rules in wave 1" */
    it("is accepted on the plan's free flag, the rule main had, with no judge to ask", async () => {
      // The budget's peers hold no Instant Evals judge, so its usage-billing copy cannot be read.
      const { service, isFreePlan, reservations } = serviceWith({
        spentNanoUsd: 1 * NANO,
        isFree: false,
      });

      await service.reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.5 });
      await expect(service.assertWithinBudget({ projectId: "proj_1" })).resolves.toBeUndefined();

      expect(isFreePlan).toHaveBeenCalledWith({ organizationId: "org_1" });
      await expect(reservations.heldNanoUsd({ organizationId: "org_1" })).resolves.toBe(0);
    });
  });
});

describe("given a free organization with sixty cents of budget left", () => {
  describe("when two runs estimated at forty cents each are accepted together", () => {
    /** @scenario "Runs accepted together share the budget" */
    /** @scenario "A run holds its estimated price when it is accepted" */
    it("holds the first and refuses the second", async () => {
      const { service } = serviceWith({ spentNanoUsd: 0.4 * NANO });

      await expect(
        service.reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.4 }),
      ).resolves.toBeUndefined();
      const error = await service
        .reserve({ projectId: "proj_1", reservationId: "run_b", priceUsd: 0.4 })
        .catch((thrown: unknown) => thrown);

      expect((error as { code?: unknown }).code).toBe("instant_eval_free_budget_exhausted");
      expect((error as { meta?: { spentUsd?: number } }).meta?.spentUsd).toBeCloseTo(0.8, 6);
    });
  });

  describe("when three runs estimated at forty cents each are started at once", () => {
    /** @scenario "Runs accepted together share the budget" */
    it("accepts one and refuses two", async () => {
      const { service } = serviceWith({ spentNanoUsd: 0.4 * NANO });

      const starts = await Promise.allSettled(
        ["run_a", "run_b", "run_c"].map((reservationId) =>
          service.reserve({ projectId: "proj_1", reservationId, priceUsd: 0.4 }),
        ),
      );

      expect(starts.filter((start) => start.status === "fulfilled")).toHaveLength(1);
      const refusals = starts.flatMap((start) =>
        start.status === "rejected" ? [start.reason] : [],
      );
      expect(refusals.map((reason: { code?: unknown }) => reason.code)).toEqual([
        "instant_eval_free_budget_exhausted",
        "instant_eval_free_budget_exhausted",
      ]);
    });
  });

  describe("when a run under way checks its next page beside another run's hold", () => {
    /** @scenario "A run under way counts the runs accepted beside it" */
    /** @scenario "A run under way stops when its own judging crosses the budget" */
    it("counts the other hold and not its own", async () => {
      const { service } = serviceWith({ spentNanoUsd: 0.4 * NANO });
      await service.reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.3 });
      await service.reserve({ projectId: "proj_1", reservationId: "run_b", priceUsd: 0.3 });

      // Spent 0.4, the other run holds 0.3, this run has judged 0.2: 0.9 is
      // under the dollar, so the page goes ahead.
      await expect(
        service.assertWithinBudget({
          projectId: "proj_1",
          reservationId: "run_a",
          inFlightUsd: 0.2,
        }),
      ).resolves.toBeUndefined();

      // Its own hold of 0.3 is not counted twice; with it, 0.4 + 0.3 + 0.3 +
      // 0.2 would already refuse. Judging 0.3 more is what crosses the line.
      expect(
        await codeOf(() =>
          service.assertWithinBudget({
            projectId: "proj_1",
            reservationId: "run_a",
            inFlightUsd: 0.3,
          }),
        ),
      ).toBe("instant_eval_free_budget_exhausted");
    });
  });

  describe("when a run's spend has landed and its hold is released", () => {
    /** @scenario "A hold is released when the run's spend lands" */
    it("frees the budget for the next run and reads the spend again", async () => {
      const { service, getSpendTotal } = serviceWith({
        spentNanoUsd: 0.4 * NANO,
      });
      await service.reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.5 });
      const before = getSpendTotal.mock.calls.length;

      await service.release({ projectId: "proj_1", reservationId: "run_a" });

      await expect(
        service.reserve({ projectId: "proj_1", reservationId: "run_b", priceUsd: 0.5 }),
      ).resolves.toBeUndefined();
      expect(getSpendTotal.mock.calls.length).toBeGreaterThan(before);
    });
  });
});

describe("given an api and a worker that share the holds but each cache the spend", () => {
  describe("when the worker finishes the one run the budget covers and releases its hold", () => {
    /** @scenario "A hold the worker released does not admit the api's next run against a stale spend" */
    it("refuses the api's next two starts inside the cached minute", async () => {
      const spend = { nanoUsd: 0.6 * NANO };
      const reservations = MemoryInstantEvalBudgetReservationsRepository.create({
        now: () => Temporal.Instant.fromEpochMilliseconds(0),
      });
      const process = () =>
        InstantEvalFreeBudgetService.create({
          peers: {
            findOrganizationId: async () => "org_1",
            getMonthlyMaximum: async () => ({ monthlyMaximumUsd: null }),
            isFreePlan: async () => true,
            getSpendTotal: async () => ({ spendNanoUsd: spend.nanoUsd }),
          },
          reservations,
          now: () => Temporal.Instant.fromEpochMilliseconds(0),
        });
      const api = process();
      const worker = process();
      await api.standing({ projectId: "proj_1" });

      await api.reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.4 });
      spend.nanoUsd += 0.4 * NANO;
      await worker.release({ projectId: "proj_1", reservationId: "run_a" });

      await api.standing({ projectId: "proj_1" });
      expect(await codeOf(() => api.assertWithinBudget({ projectId: "proj_1" }))).toBe(
        "instant_eval_free_budget_exhausted",
      );
      for (const reservationId of ["run_b", "run_c"]) {
        expect(
          await codeOf(() => api.reserve({ projectId: "proj_1", reservationId, priceUsd: 0.4 })),
        ).toBe("instant_eval_free_budget_exhausted");
      }
    });
  });
});

describe("given a deployment that does not bill Instant Evals", () => {
  describe("when a free organization at ten dollars of spend runs one", () => {
    /** @scenario "A paid organization has no budget" */
    it("reads no spend, holds nothing and refuses nothing", async () => {
      const { service, getSpendTotal, reservations } = serviceWith({
        spentNanoUsd: 10 * NANO,
        isBounded: false,
      });

      await service.reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 50 });
      await expect(service.assertWithinBudget({ projectId: "proj_1" })).resolves.toBeUndefined();
      await service.release({ projectId: "proj_1", reservationId: "run_a" });

      expect((await service.standing({ projectId: "proj_1" })).remainingUsd).toBeNull();
      expect(getSpendTotal).not.toHaveBeenCalled();
      await expect(reservations.heldNanoUsd({ organizationId: "org_1" })).resolves.toBe(0);
    });
  });
});

describe("given a project on its own decision model", () => {
  describe("when its free organization has spent the whole budget", () => {
    /** @scenario "The free budget never binds a project on an own decision model" */
    it("neither refuses nor holds, and reads no spend", async () => {
      const { service, getSpendTotal, reservations } = serviceWith({
        spentNanoUsd: 5 * NANO,
        isOwnDecisionModel: true,
      });

      await expect(service.assertWithinBudget({ projectId: "proj_1" })).resolves.toBeUndefined();
      await expect(
        service.reserve({ projectId: "proj_1", reservationId: "run_1", priceUsd: 2 }),
      ).resolves.toBeUndefined();
      expect(getSpendTotal).not.toHaveBeenCalled();
      expect(await reservations.heldNanoUsd({ organizationId: "org_1" })).toBe(0);
    });
  });
});

describe("given an organization asking what is left of its free allowance", () => {
  describe("when it has no paid plan and has spent 0.38 dollars", () => {
    /** @scenario A free organization reads what is left of the allowance */
    it("is told one dollar with 0.62 remaining", async () => {
      const { service } = serviceWith({ spentNanoUsd: 0.38 * NANO });

      const { allowance } = await service.standingOfOrganization({ organizationId: "org_1" });

      expect(allowance?.budgetUsd).toBe(INSTANT_EVAL_FREE_BUDGET_USD);
      expect(allowance?.remainingUsd).toBeCloseTo(0.62, 9);
    });

    /** @scenario A free organization reads what is left of the allowance */
    it("is told zero, never a negative figure, once the budget is spent", async () => {
      const { service } = serviceWith({ spentNanoUsd: 1.5 * NANO });

      expect(await service.standingOfOrganization({ organizationId: "org_1" })).toEqual({
        allowance: { budgetUsd: INSTANT_EVAL_FREE_BUDGET_USD, remainingUsd: 0 },
      });
    });
  });

  describe("when it has spent 0.38 dollars and work under way holds 0.50", () => {
    /** @scenario The allowance leaves out what open holds keep, as admission does */
    it("is told 0.12 remaining, and a call for more than that is refused", async () => {
      const { service, reservations } = serviceWith({ spentNanoUsd: 0.38 * NANO });
      await service.reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.5 });

      const { allowance } = await service.standingOfOrganization({ organizationId: "org_1" });

      expect(allowance?.remainingUsd).toBeCloseTo(0.12, 9);
      expect(
        await codeOf(() =>
          service.reserve({ projectId: "proj_2", reservationId: "run_b", priceUsd: 0.13 }),
        ),
      ).toBe("instant_eval_free_budget_exhausted");
      await service.reserve({ projectId: "proj_2", reservationId: "run_c", priceUsd: 0.12 });
      expect(await reservations.heldNanoUsd({ organizationId: "org_1" })).toBe(0.62 * NANO);
    });

    /** @scenario The allowance leaves out what open holds keep, as admission does */
    it("gets back what a hold released unspent", async () => {
      const { service } = serviceWith({ spentNanoUsd: 0.38 * NANO });
      await service.reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.5 });
      await service.release({ projectId: "proj_1", reservationId: "run_a" });

      const { allowance } = await service.standingOfOrganization({ organizationId: "org_1" });

      expect(allowance?.remainingUsd).toBeCloseTo(0.62, 9);
    });
  });

  describe("when a charge lands within a minute of the last read", () => {
    /** @scenario The allowance is read afresh */
    it("counts it, though the estimate's standing is still cached", async () => {
      const { service, getSpendTotal } = serviceWith({ spentNanoUsd: 0.38 * NANO });
      await service.standing({ projectId: "proj_1" });
      getSpendTotal.mockResolvedValue({ spendNanoUsd: 0.99 * NANO });

      const { allowance } = await service.standingOfOrganization({ organizationId: "org_1" });

      expect(allowance?.remainingUsd).toBeCloseTo(0.01, 9);
    });

    /** @scenario The allowance is read afresh */
    it("counts a row that lands and drops its hold while the allowance is read", async () => {
      const { service, getSpendTotal, reservations } = serviceWith({ spentNanoUsd: 0 });
      await service.reserve({ projectId: "proj_1", reservationId: "call", priceUsd: 0.4 });
      const heldNanoUsd = reservations.heldNanoUsd.bind(reservations);
      let rowsLanded = 0;
      // The row lands right after whichever read goes first: it counts, then drops its hold.
      const landAfterFirstRead = async () => {
        rowsLanded += 1;
        if (rowsLanded === 1)
          await reservations.release({ organizationId: "org_1", reservationId: "call" });
      };
      vi.spyOn(reservations, "heldNanoUsd").mockImplementation(async (input) => {
        const held = await heldNanoUsd(input);
        await landAfterFirstRead();
        return held;
      });
      getSpendTotal.mockImplementation(async () => {
        const spendNanoUsd = rowsLanded === 0 ? 0 : 0.4 * NANO;
        await landAfterFirstRead();
        return { spendNanoUsd };
      });

      const { allowance } = await service.standingOfOrganization({ organizationId: "org_1" });

      // Counted twice for this one read, never left out: the page may not promise spent money.
      expect(allowance?.remainingUsd).toBeLessThanOrEqual(0.6);
    });
  });

  describe("when the holds cannot be read", () => {
    /** @scenario The allowance fails when the holds cannot be read */
    it("raises the failure rather than a figure without them", async () => {
      const { service, reservations } = serviceWith({ spentNanoUsd: 0.38 * NANO });
      const code = "hold_store_unavailable";
      vi.spyOn(reservations, "heldNanoUsd").mockRejectedValue(
        Object.assign(new Error("the hold store did not answer"), { code }),
      );

      await expect(
        service.standingOfOrganization({ organizationId: "org_1" }),
      ).rejects.toMatchObject({ code });
    });
  });

  describe("when it is on a paid plan", () => {
    /** @scenario A paid organization has no allowance to read */
    it("has none, and the spend is not read", async () => {
      const { service, getSpendTotal } = serviceWith({
        isFree: false,
        spentNanoUsd: 5 * NANO,
      });

      expect(await service.standingOfOrganization({ organizationId: "org_1" })).toEqual({
        allowance: null,
      });
      expect(getSpendTotal).not.toHaveBeenCalled();
    });
  });

  describe("when the deployment does not bill Instant Evals", () => {
    /** @scenario A deployment that does not bill Instant Evals has no allowance to read */
    it("has none, and neither the plan nor the spend is read", async () => {
      const { service, isFreePlan, getSpendTotal } = serviceWith({
        isBounded: false,
        spentNanoUsd: 5 * NANO,
      });

      expect(await service.standingOfOrganization({ organizationId: "org_1" })).toEqual({
        allowance: null,
      });
      expect(isFreePlan).not.toHaveBeenCalled();
      expect(getSpendTotal).not.toHaveBeenCalled();
    });
  });
});

describe("given a single judge call's charge the judge's spend counts and the gateway ledger not yet", () => {
  /** The gateway ledger would read 0.90 dollars; the judge's spend row already counts the 0.09. */
  function lagging() {
    const reservations = MemoryInstantEvalBudgetReservationsRepository.create({
      now: () => Temporal.Instant.fromEpochMilliseconds(0),
    });
    const service = InstantEvalFreeBudgetService.create({
      peers: {
        findOrganizationId: async () => "org_1",
        getMonthlyMaximum: async () => ({ monthlyMaximumUsd: null }),
        isFreePlan: async () => true,
        getSpendTotal: async () => ({ spendNanoUsd: 0.99 * NANO }),
      },
      reservations,
      now: () => Temporal.Instant.fromEpochMilliseconds(0),
    });
    return { service, reservations };
  }

  describe("when a run or a judged query holds five cents", () => {
    /** @scenario "A run counts a single judge call's charge the ledger has not learned yet" */
    it("is refused and holds nothing, so the spend never passes the dollar", async () => {
      const { service, reservations } = lagging();

      expect(
        await codeOf(() =>
          service.reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.05 }),
        ),
      ).toBe("instant_eval_free_budget_exhausted");
      expect(await reservations.heldNanoUsd({ organizationId: "org_1" })).toBe(0);
    });
  });

  describe("when a run under way asks for a page having judged five cents", () => {
    /** @scenario "A run counts a single judge call's charge the ledger has not learned yet" */
    it("is refused", async () => {
      const { service } = lagging();

      expect(
        await codeOf(() =>
          service.assertWithinBudget({
            projectId: "proj_1",
            reservationId: "run_a",
            inFlightUsd: 0.05,
          }),
        ),
      ).toBe("instant_eval_free_budget_exhausted");
    });
  });
});

describe("given a free organization whose spend cannot be read again once a run holds", () => {
  const readFailure = Object.assign(new Error("read failed"), { code: "spend_read_failed" });

  function holdingRun() {
    const reservations = MemoryInstantEvalBudgetReservationsRepository.create({
      now: () => Temporal.Instant.fromEpochMilliseconds(0),
    });
    let reads = 0;
    const service = InstantEvalFreeBudgetService.create({
      peers: createApiFixture<InstantEvalBudgetPeers>({
        findOrganizationId: async () => "org_1",
        isFreePlan: async () => true,
        isOwnDecisionModel: async () => false,
        getSpendTotal: async () => {
          reads += 1;
          if (reads > 1) throw readFailure;
          return { spendNanoUsd: 0.5 * NANO };
        },
      }),
      reservations,
      now: () => Temporal.Instant.fromEpochMilliseconds(0),
    });

    return { service, reservations };
  }

  describe("when the run's hold is taken and the second spend read fails", () => {
    /** @scenario "A hold whose second spend read fails is given back" */
    it("gives the hold back and raises the read's failure", async () => {
      const { service, reservations } = holdingRun();

      const error = await service
        .reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.1 })
        .catch((thrown: unknown) => thrown);

      expect(error).toBe(readFailure);
      expect((error as { code?: unknown }).code).toBe("spend_read_failed");
      expect(await reservations.heldNanoUsd({ organizationId: "org_1" })).toBe(0);
    });
  });

  describe("when giving the hold back also fails", () => {
    /** @scenario "A hold whose second spend read fails is given back" */
    it("still raises the read's failure", async () => {
      const { service, reservations } = holdingRun();
      vi.spyOn(reservations, "release").mockRejectedValue(new Error("store down"));

      const error = await service
        .reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.1 })
        .catch((thrown: unknown) => thrown);

      expect(error).toBe(readFailure);
    });
  });

  describe("when giving the hold back never answers", () => {
    /** @scenario "A hold whose second spend read fails is given back" */
    it("raises the read's failure once the store's wait of five seconds has passed", async () => {
      vi.useFakeTimers();
      try {
        const { service, reservations } = holdingRun();
        vi.spyOn(reservations, "release").mockReturnValue(new Promise<void>(() => {}));

        const settled = service
          .reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.1 })
          .catch((thrown: unknown) => thrown);
        await vi.advanceTimersByTimeAsync(5_000);

        expect(await settled).toBe(readFailure);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe("given a free organization whose spend lands between the hold and the second read", () => {
  function overBudgetAfterHold() {
    const reservations = MemoryInstantEvalBudgetReservationsRepository.create({
      now: () => Temporal.Instant.fromEpochMilliseconds(0),
    });
    let reads = 0;
    const service = InstantEvalFreeBudgetService.create({
      peers: createApiFixture<InstantEvalBudgetPeers>({
        findOrganizationId: async () => "org_1",
        isFreePlan: async () => true,
        isOwnDecisionModel: async () => false,
        getSpendTotal: async () => {
          reads += 1;
          return { spendNanoUsd: (reads > 1 ? 0.95 : 0.5) * NANO };
        },
      }),
      reservations,
      now: () => Temporal.Instant.fromEpochMilliseconds(0),
    });

    return { service, reservations };
  }

  describe("when giving the refused hold back fails", () => {
    /** @scenario "A hold whose second spend read fails is given back" */
    it("still refuses as exhausted", async () => {
      const { service, reservations } = overBudgetAfterHold();
      vi.spyOn(reservations, "release").mockRejectedValue(new Error("store down"));

      expect(
        await codeOf(() =>
          service.reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.1 }),
        ),
      ).toBe("instant_eval_free_budget_exhausted");
    });
  });

  describe("when giving the refused hold back never answers", () => {
    /** @scenario "A hold whose second spend read fails is given back" */
    it("refuses as exhausted once the store's wait of five seconds has passed", async () => {
      vi.useFakeTimers();
      try {
        const { service, reservations } = overBudgetAfterHold();
        vi.spyOn(reservations, "release").mockReturnValue(new Promise<void>(() => {}));

        const settled = codeOf(() =>
          service.reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.1 }),
        );
        await vi.advanceTimersByTimeAsync(5_000);

        expect(await settled).toBe("instant_eval_free_budget_exhausted");
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe("given an organization at $49 of a $50 monthly maximum", () => {
  const spent = { spentNanoUsd: 49 * NANO, monthlyMaximumUsd: 50 };
  const run = { projectId: "proj_1", reservationId: "run_1" };

  /** @scenario "Runs and judged queries are held to the judge's monthly maximum" */
  it("refuses a run past the maximum, naming it and the reset, and starts one that fits", async () => {
    const { service } = serviceWith(spent);

    await expect(service.reserve({ ...run, priceUsd: 2 })).rejects.toMatchObject({
      code: "instant_eval_free_budget_exhausted",
      message: expect.stringMatching(/\$50 .*resets on the 1st of next month \(UTC\)/),
      meta: { spentUsd: 49, budgetUsd: 50, isMonthly: true },
    });
    await expect(service.reserve({ ...run, priceUsd: 0.5 })).resolves.toBeUndefined();
    await expect(service.standingOfOrganization({ organizationId: "org_1" })).resolves.toEqual({
      allowance: { budgetUsd: 50, remainingUsd: 0.5, isMonthly: true },
    });
  });

  /** @scenario "The monthly maximum binds a paid plan that is not billed by usage" */
  it("binds a paid plan too", async () => {
    const { service } = serviceWith({ ...spent, spentNanoUsd: 50 * NANO, isFree: false });

    await expect(service.assertWithinBudget({ projectId: "proj_1" })).rejects.toMatchObject({
      meta: { budgetUsd: 50, isMonthly: true },
    });
  });
});
