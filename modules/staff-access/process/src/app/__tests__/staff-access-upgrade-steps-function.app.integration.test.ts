/**
 * `upgrade.steps` end to end through the module: request, passkey approval, redeem, call.
 * @see modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { OpsUpgradeStep } from "@langwatch/ops-contract";
import type { StaffAccessFunctionOutput } from "@langwatch/staff-access-contract";
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { failedStep } from "./support/staff-access-platform-peers.ts";
import {
  ACME,
  codeOf,
  GLOBEX,
  redeemedSession,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

type Steps = StaffAccessFunctionOutput<"upgrade.steps">;

const FUNCTION = "upgrade.steps";
const ACME_PROJECT = `${ACME.id}_project`;
const GLOBEX_PROJECT = `${GLOBEX.id}_project`;

/** A world, and a caller of the function on a redeemed ops:read session. */
async function upgradeSteps() {
  const world = staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
  const session = await redeemedSession({ world, scopes: ["ops:read"], functions: [FUNCTION] });
  const call = async (input: unknown = {}): Promise<Steps> =>
    (await world.app.callFunction({ session, name: FUNCTION, input })).output as Steps;
  return { state: world.state.platform, call };
}

const stepOf = (overrides: Partial<OpsUpgradeStep>): OpsUpgradeStep => ({
  ...failedStep(),
  ...overrides,
});

/** A sweep that ClickHouse stopped, its error quoting the statement and a row. */
const stoppedSweep = stepOf({
  id: "evaluation:redact-errors",
  kind: "data",
  mode: "background",
  attempt: 205,
  lastError:
    "Code: 241. DB::Exception: Memory limit (total) exceeded: would use 10.50 GiB, maximum: 9.00 GiB: " +
    "while reading 'Jane Doe called about invoice 99812' (MEMORY_LIMIT_EXCEEDED): " +
    "In scope SELECT Error FROM evaluation_runs WHERE TenantId = 'acme'",
  report: {
    afterTenantId: "project_before_acme",
    inTenant: { tenantId: ACME_PROJECT, afterKey: "row_of_jane" },
    rowsSeen: 1200,
    rowsRewritten: 40,
    keptRows: [{ tenantId: ACME_PROJECT, key: "kept_row_of_jane" }],
    keptByTenant: [{ tenantId: ACME_PROJECT, rows: 1 }],
    tenantsSkipped: 1,
    skippedTenants: [GLOBEX_PROJECT],
    pendingErasureCheck: null,
    unroutableErasureChecks: [
      { tenantId: GLOBEX_PROJECT, rows: [{ key: "row_1" }, { key: "row_2" }], writtenKeys: [] },
    ],
  },
});

