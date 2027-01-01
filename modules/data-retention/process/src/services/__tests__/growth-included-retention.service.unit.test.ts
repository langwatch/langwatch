/**
 * @vitest-environment node
 * @see modules/data-retention/specs/growth-included-storage-existing-plans.feature
 */
import { setTimeout as sleep } from "node:timers/promises";

import {
  retentionCategories,
  type RetentionCategory,
  type ScopeAssignment,
} from "@langwatch/data-retention-contract";
import {
  type ActiveSubscriptionFact,
  type BillingApi,
  GROWTH_SEAT_PLAN_TYPES,
  PlanTypes,
} from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi, Plan, PlanSource } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi, FeatureFlagState } from "@langwatch/feature-flag-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  createDataRetentionTestProjectScopes,
  MemoryRetentionDirectory,
  retentionTestGraph,
} from "../../app/__tests__/data-retention.fixture.ts";
import { MemoryDataRetentionRepositories } from "../../repositories/memory/memory.data-retention.repositories.ts";
import { MemoryRetroactiveRetentionRepository } from "../../repositories/memory/memory.retroactive-retention.repository.ts";
import { GrowthIncludedRetentionService } from "../growth-included-retention.service.ts";
import { RetentionChangeHistoryService } from "../retention-change-history.service.ts";
import { StoredRetentionHoldService } from "../stored-retention-hold.service.ts";
import { type AuditEntry, auditLogOf } from "./audit-log.fixture.ts";

const organizationId = retentionTestGraph.organizationId ?? "";
const { projectId, teamId } = retentionTestGraph;
const ORGANIZATION: ScopeAssignment = { scopeType: "ORGANIZATION", scopeId: organizationId };

/** The organization's own sign-up, long before any setting. */
const SIGN_UP: AuditEntry = { action: "organization.createAndAssign", at: 1_000, projectId: null };

function changeOf(action: string, scope: ScopeAssignment): AuditEntry {
  return { action, args: { projectId, scope, category: "traces" } };
}

function planFrom(planSource: PlanSource): Plan {
  return {
    planSource,
    type: "GROWTH",
    name: "Growth",
    free: planSource === "free",
    maxMembers: 5,
    maxMembersLite: 0,
    maxMembersDeveloper: 0,
    maxMessagesPerMonth: 0,
    canPublish: true,
    prices: { USD: 0, EUR: 0 },
  };
}

/** Active subscriptions, the newest first, as billing answers them. */
function active(...plans: ActiveSubscriptionFact["plan"][]): ActiveSubscriptionFact[] {
  return plans.map((plan) => ({ plan, pausedForPayment: false }));
}

function setup({
  entries = [SIGN_UP],
  subscriptions = active("GROWTH_SEAT_EUR_MONTHLY"),
  planSource = "subscription",
  hold = "on",
}: {
  entries?: readonly AuditEntry[];
  subscriptions?: readonly ActiveSubscriptionFact[];
  planSource?: PlanSource;
  hold?: FeatureFlagState;
} = {}) {
  const retroactive = MemoryRetroactiveRetentionRepository.create();
  const repositories = {
    ...MemoryDataRetentionRepositories.create(),
    directory: MemoryRetentionDirectory.create(),
    projectScopes: createDataRetentionTestProjectScopes(),
    retroactive,
  };
  const { policies } = repositories;
  const flag = { state: hold };
  const { logger, lines } = createTestLogger();
  const service = GrowthIncludedRetentionService.create({
    billing: createApiFixture<BillingApi>({ findActiveSubscriptions: async () => subscriptions }),
    entitlement: createApiFixture<EntitlementApi>({
      getActivePlan: async () => planFrom(planSource),
    }),
    history: RetentionChangeHistoryService.create({ auditLog: auditLogOf(entries) }),
    hold: StoredRetentionHoldService.create({
      featureFlags: createApiFixture<FeatureFlagApi>({
        resolveEnabledState: async () => flag.state,
      }),
      targets: retroactive,
    }),
    repositories,
    logger,
  });
  const save = (input: { scope?: ScopeAssignment; category?: RetentionCategory; days: number }) =>
    policies.upsertForScope({
      organizationId,
      scope: input.scope ?? ORGANIZATION,
      category: input.category ?? "traces",
      retentionDays: input.days,
    });
  const saveAll = async (days: number) => {
    for (const category of retentionCategories) await save({ category, days });
  };
  const daysOf = async (scope: ScopeAssignment = ORGANIZATION) =>
    Object.fromEntries(
      (await policies.findAllInOrganization({ organizationId }))
        .filter((row) => row.scopeType === scope.scopeType && row.scopeId === scope.scopeId)
        .map((row) => [row.category, row.retentionDays]),
    );
  const visit = () => service.migrateTenant({ tenantId: organizationId });
  return { repositories, policies, retroactive, flag, lines, save, saveAll, daysOf, visit };
}

