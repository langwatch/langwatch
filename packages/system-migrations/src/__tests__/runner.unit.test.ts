import { type Instant, nowInstant, Temporal } from "@langwatch/time";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MigrationLeaseRepository } from "../lease.repository.ts";
import {
  DEFAULT_PAUSE_WHILE_QUEUED_ABOVE,
  heldNoticeLevel,
  type PassQueueRun,
  SystemMigrationRunnerService,
} from "../runner.service.ts";
import {
  SystemMigrationRecordNotFoundError,
  type SystemMigrationStateRepository,
} from "../state.repository.ts";
import type { SystemMigration } from "../system-migration.ts";
import type { TenantSource } from "../tenant-source.ts";
import {
  HELD_FAILED_AFTER,
  isHeldTenantFailed,
  type TenantMigrationOutcome,
  type TenantMigrationRecord,
} from "../types.ts";

class FakeStateRepository implements SystemMigrationStateRepository {
  records = new Map<string, TenantMigrationRecord>();

  private key(migrationName: string, tenantId: string): string {
    return `${migrationName}::${tenantId}`;
  }

  async hasFinalizedTenant({ migrationName }: { migrationName: string }): Promise<boolean> {
    return [...this.records.values()].some(
      (record) => record.migrationName === migrationName && record.status === "finalized",
    );
  }

  async getRecord({
    migrationName,
    tenantId,
  }: {
    migrationName: string;
    tenantId: string;
  }): Promise<TenantMigrationRecord> {
    const record = this.records.get(this.key(migrationName, tenantId));
    if (!record) throw new SystemMigrationRecordNotFoundError({ migrationName, tenantId });
    return record;
  }

  async findRecords({
    migrationName,
    tenantIds,
  }: {
    migrationName: string;
    tenantIds: readonly string[];
  }): Promise<TenantMigrationRecord[]> {
    return tenantIds.flatMap((tenantId) => {
      const record = this.records.get(this.key(migrationName, tenantId));
      return record ? [record] : [];
    });
  }

  async upsertRecord(record: TenantMigrationRecord): Promise<void> {
    this.records.set(this.key(record.migrationName, record.tenantId), record);
  }

  async upsertRecordUnlessRolledBack(record: TenantMigrationRecord): Promise<boolean> {
    const key = this.key(record.migrationName, record.tenantId);
    if (this.records.get(key)?.status === "rolled_back") return false;
    this.records.set(key, record);
    return true;
  }
}

class FakeLeaseRepository implements MigrationLeaseRepository {
  private readonly self = Symbol("lease-holder");
  private readonly holders: Map<string, symbol>;

  constructor(holders?: Map<string, symbol>) {
    this.holders = holders ?? new Map();
  }

  /** Two repositories over one holder table: two processes, one Redis. */
  static shared(): [FakeLeaseRepository, FakeLeaseRepository] {
    const holders = new Map<string, symbol>();
    return [new FakeLeaseRepository(holders), new FakeLeaseRepository(holders)];
  }

  async acquire({ name }: { name: string; ttlMs: number }): Promise<boolean> {
    const holder = this.holders.get(name);
    if (holder !== undefined && holder !== this.self) return false;
    this.holders.set(name, this.self);
    return true;
  }

  async renew({ name }: { name: string; ttlMs: number }): Promise<boolean> {
    return this.holders.get(name) === this.self;
  }

  async release({ name }: { name: string }): Promise<void> {
    if (this.holders.get(name) === this.self) this.holders.delete(name);
  }

  /** Hand one claim to somebody else, so its renewals come back false. */
  stealForAnotherProcess(name: string): void {
    this.holders.set(name, Symbol("other-process"));
  }

  heldNames(): string[] {
    return [...this.holders.keys()];
  }
}

function tenantSourceOf(ids: string[]): TenantSource {
  return {
    async findTenantIdsAfter({ cursor, limit }) {
      const start = cursor === null ? 0 : ids.indexOf(cursor) + 1;
      return ids.slice(start, start + limit);
    },
  };
}

function migrationOf(
  name: string,
  migrateTenant: SystemMigration["migrateTenant"],
): SystemMigration {
  return {
    name,
    title: name,
    description: name,
    requiresOperatorConfirmation: false,
    runsAutomaticallyOnSelfHosted: true,
    enrolledAutomatically: false,
    migrateTenant,
  };
}

const finalized: TenantMigrationOutcome = { status: "finalized" };

