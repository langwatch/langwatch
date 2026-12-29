/**
 * @vitest-environment node
 * What the count sets beside a project's stored stamps, and how a server or table that cannot be
 * read is contained.
 * @see modules/data-retention/specs/stored-retention-count.feature
 */
import type { ResolvedRetention } from "@langwatch/data-retention-contract";
import type { BillableDayCount } from "@langwatch/entitlement-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it, vi } from "vitest";

import { MemoryRetroactiveRetentionRepository } from "../../repositories/memory/memory.retroactive-retention.repository.ts";
import {
  MemoryStoredRetentionRepository,
  type MemoryStoredRow,
} from "../../repositories/memory/memory.stored-retention.repository.ts";
import { StoredRetentionCountService } from "../stored-retention-count.service.ts";
import { StoredRetentionReadService } from "../stored-retention-read.service.ts";

const NOW = Date.UTC(2026, 11, 20, 12);
const DAY_MS = 86_400_000;
const IN_TIME = NOW + 60_000;
const PROJECT = "project-1";
const OTHER = "project-2";
const RESOLVED: ResolvedRetention = { traces: 371, scenarios: 91, experiments: 0 };
const dayBefore = (days: number) => new Date(NOW - days * DAY_MS).toISOString().slice(0, 10);

function harness({
  rows,
  createdDaysAgo = 400,
  unknown = [],
  metered = [],
}: {
  rows: MemoryStoredRow[];
  createdDaysAgo?: number;
  unknown?: string[];
  metered?: BillableDayCount[];
}) {
  const stored = MemoryStoredRetentionRepository.create({ rows, now: () => NOW });
  const targets = MemoryRetroactiveRetentionRepository.create();
  const meter = { countBillableDays: vi.fn(async () => metered) };
  const { logger, lines } = createTestLogger();
  const known = (projectIds: readonly string[]) => projectIds.filter((id) => !unknown.includes(id));
  const service = StoredRetentionCountService.create({
    reads: StoredRetentionReadService.create({ stored, targets, logger }),
    projects: {
      getResolvedForProjects: async ({ projectIds }) =>
        new Map(known(projectIds).map((projectId) => [projectId, RESOLVED])),
    },
    placements: {
      findProjectPlacements: async ({ projectIds }) =>
        known(projectIds).map((projectId) => ({
          projectId,
          organizationId: "organization-1",
          teamId: "team-1",
          createdAtMs: NOW - createdDaysAgo * DAY_MS,
        })),
    },
    meter,
    now: () => NOW,
    logger,
  });
  return { service, stored, targets, lines, meter };
}

const row = (fields: Partial<MemoryStoredRow>): MemoryStoredRow => ({
  projectId: PROJECT,
  table: "stored_spans",
  ageDays: 10,
  retentionDays: 371,
  ...fields,
});

describe("given a project keeps its traces for 371 days", () => {
  describe("when its oldest stored row is 308 days old and it was created 400 days ago", () => {
    /** @scenario "The oldest stored day and the days that may be missing are answered" */
    it("answers the oldest day and 63 days that can be missing", async () => {
      const { service } = harness({
        rows: [row({ ageDays: 308, retentionDays: 308 }), row({ ageDays: 5 })],
      });

      const { counts } = await service.count({ projectIds: [PROJECT], deadlineAtMs: IN_TIME });
      expect(counts).toEqual([
        expect.objectContaining({
          settingDays: 371,
          oldestDay: dayBefore(308),
          maxMissingDays: 63,
          stamps: [
            {
              retentionDays: 308,
              rows: 1,
              pastDateRows: 0,
              keepsShorter: true,
              keepsLonger: false,
            },
            {
              retentionDays: 371,
              rows: 1,
              pastDateRows: 0,
              keepsShorter: false,
              keepsLonger: false,
            },
          ],
        }),
      ]);
    });
  });

  describe("when the project was created on the day of its oldest row", () => {
    /** @scenario "Days before the project was created are never missing" */
    it("answers no missing day", async () => {
      const { service } = harness({ rows: [row({ ageDays: 100 })], createdDaysAgo: 100 });

      const { counts } = await service.count({ projectIds: [PROJECT], deadlineAtMs: IN_TIME });
      expect(counts).toEqual([expect.objectContaining({ maxMissingDays: 0 })]);
    });
  });

  describe("when a category is kept forever", () => {
    it("marks every finite stamp as shorter and a forever stamp as not", async () => {
      const { service } = harness({
        rows: [
          row({ table: "experiment_runs", retentionDays: 0 }),
          row({ table: "experiment_runs", retentionDays: 371 }),
        ],
      });

      const { counts } = await service.count({ projectIds: [PROJECT], deadlineAtMs: IN_TIME });
      expect(counts[0]?.stamps.map((stamp) => [stamp.retentionDays, stamp.keepsShorter])).toEqual([
        [0, false],
        [371, true],
      ]);
    });
  });
});

