/**
 * @vitest-environment node
 * What the count sets beside a project's stored stamps, and how a server or table that cannot be
 * read is contained.
 * @see modules/data-retention/specs/stored-retention-count.feature
 */
import { describe, expect, it } from "vitest";

import {
  countHarness,
  dayBefore,
  IN_TIME,
  OTHER,
  PROJECT,
  row,
  sent,
} from "../../__tests__/support/stored-retention-count.fixture.ts";

describe("given a project keeps its traces for 371 days", () => {
  describe("when its oldest stored row is 308 days old and it was created 400 days ago", () => {
    /** @scenario "The oldest stored day and the days that may be missing are answered" */
    it("answers the oldest day and 63 days that can be missing", async () => {
      const { service } = countHarness({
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
      const { service } = countHarness({ rows: [row({ ageDays: 100 })], createdDaysAgo: 100 });

      const { counts } = await service.count({ projectIds: [PROJECT], deadlineAtMs: IN_TIME });
      expect(counts).toEqual([expect.objectContaining({ maxMissingDays: 0 })]);
    });
  });

  describe("when a category is kept forever", () => {
    it("marks every finite stamp as shorter and a forever stamp as not", async () => {
      const { service } = countHarness({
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

describe("given the usage meter counted events on days the table holds no row of", () => {
  /** @scenario "Days with metered events and no stored row are answered as gone" */
  it("answers the gone days inside the setting, their events, the first and the last", async () => {
    const { service, meter } = countHarness({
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
    const { service } = countHarness({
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
    const { service, meter } = countHarness({ rows: [row({})] });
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
    const { service } = countHarness({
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
    const { service } = countHarness({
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
    const { service, stored, lines } = countHarness({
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

describe("given one project's organization has its own ClickHouse server", () => {
  /** @scenario "Projects on their own ClickHouse server are counted there" */
  it("reads each project's rows on its own server", async () => {
    const { service, targets } = countHarness({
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
    const { service, targets } = countHarness({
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

describe("given the projects' settings cannot be read", () => {
  /** @scenario "Without the settings every project is named unread" */
  it("answers no count, names every project and logs it", async () => {
    const { service, lines } = countHarness({ rows: [row({})], areSettingsRead: false });

    await expect(
      service.count({ projectIds: [PROJECT, OTHER], deadlineAtMs: IN_TIME }),
    ).resolves.toEqual({ counts: [], unread: [{ table: null, projectIds: [PROJECT, OTHER] }] });
    expect(lines.findLine("warn", "settings could not be read")).toMatchObject({ projects: 2 });
  });
});