const INCLUDED = { traces: 91, scenarios: 91, experiments: 91 };
const STARTED_ON = { traces: 49, scenarios: 49, experiments: 49 };

/** One info line with these fields and no other, beside what the logger itself stamps. */
function infoLine(fields: Record<string, unknown>) {
  return {
    level: 30,
    time: expect.any(Number),
    pid: expect.any(Number),
    hostname: expect.any(String),
    msg: expect.any(String),
    ...fields,
  };
}

/** Left alone for good: settled, nothing written, one line with the id and the reason only. */
async function expectLeftAlone(
  world: ReturnType<typeof setup>,
  { reason, days }: { reason: string; days: Record<string, number> },
): Promise<void> {
  await expect(world.visit()).resolves.toMatchObject({
    status: "finalized",
    report: { skipped: reason },
  });
  await expect(world.daysOf()).resolves.toEqual(days);
  expect([...world.lines]).toEqual([infoLine({ organizationId, reason })]);
}

describe("given an organization on a live Growth subscription", () => {
  describe("when it has no storage setting of its own", () => {
    /** @scenario "An organization without a storage setting gets the included time" */
    /** @scenario "Each organization leaves one log line" */
    it("saves the included time for every category and logs the days once", async () => {
      const world = setup();
      await world.repositories.cache.set(projectId, STARTED_ON);

      await expect(world.visit()).resolves.toMatchObject({ status: "finalized" });

      await expect(world.daysOf()).resolves.toEqual(INCLUDED);
      await expect(world.repositories.cache.get(projectId)).resolves.toEqual({ kind: "miss" });
      expect([...world.lines]).toEqual([
        infoLine({
          organizationId,
          saved: retentionCategories.map((category) => ({ category, oldDays: null, newDays: 91 })),
        }),
      ]);
    });
  });

  describe("when it still has the 49 days its plan started on", () => {
    /** @scenario "The time a plan started on is raised to the included time" */
    it("raises every category and logs the old days", async () => {
      const world = setup();
      await world.saveAll(49);

      await expect(world.visit()).resolves.toMatchObject({
        status: "finalized",
        report: { saved: [{ oldDays: 49, newDays: 91 }, { oldDays: 49 }, { oldDays: 49 }] },
      });

      await expect(world.daysOf()).resolves.toEqual(INCLUDED);
    });
  });

  describe("when it keeps other times", () => {
    /** @scenario "Any other time on the organization stays" */
    it("leaves shorter and longer settings as they were", async () => {
      const world = setup();
      await world.save({ category: "traces", days: 7 });
      await world.save({ category: "scenarios", days: 63 });
      await world.save({ category: "experiments", days: 182 });

      await expectLeftAlone(world, {
        reason: "nothing_to_change",
        days: { traces: 7, scenarios: 63, experiments: 182 },
      });
    });

    /** @scenario "Only the categories without a chosen time are raised" */
    it("raises the 49 days beside 63 and 35 chosen ones, and only those", async () => {
      const world = setup();
      await world.save({ category: "traces", days: 49 });
      await world.save({ category: "scenarios", days: 63 });
      await world.save({ category: "experiments", days: 35 });

      await expect(world.visit()).resolves.toMatchObject({
        report: { saved: [{ category: "traces", oldDays: 49, newDays: 91 }] },
      });

      await expect(world.daysOf()).resolves.toEqual({ traces: 91, scenarios: 63, experiments: 35 });
    });

    /** @scenario "Only the categories without a chosen time are raised" */
    it("leaves 35 days and data kept forever, and fills only what has no setting", async () => {
      const world = setup();
      await world.save({ category: "traces", days: 35 });
      await world.save({ category: "scenarios", days: 0 });

      await world.visit();

      await expect(world.daysOf()).resolves.toEqual({ traces: 35, scenarios: 0, experiments: 91 });
    });
  });

  describe("when it chose times for a project and a team", () => {
    /** @scenario "Settings on a project or a team stay" */
    it("gives the organization the included time and keeps theirs", async () => {
      const project: ScopeAssignment = { scopeType: "PROJECT", scopeId: projectId };
      const team: ScopeAssignment = { scopeType: "TEAM", scopeId: teamId };
      const world = setup({
        entries: [
          SIGN_UP,
          changeOf("dataRetention.setForScope", project),
          changeOf("dataRetention.setForScope", team),
          changeOf("dataRetention.removeForScope", team),
          { action: "dataRetention.triggerRetroactiveUpdate", args: { projectId } },
        ],
      });
      await world.save({ scope: project, days: 63 });
      await world.save({ scope: team, days: 49 });

      await world.visit();

      await expect(world.daysOf()).resolves.toEqual(INCLUDED);
      await expect(world.daysOf(project)).resolves.toEqual({ traces: 63 });
      await expect(world.daysOf(team)).resolves.toEqual({ traces: 49 });
    });
  });

  describe("when the audit log shows it touched the organization's storage time", () => {
    /** @scenario "An organization that touched its storage setting is left alone" */
    it.each([
      "dataRetention.setForScope",
      "dataRetention.setBilledForScope",
      "dataRetention.removeForScope",
    ])("leaves 49 days and a missing setting alone after %s", async (action) => {
      const entries = [SIGN_UP, changeOf(action, ORGANIZATION)];
      const withSetting = setup({ entries });
      await withSetting.saveAll(49);

      await expectLeftAlone(withSetting, {
        reason: "organization_changed_storage",
        days: STARTED_ON,
      });
      await expectLeftAlone(setup({ entries }), {
        reason: "organization_changed_storage",
        days: {},
      });
    });

    /** @scenario "An organization that touched its storage setting is left alone" */
    it("finds a change behind more entries than one read answers", async () => {
      const busy = Array.from({ length: 1_000 }, () => ({ action: "project.update", at: 1_500 }));
      const world = setup({
        entries: [SIGN_UP, ...busy, changeOf("dataRetention.removeForScope", ORGANIZATION)],
      });

      await expectLeftAlone(world, { reason: "organization_changed_storage", days: {} });
    });
  });

  describe("when the audit log cannot answer", () => {
    /** @scenario "An organization the audit log cannot answer for is left alone" */
    it("leaves it alone when the log holds nothing about it", async () => {
      await expectLeftAlone(setup({ entries: [] }), { reason: "audit_log_empty", days: {} });
    });

    /** @scenario "An organization the audit log cannot answer for is left alone" */
    it("leaves it alone when the log starts after the setting was saved", async () => {
      const world = setup({ entries: [{ ...SIGN_UP, at: 4_000_000_000_000 }] });
      await world.saveAll(49);

      await expectLeftAlone(world, { reason: "audit_log_starts_later", days: STARTED_ON });
    });

    /** @scenario "An organization the audit log cannot answer for is left alone" */
    it("leaves it alone when 49 days were saved again with no entry", async () => {
      const world = setup();
      await world.saveAll(49);
      await sleep(1_050);
      await world.save({ category: "scenarios", days: 49 });

      await expectLeftAlone(world, { reason: "change_not_in_audit_log", days: STARTED_ON });
    });

    /** @scenario "An organization the audit log cannot answer for is left alone" */
    it("leaves it alone when a setting was saved and is gone with no entry", async () => {
      const world = setup();
      vi.spyOn(world.repositories.applyStatus, "findForOrganization").mockResolvedValue([
        { ...ORGANIZATION, changedAt: 5_000, appliedAt: null },
      ]);

      await expectLeftAlone(world, { reason: "change_not_in_audit_log", days: {} });
    });

    /** @scenario "An organization the audit log cannot answer for is left alone" */
    it.each([
      { action: "dataRetention.setForScope", args: { "...": "[truncated]" } },
      { ...changeOf("dataRetention.setForScope", ORGANIZATION), projectId: null },
    ])("leaves it alone when an entry does not say what it changed", async (entry) => {
      const world = setup({ entries: [SIGN_UP, entry] });

      await expectLeftAlone(world, { reason: "audit_entry_unclear", days: {} });
    });
  });

  describe("when its data is on its own ClickHouse server", () => {
    /** @scenario "An organization on its own ClickHouse server is left alone" */
    it("leaves it alone, known by its route or by its project", async () => {
      const byRoute = setup();
      byRoute.retroactive.privateOrganizations = [organizationId];
      const byProject = setup();
      byProject.retroactive.privateProjects.set(projectId, organizationId);

      await expectLeftAlone(byRoute, { reason: "own_clickhouse_server", days: {} });
      await expectLeftAlone(byProject, { reason: "own_clickhouse_server", days: {} });
    });
  });
});

