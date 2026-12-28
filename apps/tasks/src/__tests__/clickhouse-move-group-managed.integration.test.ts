/**
 * A group's way back from a placement whose server closes and opens by the rights of the app's
 * user, as a managed one does. Requires LANGWATCH_TEST_DATABASE_URL and
 * LANGWATCH_TEST_CLICKHOUSE_URL. Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, ClickHouseLogLevel, createClient } from "@clickhouse/client";
import type * as Migrations from "@langwatch/clickhouse-migrations";
import { managedAppWriteRoleOf, provisionManagedAppUser } from "@langwatch/clickhouse-migrations";
import { startMigratedTestClickHouses } from "@langwatch/clickhouse-migrations/testing";
import { ledgerTables } from "@langwatch/upgrade";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { clickhouseMoveGroup, type GroupStep } from "../clickhouse-move-group.ts";
import type { LeasedRun } from "../migration-lock.ts";
import { openPlacementPostgres, type PlacementPostgres } from "./support/placement-postgres.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const CH_URL = process.env.LANGWATCH_TEST_CLICKHOUSE_URL;
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const PLACEMENT = `placement_m${RUN}`;
const APP = `langwatch_group_${RUN}`;
const TIMEOUT_MS = 280_000;
/** Longer than the 60 s that a server which stays closed is given. */
const SILENT_FOR_S = 75;

const reached = vi.hoisted(() => ({ appUrl: "" }));

// A managed server has to be reached over TLS, which the test server has not. Its app's URL is all
// that differs: the rights, the servers and the task are the real ones.
vi.mock("@langwatch/clickhouse-migrations", async (importOriginal) => {
  const original = await importOriginal<typeof Migrations>();
  return {
    ...original,
    resolvePlacementMoveEndpoints: (
      input: Parameters<typeof original.resolvePlacementMoveEndpoints>[0],
    ) => {
      const endpoints = original.resolvePlacementMoveEndpoints(input);
      return { ...endpoints, staged: { ...endpoints.staged, appUrl: reached.appUrl } };
    },
  };
});