describe("SystemMigrationRunnerService", () => {
  let state: FakeStateRepository;

  beforeEach(() => {
    state = new FakeStateRepository();
  });

  describe("when two processes boot at the same moment", () => {
    /** @scenario "Each organization is claimed by one process at a time" */
    it("lets exactly one claim each organization while the other moves on", async () => {
      const [leaseA, leaseB] = FakeLeaseRepository.shared();
      const touched: string[] = [];
      const migration = migrationOf("m1", async ({ tenantId }) => {
        touched.push(tenantId);
        // Hold the lease across the other runner's whole attempt.
        await new Promise((resolve) => setTimeout(resolve, 20));
        return finalized;
      });
      const deps = {
        state,
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migration],
      };
      const runnerA = new SystemMigrationRunnerService({
        now: nowInstant,
        ...deps,
        lease: leaseA,
      });
      const runnerB = new SystemMigrationRunnerService({
        now: nowInstant,
        ...deps,
        lease: leaseB,
      });

      const [summaryA, summaryB] = await Promise.all([
        runnerA.runPass(),
        // Give runner A the first tick so the race is deterministic.
        new Promise((resolve) => setTimeout(resolve, 5)).then(() => runnerB.runPass()),
      ]);

      expect(summaryA.finalized).toBe(1);
      // B's pass ran - it did not stand down - but left "acme" to A.
      expect(summaryB.claimed).toBe(1);
      expect(summaryB.finalized).toBe(0);
      expect(touched).toEqual(["acme"]);
    });
  });

  describe("when several organizations are pending", () => {
    /** @scenario "A pass migrates several organizations at once" */
    it("works them concurrently, so one slow organization never holds up the rest", async () => {
      let inFlight = 0;
      let peak = 0;
      const completed: string[] = [];
      const migration = migrationOf("m1", async ({ tenantId }) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, tenantId === "org-00" ? 40 : 5));
        inFlight -= 1;
        completed.push(tenantId);
        return finalized;
      });
      const ids = Array.from({ length: 12 }, (_, i) => `org-${String(i).padStart(2, "0")}`);
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(ids),
        cohort: () => true,
        migrations: [migration],
      });

      const summary = await runner.runPass();

      expect(summary.finalized).toBe(12);
      expect(peak).toBeGreaterThan(1);
      // The LAST organization still finishes before the slow first one: a
      // pool keeps pulling past the straggler, where a chunked convoy would
      // hold the tail behind org-00's sleep.
      expect(completed.indexOf("org-11")).toBeLessThan(completed.indexOf("org-00"));
    });
  });

  describe("when a migration that declares no pacing limit fans out on a worker", () => {
    /** @scenario "A migration that declares no pacing limit is paced by default on the worker" */
    it("keeps at most the default plus a page of its own jobs outstanding and finishes every organization", async () => {
      const jobsPerTenant = 30;
      const ids = Array.from({ length: 2_000 }, (_, i) => `org-${String(i).padStart(4, "0")}`);
      const own = { outstanding: 0, peak: 0, rooms: [] as number[] };
      // The worker drains the list down to the room asked for before the next page starts.
      const list: PassQueueRun = {
        waitForRoom: async ({ maxOutstanding }) => {
          own.rooms.push(maxOutstanding);
          own.outstanding = Math.min(own.outstanding, maxOutstanding);
        },
      };
      const migration = migrationOf("m1", async () => {
        own.outstanding += jobsPerTenant;
        own.peak = Math.max(own.peak, own.outstanding);
        return finalized;
      });
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(ids),
        cohort: () => true,
        migrations: [migration],
        runListedWork: async ({ work }) => work(list),
      });

      const summary = await runner.runPass();

      expect(summary.finalized).toBe(ids.length);
      expect(own.rooms.every((room) => room === DEFAULT_PAUSE_WHILE_QUEUED_ABOVE)).toBe(true);
      expect(own.peak).toBeGreaterThan(DEFAULT_PAUSE_WHILE_QUEUED_ABOVE);
      expect(own.peak).toBeLessThanOrEqual(DEFAULT_PAUSE_WHILE_QUEUED_ABOVE + 100 * jobsPerTenant);
    });

    /** @scenario "A migration can wait for queue room inside one organization" */
    it("offers the migration a wait that holds at the pass's own limit between pages", async () => {
      const rooms: number[] = [];
      const list: PassQueueRun = {
        waitForRoom: async ({ maxOutstanding }) => {
          rooms.push(maxOutstanding);
        },
      };
      const migration = migrationOf("m1", async ({ waitForRoom }) => {
        await waitForRoom?.();
        await waitForRoom?.();
        return finalized;
      });
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migration],
        runListedWork: async ({ work }) => work(list),
      });

      const summary = await runner.runPass();

      expect(summary.finalized).toBe(1);
      // One wait before the page of organizations, then the two the migration asked for.
      expect(rooms).toEqual([
        DEFAULT_PAUSE_WHILE_QUEUED_ABOVE,
        DEFAULT_PAUSE_WHILE_QUEUED_ABOVE,
        DEFAULT_PAUSE_WHILE_QUEUED_ABOVE,
      ]);
    });

    it("leaves a pass without a queue list unpaced, as on the tasks process", async () => {
      const queuedJobs = vi.fn(async () => 1_000_000);
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme", "globex"]),
        cohort: () => true,
        migrations: [migrationOf("m1", async () => finalized)],
        queuedJobs,
      });

      const summary = await runner.runPass();

      expect(summary.finalized).toBe(2);
      expect(queuedJobs).not.toHaveBeenCalled();
    });
  });

  describe("when reading one tenant's state throws", () => {
    it("parks that tenant in the summary and finishes the rest of the pass", async () => {
      const failingState = new FakeStateRepository();
      const originalGetRecord = failingState.getRecord.bind(failingState);
      failingState.getRecord = async (args) => {
        if (args.tenantId === "acme") throw new Error("postgres blinked");
        return originalGetRecord(args);
      };
      const migrate = vi.fn(async () => finalized);
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state: failingState,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme", "globex", "initech"]),
        cohort: () => true,
        migrations: [migrationOf("m1", migrate)],
      });

      const summary = await runner.runPass();

      // The throw is contained in the pool worker: the pass resolves with a
      // summary (never rejects), the broken tenant counts as parked with no
      // record (still pending, retried next pass), and the others finalize.
      expect(summary.parked).toBe(1);
      expect(summary.finalized).toBe(2);
      expect(
        await failingState.getRecord({
          migrationName: "m1",
          tenantId: "globex",
        }),
      ).toMatchObject({ status: "finalized" });
    });
  });

  describe("when the cohort excludes a tenant", () => {
    /** @scenario "Cloud rollout processes only enrolled organizations" */
    it("processes cohort tenants and records nothing for the rest", async () => {
      const migrate = vi.fn(async () => finalized);
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme", "globex"]),
        cohort: ({ tenantId }) => tenantId === "acme",
        migrations: [migrationOf("m1", migrate)],
      });

      const summary = await runner.runPass();

      expect(migrate).toHaveBeenCalledTimes(1);
      expect(migrate).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "acme" }));
      expect(summary?.skipped).toBe(1);
      await expect(
        state.getRecord({ migrationName: "m1", tenantId: "globex" }),
      ).rejects.toBeInstanceOf(SystemMigrationRecordNotFoundError);
    });
  });

  describe("when a migration throws for one tenant", () => {
    /** @scenario "An organization that fails mid-migration is parked and retried" */
    it("parks that tenant with the error, continues the fleet, and retries next pass", async () => {
      let failures = 0;
      const migration = migrationOf("m1", async ({ tenantId }) => {
        if (tenantId === "acme" && failures === 0) {
          failures += 1;
          throw new Error("storage unavailable");
        }
        return finalized;
      });
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme", "globex"]),
        cohort: () => true,
        migrations: [migration],
      });

      const first = await runner.runPass();
      expect(first?.parked).toBe(1);
      expect(first?.finalized).toBe(1);
      const parked = await state.getRecord({
        migrationName: "m1",
        tenantId: "acme",
      });
      expect(parked.status).toBe("parked");
      expect(parked.report).toMatchObject({
        kind: "error",
        message: "storage unavailable",
      });

      const second = await runner.runPass();
      expect(second?.finalized).toBe(1);
      const healed = await state.getRecord({
        migrationName: "m1",
        tenantId: "acme",
      });
      expect(healed.status).toBe("finalized");
    });
  });

  describe("when a tenant was finalized on an earlier pass", () => {
    /** @scenario "A finalized organization is never processed again" */
    /** @scenario "A restart skips the tenants an earlier pass finalized" */
    it("skips it without calling the migration", async () => {
      await state.upsertRecord({
        migrationName: "m1",
        tenantId: "acme",
        status: "finalized",
        report: null,
      });
      const migrate = vi.fn(async () => finalized);
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migrationOf("m1", migrate)],
      });

      const summary = await runner.runPass();

      expect(migrate).not.toHaveBeenCalled();
      // Already done before this pass - counted apart from cohort skips, so
      // a run over only-finalized tenants still reads as done.
      expect(summary?.alreadyFinalized).toBe(1);
      expect(summary?.alreadyRolledBack).toBe(0);
      expect(summary?.skipped).toBe(0);
    });
  });

  describe("when an operator rolled a tenant back", () => {
    /** @scenario "An operator rolls a finalized organization back to its legacy path" */
    it("skips it, and keeps skipping it on later passes", async () => {
      await state.upsertRecord({
        migrationName: "m1",
        tenantId: "acme",
        status: "rolled_back",
        report: null,
      });
      const migrate = vi.fn(async () => finalized);
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migrationOf("m1", migrate)],
      });

      await runner.runPass();
      const summary = await runner.runPass();

      // The point of the status: without it the next pass would re-run a
      // migration whose proof still passes and undo the rollback.
      expect(migrate).not.toHaveBeenCalled();
      expect(summary?.alreadyRolledBack).toBe(1);
      expect((await state.getRecord({ migrationName: "m1", tenantId: "acme" })).status).toBe(
        "rolled_back",
      );
    });
  });

  describe("when an operator rolled back a tenant that was only migrated, never finalized", () => {
    /** @scenario "An operator rolls a migrated organization back to its legacy path" */
    it("skips it exactly as it would a rolled-back finalized tenant", async () => {
      await state.upsertRecord({
        migrationName: "m1",
        tenantId: "acme",
        status: "migrated",
        report: { diffs: ["budgets:view at org"] },
      });
      await state.upsertRecord({
        migrationName: "m1",
        tenantId: "acme",
        status: "rolled_back",
        report: { diffs: ["budgets:view at org"] },
      });
      const migrate = vi.fn(async () => finalized);
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migrationOf("m1", migrate)],
      });

      const summary = await runner.runPass();

      // A held (migrated) tenant is normally re-run every pass; rolled_back
      // pins it exactly like a rolled-back finalized tenant, whatever state
      // it came from.
      expect(migrate).not.toHaveBeenCalled();
      expect(summary?.alreadyRolledBack).toBe(1);
      expect((await state.getRecord({ migrationName: "m1", tenantId: "acme" })).status).toBe(
        "rolled_back",
      );
    });
  });

  describe("when an operator pins a tenant rolled_back while its migration is still running", () => {
    /** @scenario "A pass in flight cannot overwrite an operator's rollback" */
    it("discards the pass's outcome instead of overwriting the pin", async () => {
      // The interleaving: the pass reads "migrated", starts the (slow)
      // migration, and the operator pins the row before the outcome write.
      await state.upsertRecord({
        migrationName: "m1",
        tenantId: "acme",
        status: "migrated",
        report: { diffs: ["budgets:view at org"] },
      });
      const migration = migrationOf("m1", async () => {
        await state.upsertRecord({
          migrationName: "m1",
          tenantId: "acme",
          status: "rolled_back",
          report: { rolledBack: { by: "user_alex" } },
        });
        return finalized;
      });
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migration],
      });

      const summary = await runner.runPass();

      const record = await state.getRecord({
        migrationName: "m1",
        tenantId: "acme",
      });
      expect(record.status).toBe("rolled_back");
      expect(record.report).toEqual({ rolledBack: { by: "user_alex" } });
      // The pin won: nothing finalized, the tenant reads as skipped.
      expect(summary?.finalized).toBe(0);
      expect(summary?.skipped).toBe(1);
    });

    /** @scenario "A pass in flight cannot overwrite an operator's rollback" */
    it("never parks over the pin when the migration then throws", async () => {
      await state.upsertRecord({
        migrationName: "m1",
        tenantId: "acme",
        status: "migrated",
        report: null,
      });
      const migration = migrationOf("m1", async () => {
        await state.upsertRecord({
          migrationName: "m1",
          tenantId: "acme",
          status: "rolled_back",
          report: { rolledBack: { by: "user_alex" } },
        });
        throw new Error("storage gave out mid-pass");
      });
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migration],
      });

      await runner.runPass();

      // A `parked` row would be retried on the next pass and re-finalized -
      // the exact undo the pin exists to prevent.
      expect((await state.getRecord({ migrationName: "m1", tenantId: "acme" })).status).toBe(
        "rolled_back",
      );
    });
  });

  describe("when the previous attempt for a tenant parked", () => {
    /** @scenario "A background migration resumes from its persisted checkpoint" */
    it("hands the migration that record so it can finish stranded work", async () => {
      await state.upsertRecord({
        migrationName: "m1",
        tenantId: "acme",
        status: "parked",
        report: { kind: "error", message: "epoch bump failed" },
      });
      const migrate = vi.fn(async () => finalized);
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migrationOf("m1", migrate)],
      });

      await runner.runPass();

      expect(migrate).toHaveBeenCalledWith(
        expect.objectContaining({
          previous: expect.objectContaining({ status: "parked" }),
        }),
      );
    });
  });

  describe("when a claim is lost while one tenant is still migrating", () => {
    /** @scenario "The pass keeps its claim while one large organization migrates" */
    it("stops that tenant's remaining migrations and carries on with the rest", async () => {
      const lease = new FakeLeaseRepository();
      const touched: string[] = [];
      const migrationBody = async ({ tenantId, name }: { tenantId: string; name: string }) => {
        touched.push(`${name}:${tenantId}`);
        // Outlive the renew interval, then lose the claim to another driver
        // mid-tenant - the case a between-migrations renewal cannot detect.
        if (tenantId === "acme" && name === "m1") {
          lease.stealForAnotherProcess("tenant:acme");
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        return finalized;
      };
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease,
        tenants: tenantSourceOf(["acme", "globex"]),
        cohort: () => true,
        migrations: [
          migrationOf("m1", ({ tenantId }) => migrationBody({ tenantId, name: "m1" })),
          migrationOf("m2", ({ tenantId }) => migrationBody({ tenantId, name: "m2" })),
        ],
        leaseTtlMs: 50,
        leaseRenewIntervalMs: 5,
      });

      const summary = await runner.runPass();

      // The stolen claim stops "acme" before m2; "globex" is unaffected.
      expect(touched).toContain("m1:acme");
      expect(touched).not.toContain("m2:acme");
      expect(touched).toContain("m1:globex");
      expect(touched).toContain("m2:globex");
      expect(summary.tenantsSeen).toBe(2);
      await expect(
        state.getRecord({ migrationName: "m2", tenantId: "acme" }),
      ).rejects.toBeInstanceOf(SystemMigrationRecordNotFoundError);
    });
  });

  describe("when a migration reports disagreements", () => {
    it("holds the tenant as migrated with the report and re-runs it next pass", async () => {
      const outcomes: TenantMigrationOutcome[] = [
        { status: "migrated", report: { diffs: ["budgets:view at org"] } },
        finalized,
      ];
      let call = 0;
      const migration = migrationOf("m1", async () => {
        const outcome = outcomes[call];
        call += 1;
        if (!outcome) throw new Error("unexpected extra call");
        return outcome;
      });
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migration],
      });

      const first = await runner.runPass();
      expect(first?.held).toBe(1);
      const held = await state.getRecord({
        migrationName: "m1",
        tenantId: "acme",
      });
      expect(held.status).toBe("migrated");
      expect(held.report).toMatchObject({ diffs: ["budgets:view at org"] });

      const second = await runner.runPass();
      expect(second?.finalized).toBe(1);
    });
  });

  describe("when the pass is aborted", () => {
    it("stops between tenants and releases every claim", async () => {
      const controller = new AbortController();
      const lease = new FakeLeaseRepository();
      const migration = migrationOf("m1", async () => {
        controller.abort();
        return finalized;
      });
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease,
        tenants: tenantSourceOf(["acme", "globex"]),
        // Serial on purpose: with a wider pool "globex" is already in
        // flight before the abort lands, which is fine but not this test.
        tenantConcurrency: 1,
        cohort: () => true,
        migrations: [migration],
      });

      const summary = await runner.runPass({ signal: controller.signal });

      expect(summary?.tenantsSeen).toBe(1);
      await expect(
        state.getRecord({ migrationName: "m1", tenantId: "globex" }),
      ).rejects.toBeInstanceOf(SystemMigrationRecordNotFoundError);
      // Every claim released, aborted mid-pass or not.
      expect(lease.heldNames()).toEqual([]);
    });
  });

  describe("when a paced pass runs on a queue list of its own", () => {
    const stoppedDraining = new Error("Queue work stopped draining");

    function pacedRunner({
      tenants,
      waitForRoom,
    }: {
      tenants: TenantSource;
      waitForRoom: () => Promise<void>;
    }): SystemMigrationRunnerService {
      return new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants,
        cohort: () => true,
        migrations: [{ ...migrationOf("m1", async () => finalized), pauseWhileQueuedAbove: 10 }],
        runListedWork: ({ work }) => work({ waitForRoom }),
      });
    }

    /** @scenario "A paced pass leaves undrained queue work to the next pass but fails on a tenant fault" */
    it("completes the pass when the list stops draining", async () => {
      const runner = pacedRunner({
        tenants: tenantSourceOf(["acme"]),
        waitForRoom: () => Promise.reject(stoppedDraining),
      });

      const summary = await runner.runPass();

      expect(summary.tenantsSeen).toBe(0);
    });

    /** @scenario "A paced pass leaves undrained queue work to the next pass but fails on a tenant fault" */
    it("fails the pass when reading the next page of tenants fails", async () => {
      const unreadable = new Error("tenant source unreachable");
      const runner = pacedRunner({
        tenants: { findTenantIdsAfter: () => Promise.reject(unreadable) },
        waitForRoom: () => Promise.resolve(),
      });

      await expect(runner.runPass()).rejects.toBe(unreadable);
    });
  });

  describe("when the tenant source pages", () => {
    it("walks every page with the last id as the cursor", async () => {
      const ids = Array.from({ length: 250 }, (_, i) => `org-${String(i).padStart(3, "0")}`);
      const migrate = vi.fn(async () => finalized);
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(ids),
        cohort: () => true,
        migrations: [migrationOf("m1", migrate)],
      });

      const summary = await runner.runPass();

      expect(summary?.finalized).toBe(250);
      expect(migrate).toHaveBeenCalledTimes(250);
    });
  });

  describe("when a caller needs to know whether the pass moved anything", () => {
    /** @scenario "The runner drives passes until nothing advances" */
    it("counts a first record and a status change as advances", async () => {
      const outcomes: TenantMigrationOutcome[] = [
        { status: "migrated", report: { outstanding: 1 } },
        { status: "finalized" },
      ];
      const migration = migrationOf("m1", async () => {
        return outcomes.shift() ?? { status: "finalized" };
      });
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migration],
      });

      // Pending -> migrated: a tenant that had no record now has one.
      expect((await runner.runPass()).advanced).toBe(1);
      // migrated -> finalized: the transition a second pass exists to make.
      expect((await runner.runPass()).advanced).toBe(1);
    });

    /** @scenario "A recurring reconciliation does not loop forever" */
    it("counts nothing for a held tenant re-proved into the same status", async () => {
      const migration = migrationOf("m1", async () => ({
        status: "migrated" as const,
        report: { outstanding: ["still disagreeing"] },
      }));
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migration],
      });

      const first = await runner.runPass();
      const second = await runner.runPass();

      // The tenant is visited and written on BOTH passes - `held` cannot
      // tell them apart, which is exactly why `advanced` exists.
      expect(first.held).toBe(1);
      expect(second.held).toBe(1);
      expect(first.advanced).toBe(1);
      expect(second.advanced).toBe(0);
    });

    it("counts nothing for a tenant that parks the same way twice", async () => {
      const migration = migrationOf("m1", async () => {
        throw new Error("still broken");
      });
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migration],
      });

      expect((await runner.runPass()).advanced).toBe(1);
      // A permanently broken tenant must not keep a convergence loop alive.
      expect((await runner.runPass()).advanced).toBe(0);
    });

    /** @scenario "A pass in flight cannot overwrite an operator's rollback" */
    it("counts nothing for a tenant an operator has pinned rolled back", async () => {
      await state.upsertRecord({
        migrationName: "m1",
        tenantId: "acme",
        status: "rolled_back",
        report: null,
      });
      const migrate = vi.fn(async () => finalized);
      const runner = new SystemMigrationRunnerService({
        now: nowInstant,
        state,
        lease: new FakeLeaseRepository(),
        tenants: tenantSourceOf(["acme"]),
        cohort: () => true,
        migrations: [migrationOf("m1", migrate)],
      });

      const summary = await runner.runPass();

      // The pin is terminal, so no later pass in a loop re-claims the
      // tenant, and it never keeps the loop running either.
      expect(migrate).not.toHaveBeenCalled();
      expect(summary.alreadyRolledBack).toBe(1);
      expect(summary.advanced).toBe(0);
    });
  });
});

