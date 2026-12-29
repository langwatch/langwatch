/** @vitest-environment node */

/**
 * The fence of a managed server, on a real ClickHouse whose users are made through SQL: the role a
 * move's writes run with is taken from the app's user, which then writes no more.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { randomBytes } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { managedAppWriteRoleOf, provisionManagedAppUser } from "../managed-server.app-user.ts";
import { rowsOf } from "../organization-copy.replicas.ts";
import type { MoveWay } from "../organization-move.fence.ts";
import { RoleFence } from "../organization-move.role-fence.ts";
import { OrganizationMoveServer } from "../organization-move.server.ts";
import { HAS_CLICKHOUSE } from "./support/organization-move.harness.ts";

const timeoutMs = 20_000;

describe.skipIf(!HAS_CLICKHOUSE)("given the app's user of a managed server", () => {
  let admin: ClickHouseClient;
  let app: ClickHouseClient;
  let server: OrganizationMoveServer;
  let fence: RoleFence;
  let database: string;
  let user: string;
  let writer: string;

  const fenceWith = (client: ClickHouseClient, hasOthers = false) =>
    RoleFence.create({ server, app: client, user, label: user, hasOthers });
  const notes = () =>
    rowsOf<{ Id: string }>({
      client: admin,
      query: "SELECT Id FROM notes ORDER BY Id",
      params: {},
    });
  const write = ({ id, role }: { id: string; role?: string | null }) =>
    app
      .command({ query: `INSERT INTO notes VALUES ('t', '${id}')`, ...(role ? { role } : {}) })
      .then(
        () => "stored",
        () => "refused",
      );
  /** The fence as a prepared move leaves it: writes may name the move's role and no other. */
  async function preparedWay(): Promise<MoveWay> {
    const way = await fence.open({ number: 1, timeoutMs });
    await fence.closeDirect({ timeoutMs });
    return way;
  }

  beforeEach(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "managed-app-user",
      names: ["server"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
    const run = randomBytes(5).toString("hex");
    database = `managed_app_user_fence_${run}`;
    user = `langwatch_fence_${run}`;
    writer = managedAppWriteRoleOf({ user });
    const setup = createClient({ url: endpoint.url });
    await setup.command({ query: `CREATE DATABASE ${database}` });
    await setup.close();
    const named = new URL(endpoint.url);
    named.pathname = `/${database}`;
    admin = createClient({ url: named.toString() });
    await admin.command({
      query: "CREATE TABLE notes (TenantId String, Id String) ENGINE = MergeTree ORDER BY Id",
    });
    const adminUrl = named.toString();
    named.username = user;
    named.password = "made-up";
    await provisionManagedAppUser({ adminUrl, appUrl: named.toString() });
    app = createClient({ url: named.toString() });
    server = await OrganizationMoveServer.open({ client: admin, database, cluster: undefined });
    fence = fenceWith(app);
  }, 60_000);

  afterEach(async () => {
    await fence.dropAll();
    await app.close();
    await admin.command({ query: `DROP USER IF EXISTS ${user}` });
    await admin.command({ query: `DROP ROLE IF EXISTS ${writer}, ${user}_other` });
    await admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    await admin.close();
  }, 60_000);

  /** @scenario "A managed server is closed by taking a role away" */
  it("refuses a write that names no role once prepared, and every write once closed", async () => {
    await fence.assertReady();
    const way = await preparedWay();
    const prepared = [await write({ id: "a" }), await write({ id: "b", role: way.writeRole })];
    await fence.close({ way, timeoutMs });
    const closed = [await write({ id: "c" }), await write({ id: "d", role: way.writeRole })];
    const returned = await write({ id: "e", role: way.returnRole });
    await fence.openDirect({ timeoutMs });
    await fence.dropAll();

    expect([prepared, closed, returned]).toEqual([
      ["refused", "stored"],
      ["refused", "refused"],
      "stored",
    ]);
    expect(await write({ id: "f" })).toBe("stored");
    expect(await write({ id: "g", role: way.returnRole })).toBe("refused");
    expect(await notes()).toEqual([{ Id: "b" }, { Id: "e" }, { Id: "f" }]);
  }, 60_000);

  /** @scenario "Closing a managed server waits for a write that already runs" */
  it("closes only once a write that already runs has stored all its rows", async () => {
    const way = await preparedWay();
    const running = app.command({
      query:
        "INSERT INTO notes SELECT 't', toString(number) FROM numbers(4) WHERE sleepEachRow(0.75) = 0 SETTINGS max_block_size = 1",
      role: way.writeRole ?? "",
    });
    await vi.waitFor(
      async () => {
        const running = await server.countPerReplica({
          from: "system.processes",
          // A listed statement may still be refused; one that read a row runs to its end.
          counted: "user = {user:String} AND query_kind = 'Insert' AND read_rows > 0",
          params: { user },
        });
        expect(running[0]?.found).toBe(1);
      },
      { timeout: 10_000 },
    );

    await fence.close({ way, timeoutMs });
    const stored = await notes();
    await running;

    expect(stored).toHaveLength(4);
  }, 60_000);

  /** An insert that stores a row each 0.75 s, once it runs. */
  async function longWrite({ rows, role }: { rows: number; role: string | null }) {
    const query_id = `fence_${randomBytes(5).toString("hex")}`;
    let hasEnded = false;
    const ended = app
      .command({
        query: `INSERT INTO notes SELECT 't', toString(number) FROM numbers(${rows})
          WHERE sleepEachRow(0.75) = 0 SETTINGS max_block_size = 1`,
        role: role ?? "",
        query_id,
      })
      .then(() => (hasEnded = true));
    await vi.waitFor(
      async () => {
        const [running] = await server.countPerReplica({
          from: "system.processes",
          counted: "query_id = {query_id:String} AND read_rows > 0",
          params: { query_id },
        });
        expect(running?.found).toBe(1);
      },
      { timeout: 10_000 },
    );
    return { ended, hasEnded: () => hasEnded };
  }

  /** @scenario "Closing a placement waits only for writes from before it closed" */
  it("waits for a write from before it closed, and not for the later ones of others", async () => {
    const placement = fenceWith(app, true);
    const way = await preparedWay();
    const before = await longWrite({ rows: 5, role: way.writeRole });
    let others: Awaited<ReturnType<typeof longWrite>> | undefined;
    const looks = vi.spyOn(server, "countPerReplica");
    const closing = placement.close({ way, timeoutMs }).then(() => ({
      before: before.hasEnded(),
      others: others?.hasEnded(),
    }));
    // It looks for running writes once the role is gone.
    await vi.waitFor(() =>
      expect(looks).toHaveBeenCalledWith(
        expect.objectContaining({
          params: expect.objectContaining({ sinceGone: expect.any(Number) }),
        }),
      ),
    );
    others = await longWrite({ rows: 12, role: way.returnRole });

    expect(await closing).toEqual({ before: true, others: false });
    await Promise.all([before.ended, others.ended]);
  }, 60_000);

  /** @scenario "A managed server counts as closed only when every replica took the role away" */
  it("is not closed while one replica still has the role", async () => {
    const way = await preparedWay();
    const seen = vi.spyOn(server, "countPerReplica").mockImplementation(async () => [
      { replica: "a", found: 0 },
      { replica: "b", found: 1 },
    ]);
    Object.assign(server, { replicas: 2 });

    await expect(fence.close({ way, timeoutMs: 500 })).rejects.toThrow(/is gone: a 0, b 1$/);
    seen.mockRestore();
  }, 60_000);

  /** @scenario "A managed server counts as closed only when every replica took the role away" */
  it("is not closed when a write as the dropped role is accepted", async () => {
    const way = await preparedWay();
    const accepting = new Proxy(app, {
      get: (client, property) =>
        property === "command" ? async () => undefined : Reflect.get(client, property),
    });

    await expect(fenceWith(accepting).close({ way, timeoutMs })).rejects.toThrow(
      /a write as \S+ was not refused/,
    );
  }, 60_000);

  /** @scenario "A managed server whose user the fence cannot close starts no move" */
  it.each([
    [
      "a second role",
      () => [`CREATE ROLE ${user}_other`, `GRANT ${user}_other TO ${user}`],
      /exactly one role/,
    ],
    ["no default role", () => [`ALTER USER ${user} DEFAULT ROLE NONE`], /exactly one role/],
    [
      "a right of its own",
      () => [`GRANT INSERT ON ${database}.* TO ${user}`],
      /holds INSERT itself/,
    ],
    [
      "inserts answered before they are stored",
      () => [`ALTER USER ${user} SETTINGS wait_for_async_insert = 0`],
      /answered before they are stored/,
    ],
  ])(
    "is refused with %s",
    async (_case, statements, reason) => {
      for (const query of statements()) await admin.command({ query });

      await expect(fence.assertReady()).rejects.toThrow(reason);
    },
    60_000,
  );
});
