/**
 * @vitest-environment node
 * The drift check's clock, its per-organization requests, what it calls drift and how a failing
 * read or send is contained.
 * @see modules/data-retention/specs/retention-drift-check.feature
 */
import type { ResolvedRetention } from "@langwatch/data-retention-contract";
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory, intentAccessorOf } from "@langwatch/eventing/testing";
import type { CounterHandle } from "@langwatch/observability/metrics";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import type { DataRetentionDirectoryReader } from "../../app/data-retention.app.ts";
import { CheckRetentionDriftCommand } from "../../eventing/retention-drift.commands.ts";
import type { CheckRetentionDriftCommandData } from "../../eventing/retention-drift.events.ts";
import { buildRetentionDriftPipeline } from "../../eventing/retention-drift.pipeline.ts";
import {
  RETENTION_DRIFT_INITIAL_STATE,
  retentionDriftWake,
} from "../../eventing/retention-drift.process.ts";
import { MemoryRetroactiveRetentionRepository } from "../../repositories/memory/memory.retroactive-retention.repository.ts";
import { MemoryStoredRetentionRepository } from "../../repositories/memory/memory.stored-retention.repository.ts";
import type { RetentionApplyStatusRepository } from "../../repositories/retention-apply-status.repository.ts";
import type { ScopeApplyRecord } from "../../rules/stored-apply-status.rules.ts";
import { RetentionDriftCheckService } from "../retention-drift-check.service.ts";
import { RetentionDriftRequestService } from "../retention-drift-request.service.ts";
import { StoredRetentionReadService } from "../stored-retention-read.service.ts";

const AT = Date.UTC(2026, 10, 22, 4);
const DAY_MS = 86_400_000;
const resolved = (days: number): ResolvedRetention => ({
  traces: days,
  scenarios: days,
  experiments: days,
});

function recordingCounter(): CounterHandle & {
  calls: Record<string, unknown>[];
  amounts: number[];
} {
  const calls: Record<string, unknown>[] = [];
  const amounts: number[] = [];
  const inc: CounterHandle["inc"] = (attributes, amount) => {
    calls.push({ ...attributes });
    amounts.push(amount ?? 1);
  };
  return { calls, amounts, inc };
}

const ORGANIZATION = { scopeType: "ORGANIZATION" as const, scopeId: "organization-1" };
const TEAM = { scopeType: "TEAM" as const, scopeId: "team-1" };
const BEFORE = AT - 10 * DAY_MS;
const SAVED = AT - 5 * DAY_MS;

const MAIN_TABLES: ReadonlyMap<string, string> = new Map([
  ["traces", "trace_summaries"],
  ["scenarios", "simulation_runs"],
  ["experiments", "experiment_runs"],
]);

function harness({
  organizationIds = ["organization-1"],
  records = [] as ScopeApplyRecord[] | "unreadable",
  heldProjectIds = [] as string[],
  projectIds = ["project-1", "project-2"],
  readMs = 60_000,
} = {}) {
  const stored = MemoryStoredRetentionRepository.create({ now: () => AT });
  /** Stores rows of `project/category`, older than a day, with the given stamps. */
  const stamps = {
    set: (key: string, held: { retentionDays: number; rows: number }[]) => {
      const [projectId = "", category = ""] = key.split("/");
      const table = MAIN_TABLES.get(category) ?? "";
      for (const { retentionDays, rows } of held) {
        for (let row = 0; row < rows; row += 1) {
          stored.rows.push({ projectId, table, ageDays: 200, retentionDays });
        }
      }
    },
  };
  const { logger, lines } = createTestLogger();
  const drifts = recordingCounter();
  const unchecked = recordingCounter();
  const requests = RetentionDriftRequestService.create({
    policies: { findOrganizationIdsWithRules: async () => organizationIds },
    logger,
  });
  const projects = {
    findScopeProjectIds: async () => projectIds,
    getResolvedForProjects: async (input: { projectIds: readonly string[] }) =>
      new Map(input.projectIds.map((projectId) => [projectId, resolved(91)])),
  };
  const service = RetentionDriftCheckService.create({
    projects,
    stored: StoredRetentionReadService.create({
      stored,
      targets: MemoryRetroactiveRetentionRepository.create(),
      logger,
    }),
    applyStatus: createApiFixture<RetentionApplyStatusRepository>(
      {
        findForOrganization: async () => {
          if (records === "unreadable") throw new Error("projection store down");
          return records;
        },
      },
      "applyStatus",
    ),
    directory: createApiFixture<DataRetentionDirectoryReader>(
      {
        findOrganizationDirectory: async () => ({
          teams: [{ id: "team-1", name: "Payments" }],
          projects: [
            { id: "project-1", name: "One", teamId: "team-1", archived: false },
            { id: "project-2", name: "Two", teamId: "team-2", archived: false },
          ],
        }),
      },
      "directory",
    ),
    hold: { isHeld: async ({ projectId }) => heldProjectIds.includes(projectId) },
    logger,
    drifts,
    unchecked,
    readMs,
  });
  return { service, requests, stamps, stored, lines, drifts, unchecked };
}