describe("SystemMigrationRunnerService held tenants", () => {
  let state: FakeStateRepository;

  beforeEach(() => {
    state = new FakeStateRepository();
  });

  function runnerOver(
    outcome: () => TenantMigrationOutcome,
    now: () => Instant = nowInstant,
  ): SystemMigrationRunnerService {
    return new SystemMigrationRunnerService({
      now,
      state,
      lease: new FakeLeaseRepository(),
      tenants: tenantSourceOf(["org_acme"]),
      cohort: () => true,
      migrations: [migrationOf("m1", async () => outcome())],
    });
  }

  function acme(): Promise<TenantMigrationRecord> {
    return state.getRecord({ migrationName: "m1", tenantId: "org_acme" });
  }

  describe("when the migration's own proof disagrees", () => {
    /** @scenario "A held tenant records why it is held" */
    it("holds the tenant with reason proof", async () => {
      await runnerOver(() => ({ status: "migrated", report: { outstanding: 1 } })).runPass();

      expect(await acme()).toMatchObject({ status: "migrated", heldReason: "proof" });
    });
  });

  describe("when the migration's queued work has not drained", () => {
    /** @scenario "A tenant whose queued work has not drained is held as pending" */
    it("holds the tenant with reason pending", async () => {
      await runnerOver(() => ({
        status: "migrated",
        report: null,
        heldReason: "pending",
      })).runPass();

      expect(await acme()).toMatchObject({ status: "migrated", heldReason: "pending" });
    });
  });

  describe("when the tenant waits on a person", () => {
    /** @scenario "A tenant waiting on a person is held with reason person and counts as finished" */
    it("holds the tenant with reason person and counts it finished", async () => {
      const runner = runnerOver(() => ({ status: "migrated", report: null, heldReason: "person" }));
      await runner.runPass();

      expect(await acme()).toMatchObject({ status: "migrated", heldReason: "person" });
      expect(await runner.hasUnfinishedTenant({ migrationName: "m1" })).toBe(false);
    });
  });

  describe("when the tenant is held because its proof disagreed", () => {
    /** @scenario "A tenant held because its proof disagreed still leaves the migration unfinished" */
    it("counts the tenant unfinished", async () => {
      const runner = runnerOver(() => ({ status: "migrated", report: { outstanding: 1 } }));
      await runner.runPass();

      expect(await runner.hasUnfinishedTenant({ migrationName: "m1" })).toBe(true);
    });
  });

  describe("when the hold is logged", () => {
    /** @scenario "A first hold is logged at info and a hold that persists at debug" */
    it("logs a first hold at info, since the next pass re-proves it", () => {
      expect(heldNoticeLevel({ existing: undefined })).toBe("info");
    });

    /** @scenario "A first hold is logged at info and a hold that persists at debug" */
    it("logs a tenant still held from an earlier pass at debug", () => {
      const held: TenantMigrationRecord = {
        migrationName: "m1",
        tenantId: "org_acme",
        status: "migrated",
        report: null,
        heldReason: "proof",
        heldSince: nowInstant(),
      };

      expect(heldNoticeLevel({ existing: held })).toBe("debug");
    });

    /** @scenario "A tenant still waiting on a person is logged at info, not warn" */
    it("logs a tenant still waiting on a person at info", () => {
      const waiting: TenantMigrationRecord = {
        migrationName: "m1",
        tenantId: "org_acme",
        status: "migrated",
        report: null,
        heldReason: "person",
        heldSince: nowInstant(),
      };

      expect(heldNoticeLevel({ existing: waiting, heldReason: "person" })).toBe("info");
    });
  });

  describe("when a held tenant is finalized", () => {
    /** @scenario "A tenant that leaves held drops its reason" */
    it("records no held reason", async () => {
      let outcome: TenantMigrationOutcome = { status: "migrated", report: null };
      const runner = runnerOver(() => outcome);
      await runner.runPass();
      outcome = finalized;
      await runner.runPass();

      const record = await acme();
      expect(record.status).toBe("finalized");
      expect(record).not.toHaveProperty("heldReason");
      expect(record).not.toHaveProperty("heldSince");
    });
  });

  describe("when a pass holds a tenant at a known moment", () => {
    /** @scenario "A held tenant records the moment it became held" */
    it("records that moment as heldSince", async () => {
      const moment = Temporal.Instant.from("2026-10-09T10:00:00Z");
      await runnerOver(
        () => ({ status: "migrated", report: null }),
        () => moment,
      ).runPass();

      expect((await acme()).heldSince?.equals(moment)).toBe(true);
    });
  });

  describe("when a later pass re-proves a held tenant", () => {
    /** @scenario "Re-proving a held tenant keeps the moment it was first held" */
    it("keeps the moment it was first held", async () => {
      const first = Temporal.Instant.from("2026-10-09T10:00:00Z");
      let clock = first;
      const runner = runnerOver(
        () => ({ status: "migrated", report: null }),
        () => clock,
      );
      await runner.runPass();
      clock = first.add({ hours: 1 });
      await runner.runPass();

      expect((await acme()).heldSince?.equals(first)).toBe(true);
    });
  });
});

