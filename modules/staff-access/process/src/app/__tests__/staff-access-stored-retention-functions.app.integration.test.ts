/**
 * The stored-retention ops function end to end through the module: request, passkey approval,
 * redeem, call. Data-retention is a stand-in; what it counts is proven in its own module.
 * @see modules/staff-access/specs/staff-access-functions-stored-retention.feature
 */
import type { StoredRetentionCount } from "@langwatch/data-retention-contract";
import {
  STAFF_ACCESS_STORED_RETENTION_LIMITS,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { codeOf, redeemedSession, staffAccessWorld } from "./support/staff-access-world.ts";

const NAME = "platform.stored_retention";
type Output = StaffAccessFunctionOutput<typeof NAME>;

const tableOf = ({
  projectId = "project_1",
  table,
  retentionDays,
}: {
  projectId?: string;
  table: string;
  retentionDays: number;
}): StoredRetentionCount => ({
  projectId,
  table,
  retentionClass: "traces",
  settingDays: 91,
  oldestDay: "2026-11-20",
  maxMissingDays: 53,
  gone: null,
  hasDeleteRule: true,
  isListed: true,
  stamps: [
    {
      retentionDays,
      rows: 12,
      pastDateRows: 4,
      keepsShorter: retentionDays < 91,
      keepsLonger: retentionDays > 91,
    },
  ],
});
const GONE = {
  meteredDays: 60,
  goneDays: 7,
  goneEvents: 900,
  firstGoneDay: "2026-10-01",
  lastGoneDay: "2026-10-07",
};
const EMPTIED: StoredRetentionCount = {
  ...tableOf({ table: "simulation_runs", retentionDays: 91 }),
  oldestDay: null,
  maxMissingDays: null,
  stamps: [],
  gone: GONE,
};
const SHORTER = tableOf({ table: "stored_spans", retentionDays: 49 });
const EXACT = tableOf({ table: "trace_summaries", retentionDays: 91 });
const LONGER = tableOf({ table: "log_records", retentionDays: 182 });

async function caller() {
  const world = staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
  const session = await redeemedSession({ world, scopes: ["ops:read"], functions: [NAME] });
  const call = async (input: unknown) =>
    (await world.app.callFunction({ session, name: NAME, input })).output as Output;
  const { storedRetention } = world.state;
  storedRetention.projectIds = ["project_1", "project_2", "project_3"];
  storedRetention.counts = [SHORTER, EXACT, LONGER];
  return { call, storedRetention, world };
}

describe("platform.stored_retention", () => {
  /** @scenario "platform.stored_retention answers the tables whose rows differ from the setting" */
  it("answers the table on fewer days with its days, dates and counts", async () => {
    const { call, storedRetention } = await caller();

    expect(await call({})).toEqual({
      items: [
        {
          projectId: "project_1",
          table: "stored_spans",
          category: "traces",
          settingDays: 91,
          rows: 12,
          shorterRows: 12,
          longerRows: 0,
          pastDateRows: 4,
          shorterPastDateRows: 4,
          oldestDay: "2026-11-20",
          maxMissingDays: 53,
          gone: null,
          hasDeleteRule: true,
          isListed: true,
          stamps: { "49": { rows: 12, pastDateRows: 4 } },
        },
      ],
      total: 1,
      truncated: false,
      nextCursor: null,
      projectsCounted: 3,
      unread: {},
    });
    expect(storedRetention.asks).toEqual([["project_1", "project_2", "project_3"]]);
  });

  /** @scenario "platform.stored_retention answers the tables asked for" */
  it.each([
    { show: "shorter", tables: ["stored_spans"] },
    { show: "longer", tables: ["log_records"] },
    { show: "different", tables: ["stored_spans", "log_records"] },
    { show: "all", tables: ["stored_spans", "trace_summaries", "log_records"] },
  ])("answers $tables for $show", async ({ show, tables }) => {
    const { call } = await caller();

    expect((await call({ show })).items.map((item) => item.table)).toEqual(tables);
  });

  /** @scenario "platform.stored_retention answers the days already gone" */
  it("answers a table whose days are gone, also when no row is left", async () => {
    const { call, storedRetention } = await caller();
    storedRetention.counts = [EXACT, EMPTIED];

    expect((await call({})).items).toEqual([
      expect.objectContaining({ table: "simulation_runs", rows: 0, stamps: {}, gone: GONE }),
    ]);
  });

  /** @scenario "platform.stored_retention reads the platform on from its cursor" */
  it("counts the projects after the last one counted, to the end", async () => {
    const { call, storedRetention } = await caller();

    const first = await call({ limit: 2 });
    expect(first).toMatchObject({ truncated: true, nextCursor: expect.any(String) });
    const last = await call({ limit: 2, cursor: first.nextCursor });

    expect(storedRetention.asks).toEqual([["project_1", "project_2"], ["project_3"]]);
    expect(last).toMatchObject({ truncated: false, nextCursor: null, projectsCounted: 1 });
    expect(await codeOf(call({ cursor: "another" }))).toBe("staff_function_bad_cursor");
  });

  /** @scenario "platform.stored_retention counts one project when it is named" */
  it("counts the named project alone", async () => {
    const { call, storedRetention } = await caller();

    await call({ projectId: "project_2" });

    expect(storedRetention.asks).toEqual([["project_2"]]);
  });

  /** @scenario "platform.stored_retention answers in its time and names what it did not reach" */
  it("reads for twenty seconds, names the rest and keeps the cursor", async () => {
    const { call, storedRetention, world } = await caller();
    storedRetention.unread = [{ table: "simulation_runs", projectIds: ["project_1", "project_2"] }];

    const answer = await call({ limit: 2 });

    expect(storedRetention.deadlinesAtMs).toEqual([
      world.state.at.epochMilliseconds + STAFF_ACCESS_STORED_RETENTION_LIMITS.deadlineMs,
    ]);
    expect(answer).toMatchObject({
      items: [{ table: "stored_spans" }],
      unread: { simulation_runs: ["project_1", "project_2"] },
      nextCursor: expect.any(String),
    });
  });

  /** @scenario "platform.stored_retention names a table it could not read" */
  it("names what was not read", async () => {
    const { call, storedRetention } = await caller();
    storedRetention.unread = [
      { table: "simulation_runs", projectIds: ["project_1"] },
      { table: "simulation_runs", projectIds: ["project_2"] },
      { table: null, projectIds: ["project_3"] },
    ];

    expect((await call({})).unread).toEqual({
      simulation_runs: ["project_1", "project_2"],
      "*": ["project_3"],
    });
  });
});