describe("upgrade.steps", () => {
  /** @scenario "upgrade.steps answers every upgrade step as the Upgrades page lists it" */
  it("answers each step's facts and checkpoint numbers, and no stored text", async () => {
    const { call } = await upgradeSteps();

    const answered = await call();

    expect(answered.items.map(({ stepId, state }) => [stepId, state])).toEqual([
      ["api-key:release-old-grants", "pending"],
      ["dataset:move-records", "parked"],
      ["trace:add-cost-column", "done"],
      ["trace:backfill-costs", "failed"],
    ]);
    expect(answered.items[0]?.waitingOnProcesses).toBe(1);
    expect(answered.items[3]).toEqual({
      stepId: "trace:backfill-costs",
      kind: "data",
      mode: "blocking",
      release: "3.24.0",
      state: "failed",
      attempt: 2,
      startedAt: "2026-11-02T09:00:00.000Z",
      finishedAt: "2026-11-02T09:10:00.000Z",
      updatedAt: "2026-11-02T09:10:00.000Z",
      progress: null,
      checkpointCounts: { done: 4 },
      waitingOnProcesses: 0,
      error: expect.objectContaining({ code: "query_timeout" }),
      failedTargets: { items: [], total: 0, truncated: false, nextCursor: null },
      tenants: {
        held: 0,
        parked: 0,
        items: [],
        total: 0,
        truncated: false,
        nextCursor: null,
        scanComplete: true,
      },
    });
    const text = JSON.stringify(answered);
    expect(text).not.toContain("ACME");
    expect(text).not.toContain("stored_spans");
  });

  /** @scenario "upgrade.steps explains a failure recorded as other" */
  it("names the cause of an uncoded failure and withholds the statement and the row", async () => {
    const { state, call } = await upgradeSteps();
    state.upgradeSteps = [stoppedSweep];

    const answered = await call({ state: "failed" });

    const step = answered.items.find((item) => item.stepId === stoppedSweep.id);
    expect(step?.error).toMatchObject({
      code: "other",
      databaseCodes: ["clickhouse_241"],
      message:
        "Code: 241. DB::Exception: Memory limit (total) exceeded: would use 10.50 GiB, " +
        "maximum: 9.00 GiB: while reading …",
    });
    expect(step?.checkpointCounts).toEqual({
      rowsSeen: 1200,
      rowsRewritten: 40,
      keptRows: 1,
      keptByTenant: 1,
      tenantsSkipped: 1,
      skippedTenants: 1,
      unroutableErasureChecks: 1,
    });
    const text = JSON.stringify(answered);
    for (const stored of ["Jane", "invoice", "99812", "SELECT", "evaluation_runs", "of_jane"]) {
      expect(text).not.toContain(stored);
    }
  });

  /** @scenario "upgrade.steps narrows to one step and one state" */
  it("answers only the step asked for, or only the steps in the state asked for", async () => {
    const { call } = await upgradeSteps();
    const idsOf = (steps: Steps) => steps.items.map((item) => item.stepId);

    expect(idsOf(await call({ stepId: "dataset:move-records" }))).toEqual(["dataset:move-records"]);
    expect(idsOf(await call({ state: "done" }))).toEqual(["trace:add-cost-column"]);
    expect(idsOf(await call({ state: "parked" }))).toEqual(["dataset:move-records"]);
    expect(idsOf(await call({ stepId: "dataset:move-records", state: "done" }))).toEqual([]);
  });

  /** @scenario "upgrade.steps names the tenants a step held, parked or skipped" */
  it("names each tenant with its organization, state, counts and cleaned error", async () => {
    const { state, call } = await upgradeSteps();
    state.parkedTenants = 0;
    state.upgradeSteps = [stoppedSweep];
    const row = {
      migrationName: "dataset:move-records",
      updatedAt: new Date("2026-11-02T09:20:00Z"),
    };
    state.upgradeTenants = [
      {
        ...row,
        tenantId: ACME_PROJECT,
        status: "parked",
        report: { kind: "error", message: "Timeout exceeded while reading 'Jane Doe'" },
      },
      {
        ...row,
        tenantId: GLOBEX_PROJECT,
        status: "migrated",
        heldReason: "proof",
        report: { missingRows: 3, firstMissing: "row_of_jane" },
      },
      { ...row, tenantId: "project_settled", status: "migrated", report: null },
    ];

    const answered = await call();

    const tenantsOf = (id: string) => answered.items.find((item) => item.stepId === id)?.tenants;
    const unnamed = { heldFor: null, updatedAt: null, counts: {}, error: null };
    expect(tenantsOf("dataset:move-records")).toEqual({
      held: 1,
      parked: 1,
      items: [
        {
          tenantId: ACME_PROJECT,
          organizationId: ACME.id,
          state: "parked",
          heldFor: null,
          updatedAt: "2026-11-02T09:20:00.000Z",
          counts: {},
          error: {
            code: "other",
            databaseCodes: [],
            message: "Timeout exceeded while reading …",
            withheldWords: 2,
          },
        },
        {
          tenantId: GLOBEX_PROJECT,
          organizationId: GLOBEX.id,
          state: "held",
          heldFor: "proof",
          updatedAt: "2026-11-02T09:20:00.000Z",
          counts: { missingRows: 3 },
          error: null,
        },
      ],
      total: 2,
      truncated: false,
      nextCursor: null,
      scanComplete: true,
    });
    expect(tenantsOf(stoppedSweep.id)?.items).toEqual([
      { ...unnamed, tenantId: ACME_PROJECT, organizationId: ACME.id, state: "current" },
      {
        ...unnamed,
        tenantId: ACME_PROJECT,
        organizationId: ACME.id,
        state: "kept",
        counts: { rows: 1 },
      },
      {
        ...unnamed,
        tenantId: GLOBEX_PROJECT,
        organizationId: GLOBEX.id,
        state: "check-owed",
        counts: { rows: 2 },
      },
      { ...unnamed, tenantId: GLOBEX_PROJECT, organizationId: GLOBEX.id, state: "skipped" },
    ]);
  });

  /** @scenario "upgrade.steps answers the schema targets a step failed on" */
  it("answers each failed target with its own error, and no settled one", async () => {
    const { state, call } = await upgradeSteps();
    const id = "clickhouse:00042";
    state.upgradeSteps = [stepOf({ id, kind: "schema", lastError: "failed on shared" })];
    const target = { version: null, updatedAt: null };
    state.upgradeTargets[id] = [
      { ...target, target: "shared", status: "failed", lastError: "Code: 210. Connection refused" },
      { ...target, target: "private:one", status: "done", lastError: null },
    ];

    const [step] = (await call({ stepId: id })).items;

    expect(step?.error?.code).toBe("targets_failed");
    expect(step?.failedTargets.items).toEqual([
      {
        target: "shared",
        error: {
          code: "other",
          databaseCodes: ["clickhouse_210"],
          message: "Code: 210. Connection refused",
          withheldWords: 0,
        },
      },
    ]);
  });

  /** @scenario "upgrade.steps answers the schema targets a step failed on" */
  it("reads a step's failed targets on when an earlier one settles between two calls", async () => {
    const { state, call } = await upgradeSteps();
    const id = "clickhouse:00042";
    state.upgradeSteps = [stepOf({ id, kind: "schema", lastError: "failed on shared" })];
    const targets = Array.from({ length: 201 }, (_, at) => ({
      target: `private:org ${at}`,
      status: "failed",
      lastError: "Connection refused",
      version: null,
      updatedAt: null,
    }));
    state.upgradeTargets[id] = targets;

    const [first] = (await call({ stepId: id })).items;
    const targetCursor = first?.failedTargets.nextCursor;
    state.upgradeTargets[id] = targets.toSpliced(0, 1);
    const [rest] = (await call({ stepId: id, targetCursor })).items;

    expect(first?.failedTargets.items).toHaveLength(200);
    expect(rest?.failedTargets.items).toHaveLength(1);
    expect(JSON.stringify(first)).not.toContain("private:org ");
  });

  /** @scenario "upgrade.steps refuses a step nothing holds" */
  it("refuses an unknown step by name, and an input it does not read", async () => {
    const { call } = await upgradeSteps();

    await expect(codeOf(call({ stepId: "trace:no-such-step" }))).resolves.toBe("upgrade_not_found");
    await expect(codeOf(call({ state: "Failed; DROP" }))).resolves.toBe("staff_function_bad_input");
  });
});