describe("SystemMigrationRunnerService over a step that never finalizes by design", () => {
  /** @scenario "A step that never finalizes by design keeps its tenants settled, not held" */
  it("records migrated without a hold and counts the tenant finished", async () => {
    const state = new FakeStateRepository();
    const runner = new SystemMigrationRunnerService({
      now: nowInstant,
      state,
      lease: new FakeLeaseRepository(),
      tenants: tenantSourceOf(["org_acme"]),
      cohort: () => true,
      migrations: [
        {
          ...migrationOf("m1", async () => ({ status: "migrated", report: null })),
          migratedIsSteady: true,
        },
      ],
    });

    await runner.runPass();

    const record = await state.getRecord({ migrationName: "m1", tenantId: "org_acme" });
    expect(record.status).toBe("migrated");
    expect(record).not.toHaveProperty("heldReason");
    expect(record).not.toHaveProperty("heldSince");
    expect(await runner.hasUnfinishedTenant({ migrationName: "m1" })).toBe(false);
  });

  function steadyRunner({
    state,
    outcome,
  }: {
    state: FakeStateRepository;
    outcome: () => Promise<TenantMigrationOutcome>;
  }): SystemMigrationRunnerService {
    return new SystemMigrationRunnerService({
      now: nowInstant,
      state,
      lease: new FakeLeaseRepository(),
      tenants: tenantSourceOf(["org_acme"]),
      cohort: () => true,
      migrations: [{ ...migrationOf("m1", outcome), migratedIsSteady: true }],
    });
  }

  /** @scenario "A steady step's outcome that names a held reason is still a hold" */
  it("keeps an explicit pending hold, which leaves the tenant unfinished", async () => {
    const state = new FakeStateRepository();
    const runner = steadyRunner({
      state,
      outcome: async () => ({ status: "migrated", report: null, heldReason: "pending" }),
    });

    await runner.runPass();

    const record = await state.getRecord({ migrationName: "m1", tenantId: "org_acme" });
    expect(record.heldReason).toBe("pending");
    expect(record.heldSince).toBeDefined();
    expect(await runner.hasUnfinishedTenant({ migrationName: "m1" })).toBe(true);
  });

  /** @scenario "A steady step's tenant held for a person settles the step" */
  it("keeps a person hold, which settles the step", async () => {
    const state = new FakeStateRepository();
    const runner = steadyRunner({
      state,
      outcome: async () => ({ status: "migrated", report: null, heldReason: "person" }),
    });

    await runner.runPass();

    const record = await state.getRecord({ migrationName: "m1", tenantId: "org_acme" });
    expect(record.heldReason).toBe("person");
    expect(await runner.hasUnfinishedTenant({ migrationName: "m1" })).toBe(false);
  });

  /** @scenario "A steady step's settled tenant is re-checked by the next pass" */
  it("asks the migration about the settled tenant again on the next pass", async () => {
    const state = new FakeStateRepository();
    let calls = 0;
    const runner = steadyRunner({
      state,
      outcome: async () => {
        calls += 1;
        return { status: "migrated", report: null };
      },
    });

    await runner.runPass();
    await runner.runPass();

    expect(calls).toBe(2);
  });
});