const sent = (ageDays: number, fields: Partial<BillableDayCount> = {}): BillableDayCount => ({
  projectId: PROJECT,
  category: "spans",
  day: dayBefore(ageDays),
  count: 10,
  ...fields,
});

describe("given the usage meter counted events on days the table holds no row of", () => {
  /** @scenario "Days with metered events and no stored row are answered as gone" */
  it("answers the gone days inside the setting, their events, the first and the last", async () => {
    const { service, meter } = harness({
      rows: [row({ ageDays: 40 }), row({ ageDays: 10 })],
      // 371 days ago the rows rightly expire today; today's rows may still be on their way.
      metered: [371, 200, 100, 41, 40, 39, 10, 0].map((ageDays) => sent(ageDays)),
    });

    const { counts } = await service.count({ projectIds: [PROJECT], deadlineAtMs: IN_TIME });
    expect(counts).toEqual([
      expect.objectContaining({
        gone: {
          meteredDays: 6,
          goneDays: 3,
          goneEvents: 30,
          firstGoneDay: dayBefore(200),
          lastGoneDay: dayBefore(41),
        },
      }),
    ]);
    expect(meter.countBillableDays).toHaveBeenCalledWith({
      organizationId: "organization-1",
      projectIds: [PROJECT],
      fromDay: "2025-11-21",
    });
  });

  /** @scenario "A table that lost every row of a project is answered too" */
  it("answers a table with no row left, and none for a kind never sent", async () => {
    const { service } = harness({
      rows: [row({ projectId: OTHER }), row({ projectId: OTHER, table: "simulation_runs" })],
      metered: [sent(60), sent(60, { projectId: OTHER, category: "logs" })],
    });

    const { counts } = await service.count({ projectIds: [PROJECT, OTHER], deadlineAtMs: IN_TIME });
    expect(counts.filter((count) => count.projectId === PROJECT)).toEqual([
      expect.objectContaining({
        table: "stored_spans",
        oldestDay: null,
        maxMissingDays: null,
        stamps: [],
        gone: expect.objectContaining({ meteredDays: 1, goneDays: 1 }),
      }),
    ]);
  });

  /** @scenario "A meter that cannot be read is named and answers no gone day" */
  it("names the meter as not read and still counts the stamps", async () => {
    const { service, meter } = harness({ rows: [row({})] });
    meter.countBillableDays.mockRejectedValue(new Error("ClickHouse is unreachable"));

    const { counts, unread } = await service.count({
      projectIds: [PROJECT],
      deadlineAtMs: IN_TIME,
    });
    expect(counts).toEqual([expect.objectContaining({ table: "stored_spans", gone: null })]);
    expect(unread).toEqual([{ table: "usage_meter", projectIds: [PROJECT] }]);
  });
});

describe("given the rows are an id index's", () => {
  it("counts a row as past its date after the index's own wait, and its forever stamp as 0", async () => {
    const { service } = harness({
      rows: [33, 38]
        .map((ageDays) => row({ table: "stored_spans_id_index", ageDays, retentionDays: 30 }))
        .concat(row({ table: "stored_spans_id_index", retentionDays: 65_535 })),
    });

    const { counts } = await service.count({ projectIds: [PROJECT], deadlineAtMs: IN_TIME });
    expect(
      counts[0]?.stamps.map((stamp) => [stamp.retentionDays, stamp.rows, stamp.pastDateRows]),
    ).toEqual([
      [0, 1, 0],
      [30, 2, 1],
    ]);
  });
});

describe("given rows are stamped with more days than the setting", () => {
  /** @scenario "Every stored stamp is counted beside the project's setting" */
  it("marks the stamp as longer, and one kept forever too", async () => {
    const { service } = harness({
      rows: [308, 91, 49, 0].map((retentionDays) =>
        row({ table: "simulation_runs", retentionDays }),
      ),
    });

    const { counts } = await service.count({ projectIds: [PROJECT], deadlineAtMs: IN_TIME });
    expect(counts[0]?.stamps.map((stamp) => [stamp.retentionDays, stamp.keepsLonger])).toEqual([
      [0, true],
      [49, false],
      [91, false],
      [308, true],
    ]);
  });
});

