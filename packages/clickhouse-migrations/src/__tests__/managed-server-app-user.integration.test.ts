/**
 * @vitest-environment node
 * The app's own user of a managed server, on a real ClickHouse whose users are made through SQL.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { randomBytes } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { MOVE_NAME_PREFIX } from "@langwatch/clickhouse-client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ClickHouseMigrateTask,
  GooseClickHouseMigrationExecutor,
} from "../clickhouse-migrate.task.ts";
import {
  MANAGED_APP_WRITE_RIGHTS,
  managedAppWriteRoleOf,
  provisionManagedAppUser,
} from "../managed-server.app-user.ts";

const ACCESS_DENIED = "497";
const AUTHENTICATION_FAILED = "516";

describe("given the app's user the upgrade made on a managed server", () => {
  let admin: ClickHouseClient;
  let app: ClickHouseClient;
  let adminUrl: string;
  let appUrl: string;
  let database: string;
  let user: string;
  let role: string;

  /** The error code ClickHouse answers the app's statement with, or "accepted". */
  async function answerTo(query: string): Promise<unknown> {
    try {
      await app.command({ query, clickhouse_settings: { mutations_sync: "2" } });
      return "accepted";
    } catch (error) {
      return (error as { code?: unknown }).code;
    }
  }

  async function rowsOf<Row>({ client, query }: { client: ClickHouseClient; query: string }) {
    const result = await client.query({ query, format: "JSONEachRow" });
    return result.json<Row>();
  }

  /** Every right and role the user and its role hold, but the reads of system tables. */
  async function accessOf(): Promise<string[]> {
    const rows = await rowsOf<{ line: string }>({
      client: admin,
      query: `SELECT concat(ifNull(user_name, ''), ifNull(role_name, ''), ' ', toString(access_type),
          ' ', ifNull(database, '*'), '.', ifNull(table, '*'),
          if(grant_option, ' to give', '')) AS line
        FROM system.grants WHERE user_name = '${user}' OR role_name = '${role}'
        UNION ALL SELECT concat(ifNull(user_name, ''), ' holds ', granted_role_name, ' ',
          toString(granted_role_is_default), if(with_admin_option, ' to give', '')) AS line
        FROM system.role_grants WHERE user_name = '${user}' OR role_name = '${role}'`,
    });
    const isSystemRead = (line: string) => line.startsWith(`${user} SELECT system.`);
    return rows
      .map(({ line }) => line)
      .filter((line) => !isSystemRead(line))
      .toSorted();
  }

  /** The rights of the user and its role on every name that starts alike. */
  async function wildcardsOf(): Promise<string[]> {
    const grants = await Promise.all(
      [user, role].map(async (holder) => {
        const result = await admin.query({
          query: `SHOW GRANTS FOR ${holder}`,
          format: "JSONCompactEachRow",
        });
        return result.json<string[]>();
      }),
    );
    return grants.flat(2).filter((grant) => /\w\*/.test(grant));
  }

  const provision = ({ isRolledOut = true } = {}) =>
    provisionManagedAppUser({ adminUrl, appUrl, isRolledOut });
  const ownAccess = () =>
    [
      `${user} SELECT ${database}.*`,
      `${user} holds ${role} 1`,
      ...MANAGED_APP_WRITE_RIGHTS.map((right) => `${role} ${right} ${database}.*`),
    ].toSorted();

  beforeEach(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "managed-app-user",
      names: ["server"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
    // A stable endpoint name reuses one server; each test still gets its own database and user.
    const run = randomBytes(5).toString("hex");
    database = `managed_app_user_${run}`;
    user = `langwatch_app_${run}`;
    role = managedAppWriteRoleOf({ user });
    const setup = createClient({ url: endpoint.url });
    await setup.command({ query: `CREATE DATABASE ${database}` });
    await setup.close();
    const named = new URL(endpoint.url);
    named.pathname = `/${database}`;
    adminUrl = named.toString();
    named.username = user;
    named.password = `${randomBytes(12).toString("hex")}@/:`;
    appUrl = named.toString();
    admin = createClient({ url: adminUrl });
    for (const query of [
      `CREATE TABLE spans (TenantId String, Id String, Cost UInt64) ENGINE = MergeTree
        ORDER BY (TenantId, Id)`,
      "CREATE TABLE totals (TenantId String, Cost UInt64) ENGINE = MergeTree ORDER BY TenantId",
      "CREATE MATERIALIZED VIEW totals_mv TO totals AS SELECT TenantId, Cost FROM spans",
    ]) {
      await admin.command({ query });
    }
    await provision();
    app = createClient({ url: appUrl });
  }, 120_000);

  afterEach(async () => {
    await app?.close();
    await admin.command({ query: `DROP USER IF EXISTS ${user}` });
    await admin.command({ query: `DROP ROLE IF EXISTS ${role}` });
    await admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    await admin.close();
  });

  describe("when the app uses the server", () => {
    /** @scenario "The app's user of a managed server reads and writes rows and nothing more" */
    it("accepts every write and read of rows, and fills a view", async () => {
      for (const query of [
        "INSERT INTO spans VALUES ('t', 'a', 1), ('t', 'b', 2), ('t', 'c', 4)",
        "ALTER TABLE spans UPDATE Cost = 8 WHERE Id = 'a'",
        "ALTER TABLE spans DELETE WHERE Id = 'b'",
        "DELETE FROM spans WHERE Id = 'c'",
        "OPTIMIZE TABLE spans FINAL",
      ]) {
        expect([query, await answerTo(query)]).toEqual([query, "accepted"]);
      }

      expect(
        await rowsOf({ client: app, query: "SELECT Id, toString(Cost) AS Cost FROM spans" }),
      ).toEqual([{ Id: "a", Cost: "8" }]);
      expect(
        await rowsOf({ client: app, query: "SELECT toString(sum(Cost)) AS Cost FROM totals" }),
      ).toEqual([{ Cost: "7" }]);
      const parts = `SELECT count() > 0 AS seen FROM system.parts WHERE database = '${database}'`;
      expect(await rowsOf({ client: app, query: parts })).toEqual([{ seen: 1 }]);
      const mutations = `SELECT count() > 0 AS seen FROM system.mutations WHERE database = '${database}'`;
      expect(await rowsOf({ client: app, query: mutations })).toEqual([{ seen: 1 }]);
    });

    /** @scenario "The app's user of a managed server reads and writes rows and nothing more" */
    it("refuses the schema, users, rights, other databases and an export", async () => {
      for (const query of [
        "CREATE TABLE other (Id String) ENGINE = MergeTree ORDER BY Id",
        "ALTER TABLE spans ADD COLUMN Extra String",
        "ALTER TABLE spans MODIFY TTL now() + INTERVAL 1 DAY",
        "TRUNCATE TABLE spans",
        "DROP TABLE spans",
        "CREATE USER another",
        "CREATE ROLE another",
        `GRANT SELECT ON ${database}.* TO ${role}`,
        "SELECT * FROM system.users",
        "INSERT INTO FUNCTION remote('127.0.0.1:9000', 'default', 'x') SELECT * FROM spans",
        "INSERT INTO FUNCTION url('http://127.0.0.1:1/x', 'CSV', 'a String') SELECT 'a'",
        "INSERT INTO FUNCTION s3('http://127.0.0.1:1/bucket/x', 'CSV', 'a String') SELECT 'a'",
      ]) {
        expect([query, await answerTo(query)]).toEqual([query, ACCESS_DENIED]);
      }
    });
  });

  describe("when the upgrade runs again and nothing changed", () => {
    /** @scenario "The app's user is left alone when it is right" */
    it("sends no statement", async () => {
      expect(await provision()).toEqual({ statements: 0 });
      expect(await accessOf()).toEqual(ownAccess());
    });
  });

  describe("when the user is not as the upgrade made it", () => {
    /** @scenario "The app's user is brought back to its rights" */
    it("takes away what it was given and gives back what it lost", async () => {
      for (const query of [
        `GRANT INSERT ON ${database}.* TO ${user}`,
        `GRANT CREATE TABLE ON *.* TO ${role}`,
        `REVOKE ALTER DELETE ON ${database}.* FROM ${role}`,
        `REVOKE INSERT ON ${database}.spans FROM ${role}`,
        `ALTER USER ${user} DEFAULT ROLE NONE`,
        `GRANT SELECT ON ${database}.* TO ${user} WITH GRANT OPTION`,
        `GRANT ${role} TO ${user} WITH ADMIN OPTION`,
        `CREATE ROLE ${role}_inner`,
        `GRANT TRUNCATE ON *.* TO ${role}_inner`,
        `GRANT ${role}_inner TO ${role}`,
        `GRANT SELECT ON \`${database}\`.\`odd \\\`name\` TO ${role}`,
      ]) {
        await admin.command({ query });
      }
      expect(await answerTo("ALTER TABLE spans DELETE WHERE Id = 'a'")).toBe(ACCESS_DENIED);

      await provision();

      expect(await accessOf()).toEqual(ownAccess());
      expect(await provision()).toEqual({ statements: 0 });
      await admin.command({ query: `DROP ROLE ${role}_inner` });
    });

    /** @scenario "The app's user is brought back to its rights" */
    it.each([
      [
        "a right taken back on one table",
        () => [`REVOKE INSERT ON ${database}.spans FROM ${role}`],
      ],
      [
        "a right to give its reads on",
        () => [`GRANT SELECT ON ${database}.* TO ${user} WITH GRANT OPTION`],
      ],
      ["a right to give its role on", () => [`GRANT ${role} TO ${user} WITH ADMIN OPTION`]],
      ["a wildcard beside its database", () => [`GRANT SELECT ON org_a*.* TO ${user}`]],
      ["a wildcard over its database", () => [`GRANT SELECT ON managed_app_*.* TO ${user}`]],
      ["a wildcard on the role", () => [`GRANT INSERT ON org_a*.* TO ${role}`]],
      ["every right the administrator has", () => [`GRANT CURRENT GRANTS ON *.* TO ${user}`]],
    ])("corrects %s when nothing else changed", async (_drift, statements) => {
      for (const query of statements()) await admin.command({ query });

      await provision();

      expect(await accessOf()).toEqual(ownAccess());
      expect(await wildcardsOf()).toEqual([]);
      expect(await provision()).toEqual({ statements: 0 });
    });

    /** @scenario "The app's user is brought back to its rights" */
    it("takes another role from the user", async () => {
      await admin.command({ query: `CREATE ROLE ${user}_other` });
      await admin.command({ query: `GRANT ${user}_other TO ${user}` });

      await provision();

      expect(await accessOf()).toEqual(ownAccess());
      await admin.command({ query: `DROP ROLE ${user}_other` });
    });

    /** @scenario "The roles of a move stay with the app's user" */
    it("leaves the role of a move that runs", async () => {
      const moving = `${MOVE_NAME_PREFIX}${user}`;
      await admin.command({ query: `CREATE ROLE ${moving}` });
      await admin.command({ query: `GRANT INSERT ON ${database}.* TO ${moving}` });
      await admin.command({ query: `GRANT ${moving} TO ${user}` });
      await admin.command({ query: `ALTER USER ${user} DEFAULT ROLE ${role}` });

      expect(await provision()).toEqual({ statements: 0 });

      const query = `SELECT user_name FROM system.role_grants WHERE granted_role_name = '${moving}'`;
      expect(await rowsOf({ client: admin, query })).toEqual([{ user_name: user }]);
      await admin.command({ query: `DROP ROLE ${moving}` });
    });

    /** @scenario "The app writes while its user is corrected" */
    it("refuses no insert while the write rights go from the user to its role", async () => {
      await admin.command({ query: `GRANT INSERT ON ${database}.* TO ${user}` });
      await admin.command({ query: `DROP ROLE ${role}` });
      const buffered =
        "INSERT INTO spans SETTINGS async_insert = 1, wait_for_async_insert = 1, async_insert_use_adaptive_busy_timeout = 0, async_insert_busy_timeout_max_ms = 1000";
      let isDone = false;
      const answers = new Set<unknown>();
      const writers = Array.from({ length: 4 }, async (_each, writer) => {
        while (!isDone) answers.add(await answerTo(`${buffered} VALUES ('t', 'w${writer}', 1)`));
      });

      await provision();
      isDone = true;
      await Promise.all(writers);

      expect([...answers]).toEqual(["accepted"]);
      expect(await accessOf()).toEqual(ownAccess());
    });

    /** @scenario "A system table the administrator may not give does not stop the upgrade" */
    it("goes on without the system tables an administrator may not give", async () => {
      const limited = new URL(adminUrl);
      limited.username = `${user}_admin`;
      limited.password = "made-up";
      for (const query of [
        `DROP USER ${user}`,
        `DROP ROLE ${role}`,
        `CREATE USER ${user}_admin IDENTIFIED BY 'made-up'`,
        `GRANT ACCESS MANAGEMENT ON *.* TO ${user}_admin`,
        `GRANT SELECT ON system.* TO ${user}_admin`,
        `GRANT SELECT, INSERT, ALTER, OPTIMIZE ON ${database}.* TO ${user}_admin WITH GRANT OPTION`,
      ]) {
        await admin.command({ query });
      }

      await provisionManagedAppUser({ adminUrl: limited.toString(), appUrl });

      expect(await accessOf()).toEqual(ownAccess());
      expect(await answerTo("INSERT INTO spans VALUES ('t', 'f', 1)")).toBe("accepted");
      expect(await answerTo("SELECT count() FROM system.parts")).toBe(ACCESS_DENIED);
      await admin.command({ query: `DROP USER ${user}_admin` });
    });

    /** @scenario "The app's user is brought back to its rights" */
    it("keeps the write rights inside a wider one it takes away", async () => {
      await admin.command({ query: `GRANT INSERT, ALTER, OPTIMIZE ON *.* TO ${role}` });

      await provision();

      expect(await accessOf()).toEqual(ownAccess());
      expect(await answerTo("INSERT INTO spans VALUES ('t', 'e', 1)")).toBe("accepted");
    });

    /** @scenario "A new password does not stop the running app" */
    it("keeps the old password until the app has restarted with the new one", async () => {
      await app.close();
      // The running app has the old password, and signs in anew for each of its reads.
      app = createClient({ url: appUrl, keep_alive: { enabled: false } });
      const moved = new URL(appUrl);
      moved.password = randomBytes(12).toString("hex");
      appUrl = moved.toString();
      let isDone = false;
      const answers = new Set<unknown>();
      const reads = (async () => {
        while (!isDone) answers.add(await answerTo("SELECT count() FROM spans"));
      })();

      const added = await provision();
      isDone = true;
      await reads;
      const restarted = createClient({ url: appUrl });
      const readsNow = await rowsOf({ client: restarted, query: "SELECT currentUser() AS name" });
      const repeated = await provision({ isRolledOut: false });
      const oldAnswer = await answerTo("SELECT count() FROM spans");
      const replaced = await provision();

      expect([...answers]).toEqual(["accepted"]);
      expect(added).toEqual({ statements: 1 });
      expect(readsNow).toEqual([{ name: user }]);
      expect([repeated, oldAnswer]).toEqual([{ statements: 0 }, "accepted"]);
      expect(replaced).toEqual({ statements: 1 });
      expect(await answerTo("SELECT count() FROM spans")).toBe(AUTHENTICATION_FAILED);
      expect(await provision()).toEqual({ statements: 0 });
      expect(await rowsOf({ client: restarted, query: "SELECT 1 AS n" })).toEqual([{ n: 1 }]);
      await restarted.close();
    });
  });

  describe("when no administrator is set beside the route", () => {
    /** The migrate task over one managed route, with what it migrated. */
    function taskOver({ route }: { route: string }) {
      const migrated: string[] = [];
      class RecordingExecutor extends GooseClickHouseMigrationExecutor {
        override async migrate({ url }: { url: string }): Promise<void> {
          migrated.push(url);
        }
      }
      const task = ClickHouseMigrateTask.create({
        source: {
          CLICKHOUSE_URL__acme__org_1: route,
          CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
        },
        executor: new RecordingExecutor(),
      });
      return { task, migrated };
    }

    /** @scenario "The upgrade stops when a managed server's administrator is not set" */
    it("stops by the variable's name for the app's user, made already or not yet", async () => {
      const unknown = new URL(appUrl);
      unknown.username = `${user}_later`;

      for (const route of [appUrl, unknown.toString()]) {
        const { task, migrated } = taskOver({ route });
        await expect(task.execute()).rejects.toMatchObject({
          code: "clickhouse_administrator_missing",
          message: expect.stringContaining("CLICKHOUSE_ADMIN_URL__acme__org_1"),
        });
        expect(migrated).toEqual([]);
      }
    });

    /** @scenario "The upgrade stops when a managed server's administrator is not set" */
    it("migrates a route that names the administrator itself", async () => {
      const { task, migrated } = taskOver({ route: adminUrl });
      await task.execute();
      expect(migrated).toEqual([adminUrl]);
    });
  });

  describe("when the write rights are taken from its role", () => {
    /** @scenario "The app's user can write only through its one role" */
    it("refuses its next insert, update and delete and still answers its reads", async () => {
      await admin.command({
        query: `REVOKE ${MANAGED_APP_WRITE_RIGHTS.join(", ")} ON ${database}.* FROM ${role}`,
      });

      for (const query of [
        "INSERT INTO spans VALUES ('t', 'd', 1)",
        "ALTER TABLE spans UPDATE Cost = 8 WHERE Id = 'a'",
        "ALTER TABLE spans DELETE WHERE Id = 'a'",
        "DELETE FROM spans WHERE Id = 'a'",
      ]) {
        expect([query, await answerTo(query)]).toEqual([query, ACCESS_DENIED]);
      }
      expect(await rowsOf({ client: app, query: "SELECT 1 AS one" })).toEqual([{ one: 1 }]);
    });
  });
});