describe("isHeldTenantFailed", () => {
  const heldSince = Temporal.Instant.from("2026-10-09T10:00:00Z");
  const record: TenantMigrationRecord = {
    migrationName: "m1",
    tenantId: "org_acme",
    status: "migrated",
    report: null,
    heldReason: "proof",
    heldSince,
  };

  describe("when the tenant has been held past the threshold", () => {
    /** @scenario "A tenant held past the threshold reads as failed" */
    it("reads as failed", () => {
      const now = heldSince.add(HELD_FAILED_AFTER).add({ minutes: 1 });

      expect(isHeldTenantFailed({ record, now })).toBe(true);
    });
  });

  describe("when the tenant was held moments ago", () => {
    /** @scenario "A tenant held within the threshold does not read as failed" */
    it("does not read as failed", () => {
      const now = heldSince.add({ minutes: 1 });

      expect(isHeldTenantFailed({ record, now })).toBe(false);
    });
  });

  describe("when the tenant has waited on a person past the threshold", () => {
    /** @scenario "A tenant waiting on a person never reads as failed" */
    it("does not read as failed", () => {
      const now = heldSince.add(HELD_FAILED_AFTER).add({ hours: 48 });

      expect(isHeldTenantFailed({ record: { ...record, heldReason: "person" }, now })).toBe(false);
    });
  });
});

