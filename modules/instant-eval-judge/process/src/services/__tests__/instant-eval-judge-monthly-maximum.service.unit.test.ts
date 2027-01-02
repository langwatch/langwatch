/**
 * The monthly maximum staff set for one organization, as the judge's admission and the total its
 * peers read both count it.
 * @see modules/instant-eval/specs/instant-eval-monthly-maximum.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  call,
  routed,
  routedHoldHarness,
  UNROUTED_HELD_NANO,
} from "../../__tests__/support/instant-eval-judge-routed-hold.test-fakes.ts";
import { MemoryInstantEvalJudgeRepositories } from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { InstantEvalJudgeCallHoldService } from "../instant-eval-judge-call-hold.service.ts";
import { InstantEvalJudgeFactsService } from "../instant-eval-judge-facts.service.ts";

const organizationId = "organization-1";
const LAST_MONTH = "2026-11-30T23:59:59Z";
const THIS_MONTH = "2026-12-01T00:00:00Z";

async function world({
  monthlyMaximumUsd = null,
  usageBilled = false,
  spends,
  now = "2026-12-15T12:00:00Z",
}: {
  monthlyMaximumUsd?: number | null;
  usageBilled?: boolean;
  spends: readonly (readonly [at: string, usd: number])[];
  now?: string;
}) {
  const repositories = MemoryInstantEvalJudgeRepositories.create();
  const facts = InstantEvalJudgeFactsService.create({
    repositories,
    now: () => Temporal.Instant.from(now),
  });
  await facts.usageBillingChanged({
    organizationId,
    usageBilled,
    occurredAt: 1,
    fromCatchUp: false,
  });
  for (const [at, usd] of spends) {
    const occurredAtMs = Temporal.Instant.from(at).epochMilliseconds;
    const spendNanoUsd = BigInt(usd * 1_000_000_000);
    await repositories.spend.create({ organizationId, requestId: at, spendNanoUsd, occurredAtMs });
  }
  const set = await facts.setMonthlyMaximum({ organizationId, monthlyMaximumUsd });
  const { budget, ...capped } = await InstantEvalJudgeCallHoldService.budgetOf({
    repositories,
    organizationId,
    now: Temporal.Instant.from(now),
  });
  const refusal = InstantEvalJudgeCallHoldService.exhausted(capped);
  return { set, budget, refusal, total: await facts.getSpendTotalNanoUsd({ organizationId }) };
}

describe("given a monthly maximum of $50", () => {
  const monthlyMaximumUsd = 50;

  /** @scenario "A judge call under the monthly maximum is admitted past one dollar" */
  it("admits a call past one dollar and answers peers the same maximum", async () => {
    const { budget, total } = await world({ monthlyMaximumUsd, spends: [[THIS_MONTH, 30]] });

    expect(budget).toEqual({ outcome: "within" });
    expect(total).toEqual({ spendNanoUsd: 30_000_000_000, monthlyMaximumUsd });
  });

  /** @scenario "A judge call at the monthly maximum is refused with the amount and the reset" */
  it("refuses at the maximum, naming it and the reset", async () => {
    const { budget, refusal } = await world({ monthlyMaximumUsd, spends: [[THIS_MONTH, 50]] });

    expect(budget).toEqual({ outcome: "exhausted", spentUsd: 50 });
    expect(refusal).toMatchObject({
      code: "instant_eval_free_budget_exhausted",
      monthlyMaximumUsd,
      message: expect.stringMatching(/\$50 .*resets on the 1st of next month \(UTC\)/),
    });
  });

  describe("when a judge call holds its worst case in what is left", () => {
    const monthlyMaximumNanoUsd = 50_000_000_000n;

    /** @scenario "A judge call is held against what is left of the monthly maximum" */
    it.each([
      ["routed", routed],
      ["unrouted", call],
    ])("judges a %s call with $30 spent, far past one dollar", async (_, asked) => {
      const { service, seed, charged } = routedHoldHarness();
      await seed({ spentNanoUsd: 30_000_000_000n, monthlyMaximumNanoUsd });

      const answer = await service.judge(asked);

      expect(answer).toMatchObject({ outcome: "judged" });
      expect(answer).not.toHaveProperty("isRouteDropped");
      expect(charged).toHaveLength(1);
    });

    /** @scenario "A judge call is held against what is left of the monthly maximum" */
    it("sends nothing when the worst case is one nano-dollar over what is left", async () => {
      const { service, seed, decisions, classifier, held } = routedHoldHarness();
      const spentNanoUsd = monthlyMaximumNanoUsd - BigInt(UNROUTED_HELD_NANO) + 1n;
      await seed({ spentNanoUsd, monthlyMaximumNanoUsd });

      expect(await service.judge(call)).toMatchObject({
        outcome: "refused",
        code: "instant_eval_free_budget_exhausted",
        monthlyMaximumUsd,
      });
      expect(decisions).not.toHaveBeenCalled();
      expect(classifier).not.toHaveBeenCalled();
      expect(await held()).toBe(0);
    });
  });

  /** @scenario "The monthly maximum starts again on the 1st" */
  it("counts nothing spent before the 1st", async () => {
    const { budget, total } = await world({
      monthlyMaximumUsd,
      spends: [[LAST_MONTH, 50]],
      now: THIS_MONTH,
    });

    expect(budget).toEqual({ outcome: "within" });
    expect(total.spendNanoUsd).toBe(0);
  });

  /** @scenario "An organization billed by usage stays without a maximum" */
  it("does not bound an organization billed by usage", async () => {
    const { budget, set, total } = await world({
      monthlyMaximumUsd,
      usageBilled: true,
      spends: [[THIS_MONTH, 60]],
    });

    expect(budget).toEqual({ outcome: "uncapped" });
    expect(set).toMatchObject({ monthlyMaximumUsd, isUsageBilled: true });
    expect(total).toEqual({ spendNanoUsd: 60_000_000_000 });
  });
});

describe("given no monthly maximum", () => {
  /** @scenario "Without a monthly maximum the one dollar in total stays" */
  it("refuses at one dollar in total, whenever it was spent", async () => {
    const { budget, refusal, total } = await world({ spends: [[LAST_MONTH, 1]] });

    expect(budget).toEqual({ outcome: "exhausted", spentUsd: 1 });
    expect(refusal.message).toContain("has used its $1 of free Instant Evals");
    expect(refusal).not.toHaveProperty("monthlyMaximumUsd");
    expect(total).toEqual({ spendNanoUsd: 1_000_000_000 });
  });
});
