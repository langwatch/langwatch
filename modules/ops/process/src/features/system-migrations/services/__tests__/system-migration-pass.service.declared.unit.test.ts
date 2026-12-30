import { prismaDouble } from "@langwatch/test-harness/client-doubles/prisma";
import { defineMigrationStep } from "@langwatch/upgrade/step";
import {
  MemoryTenantStepLedgerRepository,
  MemoryTenantStepStateRepository,
  TenantStepSettleService,
} from "@langwatch/upgrade/step/tenant-state";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PostgresOpsRepositories } from "../../../../repositories/prisma/prisma.ops.repositories.ts";
import { NullQueueRepository } from "../../../../repositories/queue.repository.ts";
import { RedisMigrationLeaseRepository } from "../../../../repositories/redis/redis.migration-lease.repository.ts";
import { SystemMigrationPassService } from "../system-migration-pass.service.ts";

const STEP = "prompt:seed-default-tags";
const LATER_STEP = "prompt:seed-later-tags";

const everyOrganization = {
  findTenantIdsAfter: async ({ cursor }: { cursor: string | null }) =>
    cursor === null ? ["org-1", "org-2"] : [],
};

function declaredPass({
  held,
  tenantConcurrency,
  onMigrate = async () => {},
}: {
  held: Set<string>;
  tenantConcurrency?: number;
  onMigrate?: (tenantId: string) => Promise<void>;
}) {
  const step = defineMigrationStep({
    id: STEP,
    kind: "tenant",
    mode: "background",
    description: "Seeds the default prompt tags into every organization.",
    tenants: "organization",
    title: "Default prompt tags",
    requiresOperatorConfirmation: false,
    runsAutomaticallyOnSelfHosted: true,
    enrolledAutomatically: true,
    migrateTenant: async ({ tenantId }) => {
      await onMigrate(tenantId);
      return held.has(tenantId)
        ? { status: "migrated", report: null, heldReason: "pending" }
        : { status: "finalized" };
    },
  });
  const newbornSweep = vi.fn(async () => {});
  const state = MemoryTenantStepStateRepository.create();
  const ledger = MemoryTenantStepLedgerRepository.create();
  const passes = SystemMigrationPassService.create({
    repositories: {
      ...PostgresOpsRepositories.create({ prisma: prismaDouble({}) }),
      migrationLease: RedisMigrationLeaseRepository.create({ redis: null }),
      queues: NullQueueRepository.create(),
      organizationTenants: { ...everyOrganization, pendingFor: () => everyOrganization },
    },
    isSaaS: () => false,
    newbornSweep,
    ...(tenantConcurrency === undefined ? {} : { tenantConcurrency }),
    declared: {
      steps: () => [step],
      state,
      settle: TenantStepSettleService.create({ state, ledger }),
    },
  });
  return { passes, ledger, state, newbornSweep };
}

/** Redis reachable: every claim is granted. Without this the lease has no Redis at all. */
function redisAnswers(): void {
  vi.spyOn(RedisMigrationLeaseRepository.prototype, "acquire").mockResolvedValue(true);
  vi.spyOn(RedisMigrationLeaseRepository.prototype, "renew").mockResolvedValue(true);
  vi.spyOn(RedisMigrationLeaseRepository.prototype, "release").mockResolvedValue();
}

/** Cloud with no organization enrolled in either step; the second one ships a release later. */
function cloudPassWithLaterStep() {
  const migrated: string[] = [];
  const steps = [STEP, LATER_STEP].map((id) =>
    defineMigrationStep({
      id,
      kind: "tenant",
      mode: "background",
      description: "Records which organizations it ran for.",
      tenants: "organization",
      title: id,
      requiresOperatorConfirmation: false,
      runsAutomaticallyOnSelfHosted: true,
      enrolledAutomatically: true,
      migrateTenant: async ({ tenantId }) => {
        migrated.push(`${id} ${tenantId}`);
        return { status: "finalized" };
      },
    }),
  );
  const state = MemoryTenantStepStateRepository.create();
  const ledger = MemoryTenantStepLedgerRepository.create();
  const repositories = PostgresOpsRepositories.create({ prisma: prismaDouble({}) });
  vi.spyOn(
    repositories.migrationEnrollments,
    "findEnrolledOrganizationIdsByMigration",
  ).mockResolvedValue(new Map());
  const passes = SystemMigrationPassService.create({
    repositories: {
      ...repositories,
      migrationLease: RedisMigrationLeaseRepository.create({ redis: null }),
      queues: NullQueueRepository.create(),
      organizationTenants: { ...everyOrganization, pendingFor: () => everyOrganization },
    },
    isSaaS: () => true,
    newbornSweep: async () => {},
    declared: {
      steps: () => steps,
      state,
      settle: TenantStepSettleService.create({ state, ledger }),
    },
  });
  return { passes, state, migrated };
}

