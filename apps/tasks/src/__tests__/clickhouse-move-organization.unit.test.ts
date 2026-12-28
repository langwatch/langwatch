/** @see specs/private-dataplane/clickhouse-live-switch.feature */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { describe, expect, it, vi } from "vitest";

import { parseMoveOrganizationArguments } from "../clickhouse-move-organization.arguments.ts";
import { clickhouseMoveOrganization, runMove } from "../clickhouse-move-organization.ts";

/** Nothing answers there: a task that reads Postgres fails by another name. */
const { client } = PrismaConnectionService.create({
  guard: PrismaTenancyGuardService.create(),
  logger: createLogger("langwatch:tasks:test:move-organization"),
}).connect(
  PrismaConfigService.create().resolve({ databaseUrl: "postgresql://127.0.0.1:1/none", log: [] }),
);

/** The move task while another run holds the upgrade lease, with no server configured. */
function besideAnUpgrade() {
  const hold = vi.fn(() => Promise.reject(new Error("Another run holds the upgrade lease")));
  const database = { client, sql: { query: vi.fn() }, hold };
  const move = (...flags: string[]) =>
    clickhouseMoveOrganization({
      input: { environment: {}, connections: { database } },
      args: ["--org", "org_1", "--label", "acme", ...flags],
    });
  return { hold, move };
}

const flags = (...given: string[]) =>
  parseMoveOrganizationArguments(["--org", "org_1", "--label", "acme", ...given]);

describe("given the flags of an operator", () => {
  /** @scenario "The move task runs only what its flags say" */
  it.each([
    [[], { direction: "out", action: "plan", goneAfterMs: undefined }],
    [["--dry-run=false"], { direction: "out", action: "run" }],
    [["--to", "shared"], { direction: "back", action: "plan" }],
    [["--to", "shared", "--dry-run=false"], { direction: "back", action: "run" }],
    [["--undo"], { action: "undo" }],
    [["--gone-after-minutes", "30"], { goneAfterMs: 1_800_000 }],
  ])("reads %j", (given, meant) => {
    expect(flags(...given)).toMatchObject({ organizationId: "org_1", label: "acme", ...meant });
  });

  /** @scenario "The start of a copy that failed can be told, and never moves forward" */
  it("reads when a copy began, and refuses a time without its zone", () => {
    const { copyBeganAt } = flags("--copy-began-at", "2027-01-31T09:00:00Z");

    expect(copyBeganAt?.toString()).toBe("2027-01-31T09:00:00Z");
    expect(() => flags("--copy-began-at", "2027-01-31T09:00:00")).toThrow(
      "--copy-began-at takes a time with its zone",
    );
  });

  /** @scenario "The copy takes little of the shared server unless told otherwise" */
  it.each([
    [[], { maxServerMemoryPercent: 80, minFreeDiskPercent: 10 }],
    [["--max-server-memory-percent=60"], { maxServerMemoryPercent: 60, minFreeDiskPercent: 10 }],
    [["--min-free-disk-percent=5"], { maxServerMemoryPercent: 80, minFreeDiskPercent: 5 }],
    [["--max-server-memory-percent=0"], { maxServerMemoryPercent: 0 }],
  ])("reads the server limits of %j", (given, limits) => {
    expect(flags(...given)).toMatchObject(limits);
  });

  /** @scenario "The move task runs only what its flags say" */
  it.each([
    ["no organization", () => parseMoveOrganizationArguments(["--label", "acme"]), /^Usage/],
    ["no label", () => parseMoveOrganizationArguments(["--org", "org_1"]), /^Usage/],
    ["another server", () => flags("--to", "elsewhere"), /^Usage/],
    ["an unclear dry run", () => flags("--dry-run=no"), /takes true or false/],
    ["a dry run of an undo", () => flags("--undo", "--dry-run=true"), /has no dry run/],
    ["a flag it does not know", () => flags("--force"), /Unknown option/],
  ])("refuses %s", (_case, parse, reason) => {
    expect(parse).toThrow(reason);
  });
});

describe("given a move with a time of silence of its own", () => {
  /** @scenario "A process counts as dead only after its longest statement" */
  it.each(["0", "10"])("refuses %s minutes before it asks for the lease", async (minutes) => {
    const { hold, move } = besideAnUpgrade();

    await expect(move("--dry-run=false", "--gone-after-minutes", minutes)).rejects.toThrow(
      "--gone-after-minutes takes 11 or more",
    );
    expect(hold).not.toHaveBeenCalled();
  });
});

describe("given an upgrade that runs", () => {
  /** @scenario "A move and an upgrade never run at the same time" */
  it.each(["--dry-run=false", "--undo"])("does nothing with %s", async (flag) => {
    const { move } = besideAnUpgrade();

    await expect(move(flag)).rejects.toThrow("Another run holds the upgrade lease");
  });

  /** @scenario "A move and an upgrade never run at the same time" */
  it("plans without the lease", async () => {
    const { hold, move } = besideAnUpgrade();

    await expect(move()).rejects.toThrow(/CLICKHOUSE_/);
    expect(hold).not.toHaveBeenCalled();
  });
});

describe("given a move that switched", () => {
  /** @scenario "Missing rows fail the task" */
  it("fails with the tables and the number of rows the new server lacks", async () => {
    const missing = [{ table: "trace_summaries", rows: 21 }];
    const driver = {
      run: () =>
        Promise.resolve({ heldForMs: 1, late: [], unchecked: [], isLateWatched: true, missing }),
    };

    await expect(runMove({ driver, areKeysLate: () => false })).rejects.toMatchObject({
      code: "rows_missing_on_the_new_server",
      message: expect.stringContaining("trace_summaries 21"),
    });
  });
});
