/**
 * The check an online evaluation asks before a judge call, over a ledger held in memory.
 * @see modules/gateway/specs/online-evaluation-budget-check.feature
 */
import type { GatewayBudgetScopeType, GatewayResolvedBudget } from "@langwatch/gateway-contract";
import { onlineEvaluationBudgetId } from "@langwatch/gateway-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { GatewayOnlineEvaluationBudgetService } from "../../features/budget/services/gateway-online-evaluation-budget.service.ts";
import type {
  BudgetSpendTarget,
  ScopeSpend,
} from "../../repositories/gateway-budget-spend.repository.ts";

const NOON = Date.parse("2026-12-23T12:00:00Z");
const MIDNIGHT = Date.parse("2026-12-24T00:00:00Z");
const MONTH_END = Date.parse("2027-01-01T00:00:00Z");
const NANO = 1_000_000_000;

function blocking({
  id = "bdg-1",
  scopeType = "ORGANIZATION",
  limitUsd = 10,
  onBreach = "BLOCK",
  providerKey = null,
}: {
  id?: string;
  scopeType?: GatewayBudgetScopeType;
  limitUsd?: number;
  onBreach?: "BLOCK" | "WARN";
  providerKey?: string | null;
} = {}): GatewayResolvedBudget {
  const start = Temporal.Instant.from("2026-12-01T00:00:00Z");
  return {
    budget: {
      id,
      organizationId: "org-1",
      scopeType,
      scopeId: `${scopeType}-1`,
      providerKey,
      name: `${id} name`,
      description: null,
      window: "MONTH",
      limitUsd: { toString: () => String(limitUsd), toFixed: () => limitUsd.toFixed(2) },
      onBreach,
      timezone: null,
      externalId: null,
      metadata: null,
      spentUsd: { toString: () => "0", toFixed: () => "0.00" },
      currentPeriodStartedAt: start,
      resetsAt: Temporal.Instant.fromEpochMilliseconds(MONTH_END),
      lastResetAt: null,
      cycleAnchorAt: null,
      archivedAt: null,
      createdAt: start,
      updatedAt: start,
      createdById: "usr-1",
      managedByVirtualKeyId: null,
    },
    bucketScopeId: `${scopeType}-1`,
    principalUserId: null,
    groupId: null,
    endUserId: null,
  };
}

/** A ledger whose spend, reachability and budgets a scenario sets, on a clock it moves. */
function gateway({ budgets = [] }: { budgets?: GatewayResolvedBudget[] } = {}) {
  const world = {
    now: NOON,
    readable: true,
    providersReadable: true,
    budgets,
    spentUsd: {} as Record<string, number>,
    reads: [] as string[][],
    warnings: [] as string[],
    /** Holds back the answer of a read already taken. */
    answerHeld: Promise.resolve(),
  };
  const service = GatewayOnlineEvaluationBudgetService.create({
    projects: createApiFixture<ProjectApi>({
      findWithTeam: async (id) =>
        ({ id, team: { id: "team-1", organizationId: "org-1" } }) as Awaited<
          ReturnType<ProjectApi["findWithTeam"]>
        >,
    }),
    budgets: {
      resolveApplicableBudgets: async () => world.budgets,
      listSpendTenantIds: async () => ["project-1", "project-2"],
    },
    servingProviders: {
      servingProviderId: async ({ model }) => {
        if (!world.providersReadable) throw new Error("the provider rows are down");
        return model.startsWith("openai/") ? "mp-openai" : "mp-other";
      },
    },
    spend: {
      findSpendForTargetsAcrossTenants: async (
        _tenants: string[],
        targets: BudgetSpendTarget[],
      ) => {
        world.reads.push(targets.map(({ budgetId }) => budgetId));
        if (!world.readable) throw new Error("the ledger is down");
        const answer = targets.map(
          ({ budgetId }) =>
            ({
              budgetId,
              spentNanoUsd: Math.round((world.spentUsd[budgetId] ?? 0) * NANO),
            }) as ScopeSpend,
        );
        await world.answerHeld;
        return answer;
      },
    },
    clock: () => Temporal.Instant.fromEpochMilliseconds(world.now),
    logger: { warn: ((_meta: unknown, text: string) => world.warnings.push(text)) as never },
  });
  const check = (
    input: { id?: string; cap?: number | null; model?: string; isFresh?: boolean } = {},
  ) =>
    service.check({
      projectId: "project-1",
      onlineEvaluationId: input.id ?? "eval-1",
      dailyCapUsd: input.cap ?? null,
      model: input.model,
      isFresh: input.isFresh,
    });
  return { world, check };
}

