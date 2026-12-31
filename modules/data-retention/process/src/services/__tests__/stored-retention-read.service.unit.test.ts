/**
 * @vitest-environment node
 * How the count's reads are split when they are too large, and stopped when their time is over.
 * @see modules/data-retention/specs/stored-retention-count.feature
 */
import { describe, expect, it } from "vitest";

import {
  countHarness,
  IN_TIME,
  NOW,
  PROJECT,
  row,
  sent,
} from "../../__tests__/support/stored-retention-count.fixture.ts";

describe("given a table holds more rows than one read goes through", () => {
  const rows = [5, 6, 70, 200].map((ageDays) => row({ ageDays, retentionDays: 308 }));

  /** @scenario "A table read in parts is counted as one read whole" */
  it("answers the same counts a partition at a time", async () => {
    const metered = [70, 100].map((ageDays) => sent(ageDays));
    const whole = countHarness({ rows, metered });
    const split = countHarness({ rows, metered });
    split.stored.rowLimits.set("stored_spans", 2);

    const input = { projectIds: [PROJECT], deadlineAtMs: IN_TIME };
    const report = await split.service.count(input);
    expect(report).toEqual(await whole.service.count(input));
    expect(report.counts[0]?.stamps).toEqual([expect.objectContaining({ rows: 4 })]);
    expect(split.stored.counted.length).toBeGreaterThan(1);
  });

  it("names the project unread, and counts none of its rows, when a part cannot be read", async () => {
    const { service, stored } = countHarness({ rows });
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
    const { service, stored, meter } = countHarness({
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
