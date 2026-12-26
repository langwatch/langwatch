/** @see modules/staff-access/specs/staff-access-functions-logs.feature */
import { describe, expect, it } from "vitest";

import { logRowKeyOf, logRowsOf, tenantIdsNamedBy, withKnownTenants } from "../log-group.rules.ts";

const hour = (n: number) => Date.parse("2026-11-02T00:00:00Z") / 1000 + n * 3_600;

describe("logRowsOf", () => {
  /** @scenario "Groups that differ only in a field not asked for are added up" */
  it("adds up the buckets of groups that read alike", () => {
    const rows = logRowsOf({
      fields: ["projection"],
      groups: [
        { by: { projection: "traceSummary", tenant: "project_a" }, points: [[hour(1), 2]] },
        {
          by: { projection: "traceSummary", tenant: "project_b" },
          points: [
            [hour(0), 1],
            [hour(1), 3],
          ],
        },
      ],
    });

    expect(rows).toEqual([
      {
        by: { projection: "traceSummary" },
        records: 6,
        firstBucketAt: "2026-11-02T00:00:00.000Z",
        lastBucketAt: "2026-11-02T01:00:00.000Z",
        times: ["2026-11-02T00:00:00.000Z", "2026-11-02T01:00:00.000Z"],
        counts: [1, 5],
      },
    ]);
  });

  it.each([
    ["a sentence", "Olivia of ACME", "other"],
    ["an address", "olivia@acme.test", "other"],
    ["a URL", "https://files.acme.test/a", "other"],
    ["a queue's logged name", "{event-sourcing/jobs}", "event-sourcing/jobs"],
    ["a name without braces", "event-sourcing/jobs", "event-sourcing/jobs"],
  ])("reads %s as %s", (_name, value, expected) => {
    const [row] = logRowsOf({
      fields: ["queue"],
      groups: [{ by: { queue: value }, points: [[hour(0), 1]] }],
    });

    expect(row?.by).toEqual({ queue: expected });
  });

  it.each([
    ["service", "worker", "worker"],
    ["service", "unlisted_service", "other"],
    ["level", "warn", "warn"],
    ["level", "verbose", "other"],
    ["level", "unset", "unset"],
  ] as const)("reads the %s %s as %s", (field, value, expected) => {
    const [row] = logRowsOf({
      fields: [field],
      groups: [{ by: { [field]: value }, points: [[hour(0), 1]] }],
    });

    expect(row?.by).toEqual({ [field]: expected });
  });

  it("leaves out a group without records and names a field the reader left out", () => {
    const rows = logRowsOf({
      fields: ["queue"],
      groups: [
        { by: { queue: "a" }, points: [] },
        { by: {}, points: [[hour(0), 1]] },
      ],
    });

    expect(rows.map(({ by }) => by)).toEqual([{ queue: "unset" }]);
  });
});

describe("logRowKeyOf", () => {
  it("sorts most records first", () => {
    const rows = logRowsOf({
      fields: ["queue"],
      groups: [
        { by: { queue: "few" }, points: [[hour(0), 9]] },
        { by: { queue: "most" }, points: [[hour(0), 1_000]] },
        { by: { queue: "more" }, points: [[hour(0), 10]] },
      ],
    });
    const keyed = rows.map((row) => ({ key: logRowKeyOf(row), queue: row.by.queue }));
    keyed.sort((a, b) => (a.key < b.key ? -1 : 1));

    expect(keyed.map(({ queue }) => queue)).toEqual(["most", "more", "few"]);
  });
});

describe("tenantIdsNamedBy", () => {
  it("names each id once and leaves out a value that is no id", () => {
    const groups = ["project_a", "", "Olivia of ACME", "unset", "other", "project_a"].map(
      (tenant) => ({ by: { tenant }, points: [] }),
    );

    expect(tenantIdsNamedBy([...groups, { by: {}, points: [] }])).toEqual(["project_a"]);
  });
});

describe("withKnownTenants", () => {
  it.each([
    ["project_a", "project_a"],
    ["project_gone", "unknown"],
    ["unset", "unset"],
    ["other", "other"],
    ["Olivia of ACME", "other"],
    ["", "other"],
  ])("reads %j as %s", (tenant, expected) => {
    const [group] = withKnownTenants({
      groups: [{ by: { tenant }, points: [[hour(0), 1]] }],
      knownIds: new Set(["project_a"]),
    });

    expect(group?.by).toEqual({ tenant: expected });
  });
});
