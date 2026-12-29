/**
 * The lists of the organizations a group may take to a placement, filled from a private file, on a
 * real Postgres. Requires LANGWATCH_TEST_DATABASE_URL.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 * @vitest-environment node
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { organizationsThatMayMove } from "@langwatch/process-stores/placement-group";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { clickhousePlacementList } from "../clickhouse-placement-list.ts";
import type { LeasedRun } from "../migration-lock.ts";
import { openPlacementPostgres, type PlacementPostgres } from "./support/placement-postgres.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

describe.skipIf(!DB_URL)("given organizations and a private file of their ids", () => {
  let postgres: PlacementPostgres;
  let folder: string;

  const fill = async ({ lines, args }: { lines: readonly string[]; args: readonly string[] }) => {
    const file = join(folder, "ids.txt");
    await writeFile(file, lines.join("\n"));
    let printed = "";
    await clickhousePlacementList({
      input: {
        environment: {},
        connections: {
          database: {
            client: postgres.client,
            sql: postgres.pool,
            hold: (run: LeasedRun) => run({ signal: new AbortController().signal }),
          },
        },
      },
      args: [`--file=${file}`, "--reason=a test", ...args],
      output: { write: (line) => (printed += line) },
    });
    return printed;
  };
  const mayMove = () =>
    organizationsThatMayMove({ client: postgres.client, limit: 10, except: [] });

  beforeAll(async () => {
    postgres = await openPlacementPostgres({ url: DB_URL ?? "", name: `placement_list_${RUN}` });
    folder = await mkdtemp(join(tmpdir(), "placement-list-"));
  }, 60_000);

  beforeEach(async () => {
    await postgres.add({ org_a: "project_a", org_b: "project_b", org_c: "project_c" });
    for (const organizationId of ["org_a", "org_b", "org_c"]) {
      await postgres.takeOff({ organizationId, decision: "approved" });
    }
  });

  afterEach(async () => {
    await postgres.clear();
  });

  afterAll(async () => {
    await postgres?.close();
    await rm(folder, { recursive: true, force: true });
  });

  /** @scenario "A private file of ids fills a list, and only numbers are printed" */
  it("approves every organization of the file, and prints no id", async () => {
    const lines = ["org_a", "org_b\r", "org_a", "", "org_none"];
    const args = ["--list=approved", "--dry-run=false"];

    const printed = await fill({ lines, args });
    const again = await fill({ lines, args });

    expect(await mayMove()).toEqual(["org_a", "org_b"]);
    expect(printed).toBe(
      [
        "In the file: 3 organizations, 1 repeated lines",
        "Not an organization, left out: 1",
        "Added to the approved list: 2 of 2",
        "Already on the approved list: 0",
        "The lists now: 2 approved, 0 held, 0 on both, which stay",
        "Held, but a placement serves them already: 0",
        "A group may take 2 organizations now",
        "",
      ].join("\n"),
    );
    expect(again).toContain("Added to the approved list: 0 of 0\nAlready on the approved list: 2");
  });

  /** @scenario "Filling a list writes nothing until it is told to" */
  it("only counts without --dry-run=false", async () => {
    const printed = await fill({ lines: ["org_a", "org_b"], args: ["--list=approved"] });

    expect(await mayMove()).toEqual([]);
    expect(printed).toContain("Added to the approved list: 0 of 2");
    expect(printed).toContain("dry run: nothing was written");
  });

  /** @scenario "An organization on both lists stays" */
  it("lets no group take an organization that is approved and held", async () => {
    await fill({ lines: ["org_a", "org_b"], args: ["--list=approved", "--dry-run=false"] });
    const held = await fill({ lines: ["org_a"], args: ["--list=held", "--dry-run=false"] });
    const whileHeld = await mayMove();
    const released = await fill({
      lines: ["org_a"],
      args: ["--list=held", "--remove", "--dry-run=false"],
    });

    expect(whileHeld).toEqual(["org_b"]);
    expect(held).toContain("2 approved, 1 held, 1 on both, which stay");
    expect(held).toContain("A group may take 1 organizations now");
    expect(released).toContain("Taken off the held list: 1 of 1");
    expect(await mayMove()).toEqual(["org_a", "org_b"]);
  });

  /** @scenario "A hold waits for a switch that began before it" */
  it("holds an organization only once the switch that has it ended, and says so", async () => {
    const switching = await postgres.pool.connect();
    await switching.query("BEGIN");
    const { rows } = await switching.query("SELECT pg_backend_pid() AS pid");
    await switching.query(`SELECT 1 FROM "Organization" WHERE "id" = 'org_a' FOR NO KEY UPDATE`);
    let isHeld = false;
    const holding = fill({ lines: ["org_a"], args: ["--list=held", "--dry-run=false"] }).then(
      (printed) => {
        isHeld = true;
        return printed;
      },
    );
    await expect
      .poll(async () => {
        const waiting = await postgres.pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))",
          [rows[0].pid],
        );
        return waiting.rowCount;
      })
      .toBeGreaterThan(0);
    const wasHeldBefore = isHeld;
    await switching.query(
      `UPDATE "Organization" SET "privateClickHouseLabel" = 'placement_free1' WHERE "id" = 'org_a'`,
    );
    await switching.query("COMMIT");
    switching.release();

    expect(wasHeldBefore).toBe(false);
    expect(await holding).toContain("Held, but a placement serves them already: 1");
  });

  /** @scenario "A line of the file that is no id stops the task" */
  it("names the line that is no id, without its text, and writes nothing", async () => {
    const filling = fill({
      lines: ["org_a", "org_b,free,private words"],
      args: ["--list=approved", "--dry-run=false"],
    }).catch((error: unknown) => String(error));

    expect(await filling).toMatch(/^Error: Line 2 of the file is not one organization id/);
    expect(await filling).not.toContain("org_b");
    expect(await mayMove()).toEqual([]);
  });
});