const GROWTH_PLANS: readonly PlanTypes[] = [PlanTypes.GROWTH, ...GROWTH_SEAT_PLAN_TYPES];
const OTHER_PLANS = Object.values(PlanTypes).filter((plan) => !GROWTH_PLANS.includes(plan));
const OTHER_PAID_PLANS = OTHER_PLANS.filter((plan) => plan !== PlanTypes.FREE);

describe("given the active subscriptions of an organization", () => {
  /** @scenario "Every Growth subscription counts" */
  it.each([
    ...GROWTH_PLANS.map((plan) => ({ name: plan, subscriptions: active(plan) })),
    { name: "GROWTH and a newer FREE", subscriptions: active("FREE", "GROWTH") },
    { name: "GROWTH and an older FREE", subscriptions: active("GROWTH", "FREE") },
    {
      name: "a paid Growth beside an unpaid one",
      subscriptions: [{ plan: "GROWTH" as const, pausedForPayment: true }, ...active("GROWTH")],
    },
  ])("gives the included time to $name", async ({ subscriptions }) => {
    const world = setup({ subscriptions });
    await world.saveAll(49);

    await expect(world.visit()).resolves.toMatchObject({ status: "finalized" });
    await expect(world.daysOf()).resolves.toEqual(INCLUDED);
  });

  /** @scenario "Only a live Growth subscription counts" */
  it.each([...OTHER_PLANS, "other" as const])("leaves %s alone", async (plan) => {
    const world = setup({ subscriptions: active(plan) });
    await world.saveAll(49);

    await expectLeftAlone(world, { reason: "no_live_growth_subscription", days: STARTED_ON });
  });

  /** @scenario "Only a live Growth subscription counts" */
  it.each(["free", "license"] as const)(
    "leaves one without an active subscription alone, its plan from %s",
    async (planSource) => {
      const world = setup({ subscriptions: [], planSource });
      await world.saveAll(49);

      await expectLeftAlone(world, { reason: "no_live_growth_subscription", days: STARTED_ON });
    },
  );

  /** @scenario "Another paid plan, a licence or an unpaid subscription leaves it alone" */
  it.each([...OTHER_PAID_PLANS, "other" as const])(
    "leaves Growth beside %s alone, newer or older",
    async (plan) => {
      for (const subscriptions of [active(plan, "GROWTH"), active("GROWTH", plan)]) {
        const world = setup({ subscriptions });
        await world.saveAll(49);

        await expectLeftAlone(world, { reason: "other_paid_subscription", days: STARTED_ON });
      }
    },
  );

  /** @scenario "Another paid plan, a licence or an unpaid subscription leaves it alone" */
  it("leaves it alone when its plan comes from a licence", async () => {
    const world = setup({ planSource: "license" });
    await world.saveAll(49);

    await expectLeftAlone(world, { reason: "plan_from_licence", days: STARTED_ON });
  });

  /** @scenario "Another paid plan, a licence or an unpaid subscription leaves it alone" */
  it("leaves it alone when Growth is paused because it was not paid", async () => {
    const world = setup({ subscriptions: [{ plan: "GROWTH", pausedForPayment: true }] });
    await world.saveAll(49);

    await expectLeftAlone(world, { reason: "growth_subscription_unpaid", days: STARTED_ON });
  });
});