describe("SystemMigrationPassService's declared tenant steps", () => {
  afterEach(() => vi.restoreAllMocks());

  describe("given Cloud organizations that finished one step before another shipped", () => {
    /** @scenario "An organization that finished one step still gets a step added later" */
    it("runs only the later step for them, with no organization enrolled", async () => {
      redisAnswers();
      const { passes, state, migrated } = cloudPassWithLaterStep();
      for (const tenantId of ["org-1", "org-2"]) {
        await state.upsertRecord({
          migrationName: STEP,
          tenantId,
          status: "finalized",
          report: null,
        });
      }

      await passes.runPass({});

      expect(migrated.toSorted()).toEqual([`${LATER_STEP} org-1`, `${LATER_STEP} org-2`]);
    });
  });

  describe("given a pass holds one of a declared tenant step's tenants", () => {
    /** @scenario "A migration pass settles the declared tenant steps it drove" */
    it("leaves the step's ledger row pending, and settles it once no tenant is held", async () => {
      redisAnswers();
      const held = new Set(["org-2"]);
      const { passes, ledger } = declaredPass({ held });

      await passes.runPass({});
      expect(ledger.isSettled({ id: STEP })).toBe(false);

      held.clear();
      await passes.runPass({});
      expect(ledger.isSettled({ id: STEP })).toBe(true);
    });
  });

  describe("given a worker allowed one tenant at once", () => {
    /** @scenario "A worker moves no more tenants at once than its setting allows" */
    it("starts the next tenant only when the one before it is done", async () => {
      redisAnswers();
      const seen: string[] = [];
      const { passes } = declaredPass({
        held: new Set(),
        tenantConcurrency: 1,
        onMigrate: async (tenantId) => {
          seen.push(`start ${tenantId}`);
          await new Promise((resolve) => setTimeout(resolve, 5));
          seen.push(`end ${tenantId}`);
        },
      });

      await passes.runPass({});

      expect(seen).toEqual(["start org-1", "end org-1", "start org-2", "end org-2"]);
    });
  });

  describe("given a worker allowed zero tenants at once", () => {
    /** @scenario "Zero tenants at once pauses the passes and leaves the steps pending" */
    it("moves no tenant, leaves the step pending, and still sweeps newborns", async () => {
      redisAnswers();
      const onMigrate = vi.fn(async () => {});
      const { passes, ledger, newbornSweep } = declaredPass({
        held: new Set(),
        tenantConcurrency: 0,
        onMigrate,
      });

      const summary = await passes.runPass({});

      expect(onMigrate).not.toHaveBeenCalled();
      expect(summary.tenantsSeen).toBe(0);
      expect(ledger.isSettled({ id: STEP })).toBe(false);
      expect(newbornSweep).toHaveBeenCalledOnce();
    });

    /** @scenario "An operator's run for one organization still runs while passes are paused" */
    it("still runs the step for the organization an operator names", async () => {
      redisAnswers();
      const onMigrate = vi.fn(async () => {});
      const { passes } = declaredPass({ held: new Set(), tenantConcurrency: 0, onMigrate });

      await passes.runTargetedPass({ migrationName: STEP, organizationId: "org-1" });

      expect(onMigrate).toHaveBeenCalledExactlyOnceWith("org-1");
    });
  });

  describe("given one tenant finished earlier and Redis is now down", () => {
    /** @scenario "A pending tenant step keeps waking passes until it settles" */
    it("leaves the step pending, keeps asking for passes, and settles once Redis is back", async () => {
      const { passes, ledger, state } = declaredPass({ held: new Set() });
      await state.upsertRecord({
        migrationName: STEP,
        tenantId: "org-1",
        status: "finalized",
        report: null,
      });

      await passes.runPass({});
      expect(ledger.isSettled({ id: STEP })).toBe(false);
      expect(await passes.hasTenantAwaitingRedrive()).toBe(true);

      redisAnswers();
      await passes.runPass({});
      expect(ledger.isSettled({ id: STEP })).toBe(true);
      expect(await passes.hasTenantAwaitingRedrive()).toBe(false);
    });
  });
});