describe("SystemMigrationRunnerService over a finished fleet", () => {
  const ids = Array.from({ length: 1000 }, (_, index) => `org-${String(index).padStart(4, "0")}`);

  function finishedFleet() {
    const state = new FakeStateRepository();
    for (const tenantId of ids) {
      for (const migrationName of ["m1", "m2"]) {
        state.records.set(`${migrationName}::${tenantId}`, {
          migrationName,
          tenantId,
          status: "finalized",
          report: null,
        });
      }
    }
    const pageReads = vi.spyOn(state, "findRecords");
    const singleReads = vi.spyOn(state, "getRecord");
    const lease = new FakeLeaseRepository();
    const claims = vi.spyOn(lease, "acquire");
    const migrate = vi.fn(async () => finalized);
    const runner = new SystemMigrationRunnerService({
      now: nowInstant,
      state,
      lease,
      tenants: tenantSourceOf(ids),
      cohort: () => true,
      migrations: [migrationOf("m1", migrate), migrationOf("m2", migrate)],
    });
    return { runner, state, pageReads, singleReads, claims, migrate };
  }

  /** @scenario "A tenant whose every migration is finished takes no claim" */
  it("reads state once per migration per page and claims no finished tenant", async () => {
    const { runner, pageReads, singleReads, claims, migrate } = finishedFleet();

    const summary = await runner.runPass();

    expect(pageReads).toHaveBeenCalledTimes(2 * 10);
    expect(singleReads).not.toHaveBeenCalled();
    expect(claims).not.toHaveBeenCalled();
    expect(migrate).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ tenantsSeen: 1000, alreadyFinalized: 2000, advanced: 0 });
  });

  /** @scenario "Asking whether a migration has unfinished tenants reads a page at a time" */
  it("answers whether any tenant is unfinished in one state read per page", async () => {
    const { runner, pageReads, singleReads } = finishedFleet();

    expect(await runner.hasUnfinishedTenant({ migrationName: "m1" })).toBe(false);

    expect(pageReads).toHaveBeenCalledTimes(10);
    expect(singleReads).not.toHaveBeenCalled();
  });

  /** @scenario "A tenant whose every migration is finished takes no claim" */
  it("still claims and drives a tenant with one migration left", async () => {
    const { runner, state, claims, migrate } = finishedFleet();
    state.records.delete("m2::org-0500");

    const summary = await runner.runPass();

    expect(claims).toHaveBeenCalledTimes(1);
    expect(migrate).toHaveBeenCalledTimes(1);
    expect(summary.finalized).toBe(1);
  });
});