describe("given a visit that stops halfway", () => {
  /** @scenario "A visit that fails is finished by the next one" */
  it("saves no category when the second save fails, and all of them at the next visit", async () => {
    const world = setup();
    await world.saveAll(49);
    const write = world.policies.upsertForScope.bind(world.policies);
    const spy = vi
      .spyOn(world.policies, "upsertForScope")
      .mockImplementationOnce(write)
      .mockRejectedValueOnce(new Error("connection lost"));

    await expect(world.visit()).rejects.toThrow("connection lost");
    expect(spy).toHaveBeenCalledTimes(2);
    await expect(world.daysOf()).resolves.toEqual(STARTED_ON);

    await expect(world.visit()).resolves.toMatchObject({ status: "finalized" });
    await expect(world.daysOf()).resolves.toEqual(INCLUDED);
  });

  /** @scenario "A visit that fails is finished by the next one" */
  it("clears the cached setting at the next visit when the first could not", async () => {
    const world = setup();
    await world.saveAll(49);
    const clear = vi
      .spyOn(world.repositories.cache, "delete")
      .mockRejectedValueOnce(new Error("cache unreachable"));

    await expect(world.visit()).rejects.toThrow("cache unreachable");
    await expect(world.daysOf()).resolves.toEqual(INCLUDED);
    clear.mockClear();

    await expect(world.visit()).resolves.toMatchObject({
      status: "finalized",
      report: { skipped: "nothing_to_change" },
    });
    expect(clear).toHaveBeenCalledWith(projectId);
  });
});

