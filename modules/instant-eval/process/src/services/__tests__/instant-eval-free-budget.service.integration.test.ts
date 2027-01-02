/**
 * The free budget's run and query holds on a real Redis, while a single judge call's spend row
 * lands and releases that call's hold before the gateway ledger learns of it (ADR-174 d8).
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 */

import { randomUUID } from "node:crypto";

import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RedisInstantEvalBudgetReservationsRepository } from "../../repositories/redis/redis.instant-eval-budget-reservations.repository.ts";
import { InstantEvalFreeBudgetService } from "../instant-eval-free-budget.service.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

const NANO = 1_000_000_000;
const DAY_SECONDS = 86_400;

describe.skipIf(!redisUrl)("the free budget's holds on a real Redis", () => {
  let redis: RedisConnection;
  const organizations: string[] = [];

  beforeAll(async () => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    await redis.ping();
  });

  afterAll(async () => {
    for (const organizationId of organizations) {
      const keys = await redis.keys(`langwatch:{instant-evals:free-budget:${organizationId}}:*`);
      if (keys.length > 0) await redis.del(...keys);
    }
    await redis?.quit();
  });

  /**
   * A free organization at 0.90 dollars, with a single judge call's 0.09 charge held where the
   * judge keeps it. The first spend read answers 0.90 and lands the call's row behind it: the
   * judge's spend counts it and its hold goes, as the judge's spend row does.
   */
  async function organizationWithJudgeChargeLanding() {
    const organizationId = `org_${randomUUID()}`;
    organizations.push(organizationId);
    const keys = `langwatch:{instant-evals:free-budget:${organizationId}}`;
    await redis.set(`${keys}:reservation:single:a`, String(0.09 * NANO), "EX", DAY_SECONDS);
    await redis.sadd(`${keys}:reservations`, "single:a");
    await redis.expire(`${keys}:reservations`, DAY_SECONDS);
    const judgeSpend = { nanoUsd: 0.9 * NANO, isLanded: false };
    const landRow = async (): Promise<number> => {
      const before = judgeSpend.nanoUsd;
      if (judgeSpend.isLanded) return before;
      judgeSpend.isLanded = true;
      judgeSpend.nanoUsd += 0.09 * NANO;
      await redis.hincrby(`${keys}:posted`, "total", 0.09 * NANO);
      await redis.del(`${keys}:reservation:single:a`);
      await redis.srem(`${keys}:reservations`, "single:a");
      return before;
    };
    const reservations = RedisInstantEvalBudgetReservationsRepository.create({ redis });
    const service = InstantEvalFreeBudgetService.create({
      peers: {
        findOrganizationId: async () => organizationId,
        getMonthlyMaximum: async () => ({ monthlyMaximumUsd: null }),
        isFreePlan: async () => true,
        getSpendTotal: async () => ({ spendNanoUsd: await landRow() }),
      },
      reservations,
    });
    return { organizationId, service, reservations, judgeSpend };
  }

  describe("when the call's row lands between a run reading the spend and taking its hold", () => {
    /** @scenario "A judge call's row landing while a run takes its hold still counts" */
    it("refuses the run, holds nothing for it and keeps the spend within the dollar", async () => {
      const { organizationId, service, reservations, judgeSpend } =
        await organizationWithJudgeChargeLanding();

      const refusal = await service
        .reserve({ projectId: "proj_1", reservationId: "run_a", priceUsd: 0.05 })
        .then(() => undefined)
        .catch((error: { code?: unknown }) => error.code);

      expect(refusal).toBe("instant_eval_free_budget_exhausted");
      const held = await reservations.heldNanoUsd({ organizationId });
      expect(held).toBe(0);
      expect(judgeSpend.nanoUsd + held).toBeLessThanOrEqual(NANO);
    });
  });

  describe("when the call's row lands while a run under way checks its next page", () => {
    /** @scenario "A judge call's row landing while a run takes its hold still counts" */
    it("counts the charge and refuses the page", async () => {
      const { service } = await organizationWithJudgeChargeLanding();

      const refusal = await service
        .assertWithinBudget({ projectId: "proj_1", reservationId: "run_a", inFlightUsd: 0.05 })
        .then(() => undefined)
        .catch((error: { code?: unknown }) => error.code);

      expect(refusal).toBe("instant_eval_free_budget_exhausted");
    });
  });
});