const DAY = onlineEvaluationBudgetId("eval-1");

describe("the budget check of an online evaluation", () => {
  describe("given its daily cap is reached", () => {
    it("stops it until the next UTC midnight", async () => {
      const { world, check } = gateway();
      world.spentUsd[DAY] = 1;

      expect(await check({ cap: 1 })).toEqual({
        decision: "stop",
        stop: { budget: { kind: "daily_cap" }, limitUsd: 1, spentUsd: 1, resumesAt: MIDNIGHT },
      });
    });

    it("lets it run once the day has ended, before the ledger is read again", async () => {
      const { world, check } = gateway();
      world.now = MIDNIGHT - 1_000;
      world.spentUsd[DAY] = 1;
      await check({ cap: 1 });

      world.now = MIDNIGHT + 1;

      expect(await check({ cap: 1 })).toEqual({ decision: "allow" });
      expect(world.reads).toHaveLength(1);
    });
  });

  describe("given a blocking budget with nothing left", () => {
    /** @scenario A spent blocking budget stops the evaluation */
    it.each(["PROJECT", "TEAM", "ORGANIZATION"] as const)(
      "names the %s budget and when it resets",
      async (scopeType) => {
        const { world, check } = gateway({ budgets: [blocking({ scopeType })] });
        world.spentUsd["bdg-1"] = 10.2;

        expect(await check()).toEqual({
          decision: "stop",
          stop: {
            budget: { kind: "budget", id: "bdg-1", name: "bdg-1 name", scope: scopeType },
            limitUsd: 10,
            spentUsd: 10.2,
            resumesAt: MONTH_END,
          },
        });
      },
    );

    /** @scenario The budget that lasts longest is the one named */
    it("names the monthly budget ahead of the spent day", async () => {
      const { world, check } = gateway({ budgets: [blocking()] });
      world.spentUsd = { [DAY]: 1, "bdg-1": 10 };

      expect(await check({ cap: 1 })).toMatchObject({ stop: { budget: { id: "bdg-1" } } });
    });

    /** @scenario A raised limit starts the evaluation again by itself */
    it("lets it run after the budget is raised", async () => {
      const { world, check } = gateway({ budgets: [blocking()] });
      world.spentUsd["bdg-1"] = 10;
      await check();

      world.budgets = [blocking({ limitUsd: 40 })];
      world.now += 10_000;

      expect(await check()).toEqual({ decision: "allow" });
    });
  });

  /** @scenario A budget that only warns never stops an evaluation */
  it("ignores a spent budget that only warns", async () => {
    const { world, check } = gateway({ budgets: [blocking({ onBreach: "WARN" })] });
    world.spentUsd["bdg-1"] = 99;

    expect(await check()).toEqual({ decision: "allow" });
  });

  /** @scenario A budget limited to one provider stops only evaluations judged on that provider */
  it("asks a one-provider budget only for a judge on that provider", async () => {
    const { world, check } = gateway({ budgets: [blocking({ providerKey: "mp-openai" })] });
    world.spentUsd["bdg-1"] = 10;

    expect(await check({ model: "openai/gpt-5-mini" })).toMatchObject({ decision: "stop" });
    expect(await check({ model: "anthropic/claude-haiku-5-5" })).toEqual({ decision: "allow" });
    expect(await check()).toEqual({ decision: "allow" });
  });

  describe("given many asks in a row", () => {
    async function readsPerTenSeconds(spentUsd: number): Promise<number> {
      const { world, check } = gateway();
      world.spentUsd[DAY] = spentUsd;
      for (let step = 0; step < 100; step += 1) {
        await check({ cap: 1 });
        world.now += 100;
      }
      return world.reads.length;
    }

    /** @scenario The ledger is read again after ten seconds, and after one second from half a limit on */
    it("reads every ten seconds below half, every second from half on", async () => {
      expect(await readsPerTenSeconds(0.4)).toBe(1);
      expect(await readsPerTenSeconds(0.5)).toBe(10);
      // Spent: nothing more runs, so there is nothing to catch early.
      expect(await readsPerTenSeconds(1)).toBe(1);
    });

    /** @scenario A check can ask for a reading taken now */
    it("reads at once when a fresh reading is asked for, and never answers from the last one", async () => {
      const { world, check } = gateway();
      await check({ cap: 1 });
      world.spentUsd[DAY] = 1;

      expect(await check({ cap: 1 })).toEqual({ decision: "allow" });
      expect(await check({ cap: 1, isFresh: true })).toMatchObject({ decision: "stop" });

      world.readable = false;
      expect(await check({ cap: 1, isFresh: true })).toEqual({ decision: "unreadable" });
    });

    /** @scenario A stop says when a limit could not be read */
    it("says so of a spent day while the budgets cannot be read", async () => {
      const { world, check } = gateway({ budgets: [blocking({ providerKey: "mp-openai" })] });
      world.spentUsd[DAY] = 1;
      const asked = { cap: 1, model: "openai/gpt-5-mini", isFresh: true };
      const stop = { decision: "stop", stop: { budget: { kind: "daily_cap" } } };

      world.providersReadable = false;
      expect(await check(asked)).toMatchObject({ ...stop, isPartial: true });

      world.providersReadable = true;
      const read = await check(asked);
      expect(read).toMatchObject(stop);
      expect(read).not.toHaveProperty("isPartial");
    });

    /** @scenario A check for a reading taken now does not take one already on its way */
    it("reads again once the read already running has answered", async () => {
      const { world, check } = gateway();
      let release = () => {};
      world.answerHeld = new Promise((resolve) => {
        release = resolve;
      });
      const ordinary = check({ cap: 1 });
      await vi.waitFor(() => expect(world.reads).toHaveLength(1));
      world.spentUsd[DAY] = 1;

      const fresh = [check({ cap: 1, isFresh: true }), check({ cap: 1, isFresh: true })];
      release();

      expect(await ordinary).toEqual({ decision: "allow" });
      expect(await Promise.all(fresh)).toMatchObject([{ decision: "stop" }, { decision: "stop" }]);
      expect(world.reads).toHaveLength(2);
    });

    /** @scenario Many evaluations in one project share one reading of the project's budgets */
    it("reads the project's budgets once for ten evaluations", async () => {
      const { world, check } = gateway({ budgets: [blocking()] });

      await Promise.all(Array.from({ length: 10 }, (_, index) => check({ id: `eval-${index}` })));

      expect(world.reads).toEqual([["bdg-1"]]);
    });
  });

  describe("given the ledger cannot be read", () => {
    /** @scenario The last reading decides when the ledger cannot be read */
    it("still stops an evaluation its last reading stopped", async () => {
      const { world, check } = gateway();
      world.spentUsd[DAY] = 1;
      await check({ cap: 1 });

      world.readable = false;
      world.now += 60_000;

      expect(await check({ cap: 1 })).toMatchObject({ decision: "stop" });
      expect(world.warnings).toEqual([expect.stringContaining("the last reading decides")]);
    });

    /** @scenario The last reading decides when the ledger cannot be read */
    it("keeps the reading that landed while a fresh one was waiting to be taken", async () => {
      const { world, check } = gateway();
      await check({ cap: 1 });
      world.now += 60_000;
      world.spentUsd[DAY] = 1;
      let release = () => {};
      world.answerHeld = new Promise((resolve) => {
        release = resolve;
      });
      world.reads.length = 0;
      const ordinary = check({ cap: 1 });
      await vi.waitFor(() => expect(world.reads).toHaveLength(1));

      world.readable = false;
      const fresh = check({ cap: 1, isFresh: true });
      release();

      expect(await ordinary).toMatchObject({ decision: "stop" });
      expect(await fresh).toEqual({ decision: "unreadable" });
      expect(await check({ cap: 1 })).toMatchObject({ decision: "stop" });
    });

    /** @scenario A ledger that cannot be read is not asked before every call */
    it("asks it once in ten seconds while it is down", async () => {
      const { world, check } = gateway();
      world.spentUsd[DAY] = 0.1;
      await check({ cap: 1 });
      world.readable = false;
      world.now += 60_000;
      world.reads.length = 0;

      for (let step = 0; step < 90; step += 1) {
        expect(await check({ cap: 1 })).toEqual({ decision: "allow" });
        world.now += 100;
      }

      expect(world.reads).toHaveLength(1);
    });

    /** @scenario A provider that cannot be looked up leaves the last reading deciding */
    it("still stops on a one-provider budget when the provider cannot be looked up", async () => {
      const { world, check } = gateway({ budgets: [blocking({ providerKey: "mp-openai" })] });
      world.spentUsd["bdg-1"] = 10;
      await check({ model: "openai/gpt-5-mini" });

      world.providersReadable = false;
      world.now += 60_000;

      expect(await check({ model: "openai/gpt-5-mini" })).toMatchObject({ decision: "stop" });
    });

    /** @scenario An evaluation runs when the ledger was never readable */
    it("answers unreadable and logs it", async () => {
      const { world, check } = gateway();
      world.readable = false;

      expect(await check({ cap: 1 })).toEqual({ decision: "unreadable" });
      expect(world.warnings).toEqual([expect.stringContaining("the run goes ahead")]);
    });
  });
});