describe.skipIf(!DB_URL || !CH_URL)("given a group on a managed placement", () => {
  let postgres: PlacementPostgres;
  let shared: ClickHouseClient;
  let placement: ClickHouseClient;
  /** The placement as the app's processes reach it. */
  let app: ClickHouseClient;
  let environment: Record<string, string>;
  let roster: string;
  let dropServers: () => Promise<void>;
  const said: string[] = [];
  const [moved, stays] = [`a_${RUN}`, `n_${RUN}`];

  const move = ({
    args,
    goneAfterMs,
    afterStep,
    variables = {},
  }: {
    args: readonly string[];
    goneAfterMs?: number;
    afterStep?: (input: GroupStep) => Promise<void>;
    variables?: Record<string, string>;
  }) =>
    clickhouseMoveGroup({
      input: {
        environment: { ...environment, ...variables },
        connections: {
          database: {
            client: postgres.client,
            sql: postgres.pool,
            hold: (run: LeasedRun) => run({ signal: new AbortController().signal }),
          },
        },
      },
      args: ["--placement", PLACEMENT, "--max-server-memory-percent=0", ...args],
      timing: { watchLateMs: 0, ...(goneAfterMs === undefined ? {} : { goneAfterMs }) },
      ...(afterStep === undefined ? {} : { afterStep }),
    });
  const run = (...args: string[]) =>
    move({ args: ["--dry-run=false", "--min-free-disk-percent=1", ...args] });

  const write = async ({
    server,
    tenantId,
    trace,
  }: {
    server: ClickHouseClient;
    tenantId: string;
    trace: string;
  }) => {
    await server.command({
      query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt)
        SELECT {tenantId:String}, {trace:String}, at, at, now64(3)
        FROM (SELECT now64(3) - toIntervalHour(2) AS at)`,
      query_params: { tenantId, trace },
    });
  };

  const tracesOn = async (server: ClickHouseClient): Promise<string[]> => {
    const found = await server.query({
      query: `SELECT DISTINCT concat(TenantId, ' ', TraceId) AS row FROM trace_summaries
        WHERE TenantId IN ({moved:String}, {stays:String}) ORDER BY row`,
      query_params: { moved, stays },
      format: "JSONEachRow",
    });
    return (await found.json<{ row: string }>()).map(({ row }) => row);
  };

  /** A process that serves and that the roster last heard of some time ago. */
  const addSilentProcess = () =>
    postgres.pool.query(
      `INSERT INTO ${roster} ("process_id", "role", "image", "steps", "started_at", "heartbeat_at")
       VALUES ('pod-silent', 'worker', 'one', '[]', (now() - interval '1 hour') AT TIME ZONE 'UTC',
               (now() - $1 * interval '1 second') AT TIME ZONE 'UTC')`,
      [SILENT_FOR_S],
    );

  /** Puts the last word of that process further back, so that it must have died by then. */
  const silentSince = ({ seconds }: { seconds: number }) =>
    postgres.pool.query(
      `UPDATE ${roster} SET "heartbeat_at" = (now() - $1 * interval '1 second') AT TIME ZONE 'UTC'
       WHERE "process_id" = 'pod-silent'`,
      [seconds],
    );

  beforeAll(async () => {
    vi.spyOn(process.stdout, "write").mockImplementation((line) => said.push(String(line)) > 0);
    const [from, to] = await startMigratedTestClickHouses({
      suite: "move-group-managed",
      names: [`shared_${RUN}`, `placement_${RUN}`],
      environment: process.env,
    });
    if (!from || !to || !DB_URL) throw new Error("No migrated test databases");
    [shared, placement] = [createClient({ url: from.url }), createClient({ url: to.url })];
    const own = new URL(to.url);
    own.username = APP;
    own.password = "made-up";
    reached.appUrl = own.toString();
    await provisionManagedAppUser({ adminUrl: to.url, appUrl: reached.appUrl });
    // A test writes with it while it is closed, which the client would print as an error.
    app = createClient({ url: reached.appUrl, log: { level: ClickHouseLogLevel.OFF } });
    const port = await shared.query({
      query: "SELECT getServerPort('tcp_port') AS port",
      format: "JSONEachRow",
    });
    const [native] = await port.json<{ port: number }>();
    environment = {
      CLICKHOUSE_URL: from.url,
      [`CLICKHOUSE_URL__m${RUN}__${PLACEMENT}`]: to.url,
      CLICKHOUSE_COPY_SOURCE_ADDRESS: `127.0.0.1:${native?.port}`,
    };
    dropServers = async () => {
      const admin = createClient({ url: new URL("/", from.url).toString() });
      await admin.command({ query: `DROP USER IF EXISTS ${APP}` });
      await admin.command({ query: `DROP ROLE IF EXISTS ${managedAppWriteRoleOf({ user: APP })}` });
      for (const { database } of [from, to]) {
        await admin.command({ query: `DROP DATABASE ${database} SYNC` });
      }
      await Promise.all([admin, shared, placement, app].map((client) => client.close()));
    };
    postgres = await openPlacementPostgres({ url: DB_URL, name: `move_managed_${RUN}` });
    roster = (await ledgerTables({ postgres: postgres.pool })).roster;
    await postgres.hold("organization_on_a_plan");
    await postgres.add({ [moved]: `p${moved}`, [stays]: `p${stays}` });
    await postgres.client.organization.update({
      where: { id: stays },
      data: { privateClickHouseLabel: PLACEMENT },
    });
    await write({ server: shared, tenantId: moved, trace: "1" });
  }, TIMEOUT_MS);

  afterAll(async () => {
    vi.restoreAllMocks();
    await postgres?.close();
    await dropServers?.();
  }, TIMEOUT_MS);

  /** @scenario "A way back that could not open the placement again says so until it is open" */
  it(
    "names the undo, which fails while the placement is away and then opens it",
    async () => {
      const writer = managedAppWriteRoleOf({ user: APP });
      const closed = { code: "placement_still_closed" };
      const undo = (variables?: Record<string, string>) => move({ args: ["--undo"], variables });
      const roleOfOthers = async () => {
        const { writeRole, returnRole } =
          await postgres.client.clickHouseServerMove.findUniqueOrThrow({
            where: { organizationId: PLACEMENT },
          });
        return returnRole ?? writeRole;
      };

      const goingBack = move({
        args: ["--dry-run=false", "--min-free-disk-percent=1", "--to=shared", `--orgs=${stays}`],
        afterStep: async ({ step }) => {
          if (step !== "prepared") return;
          await placement.command({ query: `DROP ROLE ${writer}` });
          throw new Error("the way back stopped");
        },
      });

      await expect(goingBack).rejects.toMatchObject({
        code: "placement_move_incomplete",
        message: expect.stringContaining(`${PLACEMENT} is still closed for its own writers`),
      });
      const role = await roleOfOthers();
      expect(role).toMatch(/^langwatch_move_.*_return$/);
      const away = { [`CLICKHOUSE_URL__m${RUN}__${PLACEMENT}`]: "http://127.0.0.1:1/langwatch" };
      await expect(undo(away)).rejects.toMatchObject(closed);
      expect(await roleOfOthers()).toBe(role);

      await placement.command({ query: `CREATE ROLE ${writer}` });
      await placement.command({ query: `GRANT ${writer} TO ${APP}` });
      await placement.command({ query: `SET DEFAULT ROLE ${writer} TO ${APP}` });
      await expect(write({ server: app, tenantId: stays, trace: "0" })).rejects.toThrow(
        /Not enough privileges/,
      );
      await undo();
      await write({ server: app, tenantId: stays, trace: "0" });

      expect(await roleOfOthers()).toBeNull();
      expect(await tracesOn(placement)).toEqual([`${stays} 0`]);
      await placement.command({ query: "TRUNCATE TABLE trace_summaries" });
    },
    TIMEOUT_MS,
  );

  /** @scenario "A way back waits for a silent process, because the placement opens again" */
  /** @scenario "A check after a way back looks for rows that reached the placement" */
  it(
    "waits until a silent process must have died, and finds what one wrote there later",
    async () => {
      await run();
      await write({ server: app, tenantId: stays, trace: "3" });
      await addSilentProcess();
      said.length = 0;

      const goingBack = move({
        args: ["--dry-run=false", "--min-free-disk-percent=1", "--to=shared"],
        goneAfterMs: 60 * 60_000,
      });
      await Promise.race([
        vi.waitFor(() => expect(said.join("")).toContain("have died: pod-silent"), {
          timeout: 60_000,
        }),
        goingBack,
      ]);
      const saidBefore = said.join("");
      await write({ server: app, tenantId: moved, trace: "of-the-silent" });
      await silentSince({ seconds: 2 * 60 * 60 });
      await goingBack;

      expect(saidBefore).toContain("until silent processes have died: pod-silent");
      expect(saidBefore).not.toContain("Switched");
      const back = [`${moved} 1`, `${moved} of-the-silent`];
      expect(await tracesOn(shared)).toEqual(back);

      await move({ args: ["--check"] });
      // The others write on, and one process still writes for the group that left.
      await write({ server: app, tenantId: stays, trace: "4" });
      await write({ server: app, tenantId: moved, trace: "stray" });

      await expect(move({ args: ["--check"] })).rejects.toMatchObject({
        code: "rows_missing_on_the_new_server",
        message: expect.stringContaining("trace_summaries 1."),
      });
      expect(await tracesOn(shared)).toEqual(back);
      await run("--to=shared", `--orgs=${moved}`);
      expect(await tracesOn(shared)).toEqual([...back, `${moved} stray`]);
    },
    TIMEOUT_MS,
  );
});