describe("the drift check's daily wake", () => {
  describe("when the clock wakes", () => {
    /** @scenario "The daily wake asks for one check per organization with rules" */
    it("asks for one sweep keyed by the wake, then one check per organization", async () => {
      const context = {
        at: AT,
        now: AT,
        key: "retentionDriftCheck",
        projectId: "__global__",
        intent: intentAccessorOf({
          sweep: (messageKey, payload) => ({ messageKey, intentType: "sweep", payload }),
        }),
      };
      const first = retentionDriftWake(RETENTION_DRIFT_INITIAL_STATE, context);
      const again = retentionDriftWake({ lastSweepAt: AT }, context);
      expect(first.intents).toEqual(again.intents);
      expect(first.intents).toEqual([
        { messageKey: `sweep:${AT}`, intentType: "sweep", payload: { scheduledFor: AT } },
      ]);

      const { requests } = harness({ organizationIds: ["organization-1", "organization-2"] });
      const sent: CheckRetentionDriftCommandData[] = [];
      requests.connect(async (data) => void sent.push(data));
      await expect(requests.requestAll({ at: AT })).resolves.toEqual({ requested: 2, failed: 0 });
      expect(sent.map((each) => each.organizationId)).toEqual(["organization-1", "organization-2"]);
      expect(sent.every((each) => each.occurredAt === AT)).toBe(true);
    });

    /** @scenario "A check leaves out the last day before it runs, however late that is" */
    it("runs the sweep's checks through the pipeline, each at its own time", async () => {
      const eventing = new EventSourcing({
        eventStore: EventStoreMemory.createForTesting(),
        processStore: InMemoryProcessStore.createForTesting(),
      });
      try {
        const { requests } = harness();
        const RUN_AT = AT + 19 * 60 * 60_000;
        const checked = vi.fn(async () => []);
        const registered = eventing.register(
          buildRetentionDriftPipeline({
            checkCommand: CheckRetentionDriftCommand.create({
              checker: { check: checked },
              now: () => RUN_AT,
            }),
            sweep: {
              request: ({ at }) => requests.requestAll({ at }),
              deleteDispatchedBefore: async () => 0,
            },
          }),
        );
        requests.connect((data) => registered.commands.checkRetentionDrift.send(data));
        await requests.requestAll({ at: AT });
        await vi.waitFor(() =>
          expect(checked).toHaveBeenCalledWith({ organizationId: "organization-1", at: RUN_AT }),
        );
      } finally {
        await eventing.close();
      }
    });
  });

  describe("when several organizations hold rules", () => {
    const delaysFor = async (organizations: number) => {
      const { requests } = harness({
        organizationIds: Array.from({ length: organizations }, (_, index) => `org-${index}`),
      });
      const delays: number[] = [];
      requests.connect(async (_data, { delay }) => void delays.push(delay));
      await requests.requestAll({ at: AT });
      return delays;
    };

    /** @scenario "The day's checks are spread, so they run one after another" */
    it("makes each check due five minutes after the one before", async () => {
      const minute = 60_000;
      expect(await delaysFor(3)).toEqual([0, 5 * minute, 10 * minute]);
    });

    it("spreads more checks than fit at that pace evenly over twenty hours", async () => {
      const delays = await delaysFor(480);
      expect(delays.slice(0, 2)).toEqual([0, 150_000]);
      expect(delays.at(-1)).toBeLessThan(20 * 60 * 60_000);
    });
  });

  describe("when sending the check for one organization fails", () => {
    /** @scenario "An organization whose check cannot be sent is counted, not fatal" */
    it("still asks the others and counts and logs the failure", async () => {
      const { requests, lines } = harness({
        organizationIds: ["organization-1", "organization-2"],
      });
      const sent: string[] = [];
      requests.connect(async (data) => {
        if (data.organizationId === "organization-1") throw new Error("queue down");
        sent.push(data.organizationId);
      });
      await expect(requests.requestAll({ at: AT })).resolves.toEqual({ requested: 1, failed: 1 });
      expect(sent).toEqual(["organization-2"]);
      expect(lines.findLine("error", "could not be requested")).toBeDefined();
    });
  });
});

