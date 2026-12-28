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

interface LockingClient {
  query(text: string): Promise<unknown>;
}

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

  /** How many statements wait for a lock of `pid`, also behind another that waits for it. */
  const waitingBehind = async (pid: number) => {
    const { rowCount } = await postgres.pool.query(
      `WITH RECURSIVE waiting AS (
         SELECT $1::int AS pid
         UNION SELECT a.pid FROM pg_stat_activity a, waiting w WHERE w.pid = ANY (pg_blocking_pids(a.pid)))
       SELECT 1 FROM waiting WHERE pid <> $1`,
      [pid],
    );
    return rowCount;
  };

  /**
   * Runs `use` while a transaction locks the row of `org_a`. It ends with the connection, also
   * after a failure: the clean-up of each test would wait for the lock.
   */
  const withRowLocked = async (
    use: (lock: { client: LockingClient; pid: number }) => Promise<void>,
  ) => {
    const client = await postgres.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT pg_backend_pid() AS pid");
      await client.query(`SELECT 1 FROM "Organization" WHERE "id" = 'org_a' FOR NO KEY UPDATE`);
      await use({ client, pid: rows[0].pid });
    } finally {
      client.release(true);
    }
  };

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
    let isHeld = false;
    let wasHeldBefore = true;
    let holding = Promise.resolve("");
    await withRowLocked(async ({ client: switching, pid }) => {
      holding = fill({ lines: ["org_a"], args: ["--list=held", "--dry-run=false"] }).then(
        (printed) => {
          isHeld = true;
          return printed;
        },
      );
      await expect.poll(() => waitingBehind(pid)).toBeGreaterThan(0);
      wasHeldBefore = isHeld;
      await switching.query(
        `UPDATE "Organization" SET "privateClickHouseLabel" = 'placement_free1' WHERE "id" = 'org_a'`,
      );
      await switching.query("COMMIT");
    }).finally(() => Promise.allSettled([holding]));

    expect(wasHeldBefore).toBe(false);
    expect(await holding).toContain("Held, but a placement serves them already: 1");
  });

  /** @scenario "Two runs that change one list at the same time each count their own changes" */
  it.each([
    { change: "adds", flags: ["--reason=a test"], printed: "Added to the approved list" },
    { change: "takes off", flags: ["--remove"], printed: "Taken off the approved list" },
  ])("counts one change where two runs wait and each $change it", async ({ flags, printed }) => {
    const isRemoved = flags.includes("--remove");
    if (isRemoved) await fill({ lines: ["org_a"], args: ["--list=approved", "--dry-run=false"] });
    const args = ["--list=approved", "--dry-run=false", ...flags];
    let both: Promise<string>[] = [];
    await withRowLocked(async ({ client: first, pid }) => {
      both = [fill({ lines: ["org_a"], args }), fill({ lines: ["org_a"], args })];
      await expect.poll(() => waitingBehind(pid)).toBe(2);
      await first.query("COMMIT");
    }).finally(() => Promise.allSettled(both));

    const printouts = await Promise.all(both);
    const lines = printouts.map((text) => text.split("\n").find((l) => l.startsWith(printed)));
    expect(new Set(lines)).toEqual(new Set([`${printed}: 0 of 0`, `${printed}: 1 of 1`]));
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
