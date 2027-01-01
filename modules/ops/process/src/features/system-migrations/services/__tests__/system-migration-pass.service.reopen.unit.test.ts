/**
 * A pass opens the steps that reopen for a new project before it walks organizations.
 * @see specs/migration/system-migrations-runner.feature
 */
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

const REOPENS = "monitor:move-to-queries";
const STAYS = "prompt:seed-default-tags";
const ORGANIZATION = "org_acme";

const acme = {
  findTenantIdsAfter: async ({ cursor }: { cursor: string | null }) =>
    cursor === null ? [ORGANIZATION] : [],
};

/** Both steps finished for the organization; `reopen` stands in for the store's statement. */
async function passOver({
  reopen,
  oldWritersGone = true,
}: {
  reopen: (state: MemoryTenantStepStateRepository, names: readonly string[]) => Promise<number>;
  oldWritersGone?: boolean;
}) {
  vi.spyOn(RedisMigrationLeaseRepository.prototype, "acquire").mockResolvedValue(true);
  vi.spyOn(RedisMigrationLeaseRepository.prototype, "renew").mockResolvedValue(true);
  vi.spyOn(RedisMigrationLeaseRepository.prototype, "release").mockResolvedValue();
  const ran: string[] = [];
  const steps = [REOPENS, STAYS].map((id) =>
    defineMigrationStep({
      id,
      kind: "tenant",
      mode: "background",
      description: "Records which organizations it ran for.",
      tenants: "organization",
      title: id,
      needsOldWritersGone: true,
      requiresOperatorConfirmation: false,
      runsAutomaticallyOnSelfHosted: true,
      enrolledAutomatically: true,
      reopensForNewProject: id === REOPENS,
      migrateTenant: async ({ tenantId }) => {
        ran.push(`${id} ${tenantId}`);
        return { status: "finalized", report: { projects: 1 } };
      },
    }),
  );
  const state = MemoryTenantStepStateRepository.create();
  for (const migrationName of [REOPENS, STAYS]) {
    await state.upsertRecord({
      migrationName,
      tenantId: ORGANIZATION,
      status: "finalized",
      report: { projects: 0 },
    });
  }
  const asked: string[][] = [];
  const passes = SystemMigrationPassService.create({
    repositories: {
      ...PostgresOpsRepositories.create({ prisma: prismaDouble({}) }),
      migrationLease: RedisMigrationLeaseRepository.create({ redis: null }),
      queues: NullQueueRepository.create(),
      organizationTenants: {
        ...acme,
        pendingFor: () => acme,
        reopenForNewProjects: async ({ migrationNames }) => {
          asked.push([...migrationNames]);
          return reopen(state, migrationNames);
        },
      },
    },
    isSaaS: () => false,
    newbornSweep: async () => {},
    declared: {
      steps: () => steps,
      state,
      settle: TenantStepSettleService.create({
        state,
        ledger: MemoryTenantStepLedgerRepository.create(),
      }),
      oldWritersGoneFor: async () => oldWritersGone,
    },
  });
  return { passes, state, ran, asked };
}

const opens = async (state: MemoryTenantStepStateRepository, names: readonly string[]) => {
  for (const migrationName of names) {
    await state.upsertRecord({
      migrationName,
      tenantId: ORGANIZATION,
      status: "migrated",
      heldReason: "pending",
      report: { projects: 0 },
    });
  }
  return names.length;
};

describe("SystemMigrationPassService's steps that reopen for a new project", () => {
  afterEach(() => vi.restoreAllMocks());

  /** @scenario "A pass opens the steps that reopen for a new project before it walks organizations" */
  it("runs only the step that reopens again, in the same pass", async () => {
    const { passes, state, ran, asked } = await passOver({ reopen: opens });

    await passes.runPass({});

    expect(asked).toEqual([[REOPENS]]);
    expect(ran).toEqual([`${REOPENS} ${ORGANIZATION}`]);
    await expect(
      state.getRecord({ migrationName: REOPENS, tenantId: ORGANIZATION }),
    ).resolves.toMatchObject({ status: "finalized", report: { projects: 1 } });
  });

  /** @scenario "A pass opens the steps that reopen for a new project before it walks organizations" */
  it("goes on with the pass when it cannot open them", async () => {
    const { passes, state, ran } = await passOver({
      reopen: async () => {
        throw new Error("canceling statement due to lock timeout");
      },
    });
    const other = { migrationName: STAYS, tenantId: ORGANIZATION };
    await state.upsertRecord({ ...other, status: "parked", report: null });

    await passes.runPass({});

    expect(ran).toEqual([`${STAYS} ${ORGANIZATION}`]);
  });

  /** @scenario "A first project wakes the re-drive when nothing else waits" */
  it("wakes the re-drive for a first project, and only until its step ran", async () => {
    let hasFirstProject = false;
    const { passes, ran } = await passOver({
      reopen: async (state, names) => {
        if (!hasFirstProject) return 0;
        hasFirstProject = false;
        return opens(state, names);
      },
    });
    await passes.runPass({});
    await expect(passes.hasTenantAwaitingRedrive()).resolves.toBe(false);

    hasFirstProject = true;
    await expect(passes.hasTenantAwaitingRedrive()).resolves.toBe(true);
    await passes.runPass({});

    expect(ran).toEqual([`${REOPENS} ${ORGANIZATION}`]);
    await expect(passes.hasTenantAwaitingRedrive()).resolves.toBe(false);
  });

  /** @scenario "A first project wakes the re-drive when nothing else waits" */
  it("asks again at the next re-drive when the records could not be read", async () => {
    const answers = [
      async () => Promise.reject(new Error("canceling statement due to lock timeout")),
      async () => 1,
    ];
    const { passes } = await passOver({ reopen: async () => (await answers.shift()?.()) ?? 0 });

    await expect(passes.hasTenantAwaitingRedrive()).resolves.toBe(false);
    await expect(passes.hasTenantAwaitingRedrive()).resolves.toBe(true);
  });

  /** @scenario "A step that waits for an older image opens nothing yet" */
  it("opens nothing while an older image is live", async () => {
    const { passes, ran, asked } = await passOver({ reopen: opens, oldWritersGone: false });

    await passes.runPass({});

    expect(asked).toEqual([]);
    expect(ran).toEqual([]);
  });
});