describe("given the switch does not hold rewrites of stored data", () => {
  /** @scenario "The step waits while the switch does not hold rewrites" */
  it.each(["off", "unreadable"] as const)(
    "changes nothing while it is %s, and finishes once it is on",
    async (state) => {
      const world = setup({ hold: state });
      await world.saveAll(49);

      await expect(world.visit()).resolves.toMatchObject({
        status: "migrated",
        heldReason: "pending",
      });
      await expect(world.daysOf()).resolves.toEqual(STARTED_ON);
      expect([...world.lines]).toEqual([
        infoLine({ organizationId, reason: "stored_rewrites_not_held" }),
      ]);

      world.flag.state = "on";
      await expect(world.visit()).resolves.toMatchObject({ status: "finalized" });
      await expect(world.daysOf()).resolves.toEqual(INCLUDED);
    },
  );
});

describe("given the step already visited the organization", () => {
  /** @scenario "A second visit changes nothing" */
  it("writes nothing on a second visit", async () => {
    const world = setup();
    await world.saveAll(49);
    await expect(world.visit()).resolves.toMatchObject({ status: "finalized" });
    const before = await world.policies.findAllInOrganization({ organizationId });

    await expect(world.visit()).resolves.toMatchObject({
      status: "finalized",
      report: { skipped: "nothing_to_change" },
    });

    await expect(world.policies.findAllInOrganization({ organizationId })).resolves.toEqual(before);
  });
});

describe("given the customer saves a time while the step runs", () => {
  /** @scenario "A setting saved while the step runs wins" */
  it.each([{ started: 49 }, { started: undefined }])(
    "keeps the customer's 35 days over a setting of $started",
    async ({ started }) => {
      const world = setup();
      if (started) await world.saveAll(started);
      const read = world.policies.findAllInOrganization.bind(world.policies);
      vi.spyOn(world.policies, "findAllInOrganization").mockImplementationOnce(async (input) => {
        const settings = await read(input);
        await world.saveAll(35);
        return settings;
      });

      await expect(world.visit()).resolves.toMatchObject({
        status: "finalized",
        report: { skipped: "changed_meanwhile" },
      });

      await expect(world.daysOf()).resolves.toEqual({ traces: 35, scenarios: 35, experiments: 35 });
    },
  );
});