describe("an organization's check", () => {
  describe("when one project's stored traces carry another period", () => {
    it("reports that project alone, on the metric and in the log", async () => {
      const { service, stamps, lines, drifts } = harness();
      stamps.set("project-1/traces", [
        { retentionDays: 91, rows: 4 },
        { retentionDays: 30, rows: 2 },
      ]);
      stamps.set("project-2/traces", [{ retentionDays: 91, rows: 5 }]);

      await expect(service.check({ organizationId: "organization-1", at: AT })).resolves.toEqual([
        {
          projectId: "project-1",
          category: "traces",
          expectedDays: 91,
          found: [{ retentionDays: 30, rows: 2 }],
          kind: "unexpected",
        },
      ]);
      expect(drifts.calls).toEqual([{ category: "traces", kind: "unexpected" }]);
      expect(lines.findLine("error", "retention other than")).toMatchObject({
        projectId: "project-1",
      });
    });
  });

  describe("when the organization saved a shorter period and did not apply it", () => {
    const deferredSave: ScopeApplyRecord = {
      ...ORGANIZATION,
      changedAt: SAVED,
      appliedAt: BEFORE,
      shortenedAt: SAVED,
      shortenedAtByCategory: { traces: SAVED },
    };

    /** @scenario "Rows kept longer after a shorter save that was not applied are deferred" */
    it("records rows kept longer as deferred, counted apart and warned, not an error", async () => {
      const { service, stamps, lines, drifts } = harness({ records: [deferredSave] });
      stamps.set("project-1/traces", [{ retentionDays: 371, rows: 3 }]);

      await expect(service.check({ organizationId: "organization-1", at: AT })).resolves.toEqual([
        expect.objectContaining({ projectId: "project-1", category: "traces", kind: "deferred" }),
      ]);
      expect(drifts.calls).toEqual([{ category: "traces", kind: "deferred" }]);
      expect(lines.findLine("warn", "not applied")).toMatchObject({
        projectId: "project-1",
        kind: "deferred",
      });
      expect(lines.findLine("error", "retention other than")).toBeUndefined();
    });

    /** @scenario "Rows kept shorter than the setting are unexpected even under a deferred save" */
    it("records rows kept shorter as unexpected and logs an error", async () => {
      const { service, stamps, lines } = harness({ records: [deferredSave] });
      stamps.set("project-1/traces", [
        { retentionDays: 371, rows: 3 },
        { retentionDays: 30, rows: 1 },
      ]);

      await expect(service.check({ organizationId: "organization-1", at: AT })).resolves.toEqual([
        expect.objectContaining({ projectId: "project-1", kind: "unexpected" }),
      ]);
      expect(lines.findLine("error", "retention other than")).toMatchObject({
        projectId: "project-1",
      });
    });
  });

  describe("when only traces were shortened and not applied", () => {
    /** @scenario "Drift in a category that was not shortened stays unexpected" */
    it("records experiments kept longer as unexpected beside deferred traces", async () => {
      const { service, stamps } = harness({
        records: [
          {
            ...ORGANIZATION,
            changedAt: SAVED,
            appliedAt: BEFORE,
            shortenedAt: SAVED,
            shortenedAtByCategory: { traces: SAVED },
          },
        ],
      });
      stamps.set("project-1/traces", [{ retentionDays: 371, rows: 3 }]);
      stamps.set("project-1/experiments", [{ retentionDays: 182, rows: 2 }]);

      const drifted = await service.check({ organizationId: "organization-1", at: AT });
      expect(drifted.map(({ category, kind }) => ({ category, kind }))).toEqual([
        { category: "traces", kind: "deferred" },
        { category: "experiments", kind: "unexpected" },
      ]);
    });
  });

  describe("when rewrites are held for one of two projects kept shorter", () => {
    /** @scenario "Rows kept shorter while rewrites are held are deferred" */
    it("records the held project as deferred and the other as unexpected", async () => {
      const { service, stamps, lines } = harness({ heldProjectIds: ["project-1"] });
      stamps.set("project-1/traces", [{ retentionDays: 49, rows: 3 }]);
      stamps.set("project-2/traces", [{ retentionDays: 49, rows: 3 }]);

      const drifted = await service.check({ organizationId: "organization-1", at: AT });
      expect(drifted.map(({ projectId, kind }) => ({ projectId, kind }))).toEqual([
        { projectId: "project-1", kind: "deferred" },
        { projectId: "project-2", kind: "unexpected" },
      ]);
      expect(lines.findLine("warn", "rewrites are held")).toMatchObject({ projectId: "project-1" });
      expect(lines.findLine("error", "retention other than")).toMatchObject({
        projectId: "project-2",
      });
    });
  });

  describe("when the shorter save was applied afterwards", () => {
    /** @scenario "Rows kept longer after the shorter save was applied are unexpected" */
    it("records rows still kept longer as unexpected", async () => {
      const { service, stamps, lines } = harness({
        records: [
          {
            ...ORGANIZATION,
            changedAt: SAVED,
            appliedAt: AT - DAY_MS,
            shortenedAt: SAVED,
            shortenedAtByCategory: { traces: SAVED },
          },
        ],
      });
      stamps.set("project-1/traces", [{ retentionDays: 371, rows: 3 }]);

      await expect(service.check({ organizationId: "organization-1", at: AT })).resolves.toEqual([
        expect.objectContaining({ projectId: "project-1", kind: "unexpected" }),
      ]);
      expect(lines.findLine("error", "retention other than")).toBeDefined();
    });
  });

  describe("when the project's team saved a shorter period after the organization applied", () => {
    /** @scenario "A deferred save at a scope that holds the project covers it" */
    it("records the team's project as deferred and the other team's as unexpected", async () => {
      const { service, stamps } = harness({
        records: [
          {
            ...TEAM,
            changedAt: SAVED,
            appliedAt: null,
            shortenedAt: SAVED,
            shortenedAtByCategory: { traces: SAVED },
          },
          { ...ORGANIZATION, changedAt: null, appliedAt: BEFORE },
        ],
      });
      stamps.set("project-1/traces", [{ retentionDays: 371, rows: 3 }]);
      stamps.set("project-2/traces", [{ retentionDays: 371, rows: 3 }]);

      const drifted = await service.check({ organizationId: "organization-1", at: AT });
      expect(drifted.map(({ projectId, kind }) => ({ projectId, kind }))).toEqual([
        { projectId: "project-1", kind: "deferred" },
        { projectId: "project-2", kind: "unexpected" },
      ]);
    });
  });

  describe("when the organization's apply status cannot be read", () => {
    /** @scenario "An apply status that cannot be read leaves every drift unexpected" */
    it("records the drift as unexpected and logs the failure", async () => {
      const { service, stamps, lines } = harness({ records: "unreadable" });
      stamps.set("project-1/traces", [{ retentionDays: 371, rows: 3 }]);

      await expect(service.check({ organizationId: "organization-1", at: AT })).resolves.toEqual([
        expect.objectContaining({ projectId: "project-1", kind: "unexpected" }),
      ]);
      expect(lines.findLine("warn", "could not read the apply status")).toMatchObject({
        organizationId: "organization-1",
      });
    });
  });

  describe("when reading one table fails", () => {
    /** @scenario "A table that cannot be read is skipped and the rest are checked" */
    it("still checks the other tables, counts the failure and logs an error", async () => {
      const { service, stamps, stored, lines, unchecked } = harness();
      stamps.set("project-1/traces", [{ retentionDays: 7, rows: 1 }]);
      stored.refuseTables.add("trace_summaries");
      stamps.set("project-2/scenarios", [{ retentionDays: 7, rows: 1 }]);

      const drifted = await service.check({ organizationId: "organization-1", at: AT });
      expect(drifted).toEqual([expect.objectContaining({ projectId: "project-2" })]);
      expect(lines.findLine("error", "these are unchecked")).toMatchObject({
        table: "trace_summaries",
        projects: 2,
      });
      expect(unchecked.calls).toEqual([{ table: "trace_summaries" }]);
      expect(unchecked.amounts).toEqual([2]);
    });
  });

  describe("when a table is too large to read for every project at once", () => {
    const twelve = Array.from({ length: 12 }, (_, index) => `project-${index + 1}`);
    const large = () => {
      const world = harness({ projectIds: twelve });
      const row = { projectId: "project-1", table: "trace_summaries", retentionDays: 30 };
      world.stored.rows.push(...[200, 201, 240, 280].map((ageDays) => ({ ...row, ageDays })));
      for (const projectId of twelve.slice(1)) {
        world.stamps.set(`${projectId}/traces`, [{ retentionDays: 91, rows: 1 }]);
      }
      return world;
    };

    /** @scenario "A read that is too large is split until every row is checked" */
    it("reads fewer projects at a time, then the large one a partition at a time", async () => {
      const { service, stored, lines, unchecked } = large();
      stored.rowLimits.set("trace_summaries", 2);

      const drifted = await service.check({ organizationId: "organization-1", at: AT });

      expect(drifted).toEqual([
        expect.objectContaining({
          projectId: "project-1",
          found: [{ retentionDays: 30, rows: 4 }],
        }),
      ]);
      const reads = stored.counted.map((read) => [read.projectIds.length, read.partitionId]);
      expect(reads.slice(0, 3)).toEqual([
        [12, undefined],
        [10, undefined],
        [1, undefined],
      ]);
      expect(reads.filter(([, partitionId]) => partitionId)).toHaveLength(3);
      expect(unchecked.calls).toEqual([]);
      expect(lines.findLine("error", "these are unchecked")).toBeUndefined();
    });

    /** @scenario "A partition that is still too large is counted as unchecked" */
    it("reports what the other partitions hold, and the project as unchecked", async () => {
      const { service, stored, lines, unchecked } = large();
      stored.rowLimits.set("trace_summaries", 1);

      const drifted = await service.check({ organizationId: "organization-1", at: AT });

      expect(drifted).toEqual([
        expect.objectContaining({
          projectId: "project-1",
          found: [{ retentionDays: 30, rows: 2 }],
        }),
      ]);
      expect(unchecked.calls).toEqual([{ table: "trace_summaries" }]);
      expect(unchecked.amounts).toEqual([1]);
      expect(lines.findLine("error", "these are unchecked")).toMatchObject({
        table: "trace_summaries",
        projectId: "project-1",
      });
    });
  });

  describe("when the reads take longer than the check may", () => {
    /** @scenario "A check that runs out of time counts what it did not reach" */
    it("reports what it read and counts the tables it did not reach as unchecked", async () => {
      const { service, stamps, stored, lines, unchecked } = harness({ readMs: 40 });
      for (const table of ["experiment_runs", "stored_spans", "trace_summaries"]) {
        stored.rows.push({ projectId: "project-1", table, ageDays: 200, retentionDays: 7 });
      }
      stamps.set("project-2/scenarios", [{ retentionDays: 7, rows: 1 }]);
      stored.stallTables.add("experiment_runs");

      const drifted = await service.check({ organizationId: "organization-1", at: AT });

      expect(drifted.map(({ projectId, category }) => [projectId, category])).toEqual([
        ["project-1", "traces"],
        ["project-2", "scenarios"],
      ]);
      expect(unchecked.calls).toEqual([{ table: "experiment_runs" }, { table: "trace_summaries" }]);
      expect(unchecked.amounts).toEqual([2, 2]);
      expect(lines.findLine("error", "these are unchecked")).toBeDefined();
    });
  });

  describe("when an id index holds rows on another period", () => {
    /** @scenario "Id indexes are left out of the drift check" */
    it("records no drift for them", async () => {
      const { service, stored } = harness();
      stored.rows.push({
        projectId: "project-1",
        table: "stored_spans_id_index",
        ageDays: 200,
        retentionDays: 371,
      });

      await expect(service.check({ organizationId: "organization-1", at: AT })).resolves.toEqual(
        [],
      );
    });
  });
});