describe("given one table cannot be read", () => {
  /** @scenario "A table that cannot be read is named and the rest are counted" */
  it("counts the others, names the table and logs it", async () => {
    const { service, stored, lines } = harness({
      rows: [row({}), row({ table: "simulation_runs", retentionDays: 91 })],
    });
    stored.refuseTables.add("stored_spans");

    const { counts, unread } = await service.count({
      projectIds: [PROJECT],
      deadlineAtMs: IN_TIME,
    });
    expect(counts.map((count) => count.table)).toEqual(["simulation_runs"]);
    expect(unread).toEqual([{ table: "stored_spans", projectIds: [PROJECT] }]);
    expect(lines.findLine("warn", "could not be read")).toMatchObject({ table: "stored_spans" });
  });
});

describe("given a table holds more rows than one read goes through", () => {
  const rows = [5, 6, 70, 200].map((ageDays) => row({ ageDays, retentionDays: 308 }));

  /** @scenario "A table read in parts is counted as one read whole" */
  it("answers the same counts a partition at a time", async () => {
    const metered = [70, 100].map((ageDays) => sent(ageDays));
    const whole = harness({ rows, metered });
    const split = harness({ rows, metered });
    split.stored.rowLimits.set("stored_spans", 2);

    const input = { projectIds: [PROJECT], deadlineAtMs: IN_TIME };
    const report = await split.service.count(input);
    expect(report).toEqual(await whole.service.count(input));
    expect(report.counts[0]?.stamps).toEqual([expect.objectContaining({ rows: 4 })]);
    expect(split.stored.counted.length).toBeGreaterThan(1);
  });

  it("names the project unread, and counts none of its rows, when a part cannot be read", async () => {
    const { service, stored } = harness({ rows });
    stored.rowLimits.set("stored_spans", 1);

    const report = await service.count({ projectIds: [PROJECT], deadlineAtMs: IN_TIME });
    expect(report).toEqual({
      counts: [],
      unread: [{ table: "stored_spans", projectIds: [PROJECT] }],
    });
  });
});

describe("given the reads take longer than the call may", () => {
  /** @scenario "What a count does not reach in its time is named" */
  it("answers what it counted and names the tables and the meter it did not reach", async () => {
    const { service, stored, meter } = harness({
      rows: ["experiment_runs", "log_records", "simulation_runs", "stored_spans"].map((table) =>
        row({ table, retentionDays: 91 }),
      ),
    });
    stored.stallTables.add("log_records");
    meter.countBillableDays.mockImplementation(() => new Promise(() => undefined));

    const { counts, unread } = await service.count({
      projectIds: [PROJECT],
      deadlineAtMs: NOW + 40,
    });
    expect(counts.map((count) => count.table)).toEqual(["experiment_runs", "simulation_runs"]);
    expect(unread).toEqual([
      { table: "log_records", projectIds: [PROJECT] },
      { table: "stored_spans", projectIds: [PROJECT] },
      { table: "usage_meter", projectIds: [PROJECT] },
    ]);
  });
});

describe("given one project's organization has its own ClickHouse server", () => {
  /** @scenario "Projects on their own ClickHouse server are counted there" */
  it("reads each project's rows on its own server", async () => {
    const { service, targets } = harness({
      rows: [
        row({ organizationId: "organization-own", retentionDays: 49 }),
        // The same project's rows on the server it is not routed to are never read.
        row({ retentionDays: 7 }),
        row({ projectId: OTHER, retentionDays: 30 }),
      ],
    });
    targets.privateProjects.set(PROJECT, "organization-own");

    const { counts } = await service.count({ projectIds: [PROJECT, OTHER], deadlineAtMs: IN_TIME });
    expect(
      Object.fromEntries(
        counts.map(({ projectId, stamps }) => [
          projectId,
          stamps.map((each) => each.retentionDays),
        ]),
      ),
    ).toEqual({ [PROJECT]: [49], [OTHER]: [30] });
  });
});

describe("given a project has no row, or its server cannot be resolved", () => {
  /** @scenario "A project that cannot be counted is named" */
  it("names it as not read and compares it with nothing", async () => {
    const { service, targets } = harness({
      rows: [row({}), row({ projectId: OTHER })],
      unknown: [OTHER],
    });
    targets.refuseTargetFor.add(PROJECT);

    expect(await service.count({ projectIds: [PROJECT, OTHER], deadlineAtMs: IN_TIME })).toEqual({
      counts: [],
      unread: [
        { table: null, projectIds: [PROJECT] },
        { table: null, projectIds: [OTHER] },
      ],
    });
  });
});