describe("SystemMigrationRunnerService over settled tenants", () => {
  const settledAt = Temporal.Instant.from("2026-12-01T10:00:00Z");

  /** One steady tenant, one held on a person and one held on its proof, all recorded before. */
  function mostlySettledFleet({ onlyUnsettled }: { onlyUnsettled: boolean }) {
    const state = new FakeStateRepository();
    const outcomes: Record<string, TenantMigrationOutcome> = {
      steady: { status: "migrated", report: { a: 2, b: 1, note: void 0 } },
      person: { status: "migrated", report: { held: ["flag_off"] }, heldReason: "person" },
      proof: { status: "migrated", report: { diffs: 1 }, heldReason: "proof" },
    };
    const held = { migrationName: "m1", status: "migrated", heldSince: settledAt } as const;
    const recorded: TenantMigrationRecord[] = [
      // A report comes back from the store with its own key order, and without absent values.
      { migrationName: "m1", tenantId: "steady", status: "migrated", report: { b: 1, a: 2 } },
      { ...held, tenantId: "person", report: { held: ["flag_off"] }, heldReason: "person" },
      { ...held, tenantId: "proof", report: { diffs: 1 }, heldReason: "proof" },
    ];
    for (const row of recorded) state.records.set(`m1::${row.tenantId}`, row);
    const lease = new FakeLeaseRepository();
    const claims = vi.spyOn(lease, "acquire");
    const writes = vi.spyOn(state, "upsertRecordUnlessRolledBack");
    const migrate = vi.fn<SystemMigration["migrateTenant"]>(
      async ({ tenantId }) => outcomes[tenantId] ?? finalized,
    );
    const runner = new SystemMigrationRunnerService({
      now: nowInstant,
      state,
      lease,
      tenants: tenantSourceOf(["steady", "person", "proof"]),
      cohort: () => true,
      migrations: [{ ...migrationOf("m1", migrate), migratedIsSteady: true }],
      onlyUnsettled,
    });
    return { runner, outcomes, claims, writes, migrate };
  }

  /** @scenario "A pass writes no row that did not change" */
  it("asks every tenant on a full pass and writes only the row that changed", async () => {
    const { runner, outcomes, writes, migrate } = mostlySettledFleet({ onlyUnsettled: false });

    await runner.runPass();
    expect(migrate).toHaveBeenCalledTimes(3);
    expect(writes).not.toHaveBeenCalled();

    outcomes.proof = { status: "migrated", report: { diffs: 0 }, heldReason: "proof" };
    await runner.runPass();
    expect(writes).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ tenantId: "proof", report: { diffs: 0 }, heldSince: settledAt }),
    );
  });

  /** @scenario "A pass writes no row that did not change" */
  it("writes a park once while the same error repeats", async () => {
    const { runner, writes, migrate } = mostlySettledFleet({ onlyUnsettled: true });
    migrate.mockRejectedValue(new Error("the project is gone"));

    await runner.runPass();
    const summary = await runner.runPass();

    expect(writes).toHaveBeenCalledOnce();
    expect(summary).toMatchObject({ parked: 1, advanced: 0 });
  });

  /** @scenario "A pass between two full ones takes only the tenants that still wait" */
  it("claims only the tenant whose proof still disagrees", async () => {
    const { runner, claims, migrate } = mostlySettledFleet({ onlyUnsettled: true });

    const summary = await runner.runPass();

    expect(claims).toHaveBeenCalledOnce();
    expect(migrate.mock.calls.map(([{ tenantId }]) => tenantId)).toEqual(["proof"]);
    expect(summary).toMatchObject({ tenantsSeen: 3, held: 1, skipped: 2 });
  });
});
