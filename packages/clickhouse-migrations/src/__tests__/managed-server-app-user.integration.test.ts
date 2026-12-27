/**
 * @vitest-environment node
 * The app's own user of a managed server, on a real ClickHouse whose users are made through SQL.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { randomBytes } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import {
  ClickHouseQueryClient,
  MOVE_NAME_PREFIX,
  type QueryRequest,
  TenantGuard,
} from "@langwatch/clickhouse-client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import type * as Observability from "@langwatch/observability";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ClickHouseMigrateTask,
  GooseClickHouseMigrationExecutor,
} from "../clickhouse-migrate.task.ts";
import {
  MANAGED_APP_WRITE_RIGHTS,
  managedAppWriteRoleOf,
  provisionManagedAppUser,
} from "../managed-server.app-user.ts";

const warn = vi.hoisted(() => vi.fn((_fields: object, _message: string) => undefined));
vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof Observability>();
  const createLogger: typeof actual.createLogger = (...args) =>
    Object.assign(actual.createLogger(...args), { warn });
  return { ...actual, createLogger };
});

const ACCESS_DENIED = "497";
const AUTHENTICATION_FAILED = "516";
const APP_SYSTEM_TABLES = [
  "disks",
  "mutations",
  "parts",
  "parts_columns",
  "replicas",
  "server_settings",
  "storage_policies",
];

/** An administrator of users and of one database, who may give one read of a system table. */
async function limitedAdministrator({
  admin,
  adminUrl,
  user,
  database,
}: {
  admin: ClickHouseClient;
  adminUrl: string;
  user: string;
  database: string;
}): Promise<string> {
  const limited = new URL(adminUrl);
  limited.username = `${user}_admin`;
  limited.password = "made-up";
  for (const query of [
    `CREATE USER ${user}_admin IDENTIFIED BY 'made-up'`,
    `GRANT ACCESS MANAGEMENT ON *.* TO ${user}_admin`,
    `GRANT SELECT ON system.* TO ${user}_admin`,
    `GRANT SELECT ON system.disks TO ${user}_admin WITH GRANT OPTION`,
    `GRANT INSERT ON system.parts TO ${user}_admin WITH GRANT OPTION`,
    `GRANT SELECT, INSERT, ALTER, OPTIMIZE ON ${database}.* TO ${user}_admin WITH GRANT OPTION`,
    `GRANT SELECT ON ${database}*.* TO ${user}_admin WITH GRANT OPTION`,
  ]) {
    await admin.command({ query });
  }
  return limited.toString();
}

/** An insert that waits in the server's buffer for a second, as the app sends its own. */
const BUFFERED =
  "INSERT INTO spans SETTINGS async_insert = 1, wait_for_async_insert = 1, async_insert_use_adaptive_busy_timeout = 0, async_insert_busy_timeout_max_ms = 1000";

const MEMORY_LIMIT_EXCEEDED = "241";

/** Every answer about its rights the app gets to its statements while something else runs. */
async function answersWhile({
  answerTo,
  statements,
  run,
}: {
  answerTo: (statement: string) => Promise<unknown>;
  statements: readonly string[];
  run: () => Promise<unknown>;
}): Promise<unknown[]> {
  let isDone = false;
  const answers = new Set<unknown>();
  const senders = statements.map(async (statement) => {
    while (!isDone) {
      const answer = await answerTo(statement);
      // Suites beside this one can fill the server's memory, which says nothing about a right.
      if (answer !== MEMORY_LIMIT_EXCEEDED) answers.add(answer);
    }
  });
  await run().finally(() => (isDone = true));
  await Promise.all(senders);
  return [...answers];
}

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
    const isSystemRead = (line: string) =>
      APP_SYSTEM_TABLES.some((table) => line === `${user} SELECT system.${table}`);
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

  const provision = () => provisionManagedAppUser({ adminUrl, appUrl });

  const limitedAdminUrl = () => limitedAdministrator({ admin, adminUrl, user, database });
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
    warn.mockClear();
    app = createClient({ url: appUrl });
  }, 120_000);

  afterEach(async () => {
    await app?.close();
    await admin.command({ query: `DROP USER IF EXISTS ${user}, ${user}_admin` });
    await admin.command({ query: `DROP ROLE IF EXISTS ${role}, ${user}_other` });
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

    /** @scenario "The app's user of a managed server deletes and waits with the rights it has" */
    it("deletes rows and waits for it, asking the one replica that answers", async () => {
      expect(await answerTo("INSERT INTO spans VALUES ('t', 'gone', 1), ('t', 'kept', 1)")).toBe(
        "accepted",
      );
      const send = ({ sql, params, settings }: QueryRequest) => ({
        query: sql,
        query_params: params,
        clickhouse_settings: settings,
      });
      const worker = new ClickHouseQueryClient({
        tenantGuard: new TenantGuard(),
        clusterOf: () => undefined,
        mutationWaitMs: 30_000,
        driver: {
          execute: async <Row>(request: QueryRequest) => {
            const result = await app.query({ ...send(request), format: "JSONEachRow" });
            return { rows: await result.json<Row>() };
          },
          insert: async () => undefined,
          command: async (request) => void (await app.command(send(request))),
        },
      });

      await worker.mutate({
        mutations: [
          {
            tenantId: "t",
            table: "spans",
            change: "DELETE",
            where: "TenantId = {tenantId:String} AND Id IN {ids:Array(String)}",
            params: { tenantId: "t", ids: ["gone"] },
          },
        ],
      });

      expect(await rowsOf({ client: app, query: "SELECT Id FROM spans" })).toEqual([
        { Id: "kept" },
      ]);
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
      ["a wildcard after its database's name", () => [`GRANT SELECT ON ${database}*.* TO ${user}`]],
      [
        "a wildcard after its database's name on the role",
        () => [`GRANT INSERT ON ${database}*.* TO ${role}`],
      ],
      [
        "a read of a system table it has no use for",
        () => [`GRANT SELECT ON system.users TO ${user}`],
      ],
      [
        "a right to give a read of a system table on",
        () => [`GRANT SELECT ON system.parts TO ${user} WITH GRANT OPTION`],
      ],
      [
        "a read of another database's table with a system table's name",
        () => [`GRANT SELECT ON org_a.parts TO ${user}`],
      ],
      ["a right its role lost", () => [`REVOKE ALTER DELETE ON ${database}.* FROM ${role}`]],
      ["a default role taken away", () => [`ALTER USER ${user} DEFAULT ROLE NONE`]],
      ["another right on a system table", () => [`GRANT INSERT ON system.parts TO ${user}`]],
      ["a read of a system table on the role", () => [`GRANT SELECT ON system.parts TO ${role}`]],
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
      const other = `\`${user} odd \\\`role\``;
      await admin.command({ query: `CREATE ROLE ${other}` });
      await admin.command({ query: `GRANT ${other} TO ${user}` });

      await provision();

      expect(await accessOf()).toEqual(ownAccess());
      await admin.command({ query: `DROP ROLE ${other}` });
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
      const statements = ["a", "b", "c", "d"].map((id) => `${BUFFERED} VALUES ('t', '${id}', 1)`);

      const answers = await answersWhile({ answerTo, statements, run: provision });

      expect(answers).toEqual(["accepted"]);
      expect(await accessOf()).toEqual(ownAccess());
    });

    /** @scenario "The app's user is brought back to its rights" */
    it.each([
      ["one right too many", () => `GRANT INSERT ON ${database}.* TO ${user}`],
      ["a read of every table", () => `GRANT SELECT ON *.* TO ${user}`],
      ["every right on the system tables", () => `GRANT ALL ON system.* TO ${user}`],
    ])("refuses no read of a system table while it takes %s", async (_drift, statement) => {
      await admin.command({ query: statement() });
      let sent = 0;

      const answers = await answersWhile({
        answerTo,
        statements: APP_SYSTEM_TABLES.map((table) => `SELECT 1 FROM system.${table} LIMIT 0`),
        run: async () => {
          sent = (await provision()).statements;
        },
      });

      expect(answers).toEqual(["accepted"]);
      expect(sent).toBe(1);
      expect(await accessOf()).toEqual(ownAccess());
    });

    /** @scenario "The app reads while its user is corrected" */
    it.each([
      [
        "a role of its own",
        () => [
          `GRANT ${user}_other TO ${user}`,
          `ALTER USER ${user} DEFAULT ROLE ${user}_other`,
          `DROP ROLE ${role}`,
        ],
        () => `${user}_other`,
      ],
      [
        "a role inside its write role",
        () => [`GRANT ${user}_other TO ${role}`],
        () => `${user}_other`,
      ],
      ["its write role", () => [], () => role],
    ])("refuses no read and no insert while the reads go from %s", async (_from, given, holder) => {
      for (const query of [
        `CREATE ROLE ${user}_other`,
        `GRANT INSERT ON ${database}.* TO ${user}_other`,
        ...given(),
        `GRANT SELECT ON ${database}.*, SELECT ON system.parts TO ${holder()}`,
        `REVOKE SELECT ON *.* FROM ${user}`,
        `GRANT TRUNCATE ON ${database}.* TO ${user}`,
      ]) {
        await admin.command({ query });
      }
      const statements = [
        "SELECT count() FROM spans",
        "SELECT count() FROM system.parts",
        ...["a", "b", "c", "d"].map((id) => `${BUFFERED} VALUES ('t', '${id}', 1)`),
      ];

      const answers = await answersWhile({ answerTo, statements, run: provision });

      expect(answers).toEqual(["accepted"]);
      expect(await accessOf()).toEqual(ownAccess());
      expect(await provision()).toEqual({ statements: 0 });
    });

    /** @scenario "A right the administrator lacks does not stop the correction of the others" */
    it.each([
      ["a right to write", () => [`GRANT INSERT ON ${database}.* TO ${user}`]],
      [
        "a right to give its reads on",
        () => [`GRANT SELECT ON ${database}.* TO ${user} WITH GRANT OPTION`],
      ],
      [
        "a right to give the reads of one table on",
        () => [`GRANT SELECT ON ${database}.spans TO ${user} WITH GRANT OPTION`],
      ],
      [
        "two rights to write, and a table it cannot read",
        () => [
          `GRANT INSERT(Id, Cost), ALTER UPDATE ON ${database}.spans TO ${user}`,
          `REVOKE SELECT ON ${database}.totals FROM ${user}`,
        ],
      ],
    ])("corrects %s beside a read it may not give", async (_drift, given) => {
      const limited = await limitedAdminUrl();
      for (const query of [...given(), `GRANT SELECT ON system.parts TO ${user}`]) {
        await admin.command({ query });
      }
      const statements = ["SELECT count() FROM spans", "SELECT count() FROM system.parts"];

      const answers = await answersWhile({
        answerTo,
        statements,
        run: () => provisionManagedAppUser({ adminUrl: limited, appUrl }),
      });

      expect(answers).toEqual(["accepted"]);
      expect(await accessOf()).toEqual(ownAccess());
      expect(warn).not.toHaveBeenCalled();
      expect(await provisionManagedAppUser({ adminUrl: limited, appUrl })).toEqual({
        statements: 0,
      });
    });

    /** @scenario "A right the administrator lacks does not stop the correction of the others" */
    it.each([
      ["a read of every table", () => `SELECT ON *.*`, () => user],
      ["a read of names that start alike", () => `SELECT ON ${database}*.*`, () => user],
      ["a read of names with a shorter start", () => "SELECT ON managed_app_*.*", () => user],
      ["a read of every system table", () => "SELECT ON system.*", () => user],
      ["a read of a system table by its role", () => "SELECT ON system.parts", () => role],
    ])("leaves %s and names it in the log", async (_what, read, holder) => {
      const limited = await limitedAdminUrl();
      await admin.command({ query: `GRANT ${read()} TO ${holder()}` });
      await admin.command({ query: `GRANT SELECT ON system.parts TO ${holder()}` });
      const statements = ["SELECT count() FROM spans", "SELECT count() FROM system.parts"];

      const answers = await answersWhile({
        answerTo,
        statements,
        run: () => provisionManagedAppUser({ adminUrl: limited, appUrl }),
      });

      expect(answers).toEqual(["accepted"]);
      expect(warn.mock.calls.map(([fields]) => fields)).toEqual([{ user, reads: [read()] }]);
      expect(await provisionManagedAppUser({ adminUrl: limited, appUrl })).toEqual({
        statements: 0,
      });
    });

    /** @scenario "A right the administrator lacks does not stop the correction of the others" */
    it("keeps the system reads inside a wider one it may take", async () => {
      const limited = await limitedAdminUrl();
      await admin.command({
        query: `GRANT SELECT ON system.* TO ${user}_admin WITH GRANT OPTION`,
      });
      for (const read of ["system.*", `${user}.elsewhere`]) {
        await admin.command({ query: `GRANT SELECT ON ${read} TO ${user}` });
      }

      const answers = await answersWhile({
        answerTo,
        statements: APP_SYSTEM_TABLES.map((table) => `SELECT 1 FROM system.${table} LIMIT 0`),
        run: () => provisionManagedAppUser({ adminUrl: limited, appUrl }),
      });

      expect(answers).toEqual(["accepted"]);
      expect(warn.mock.calls.map(([fields]) => fields)).toEqual([
        {
          user,
          reads: expect.arrayContaining(["SELECT ON system.*", `SELECT ON ${user}.elsewhere`]),
        },
      ]);
    });

    /** @scenario "A right the administrator lacks does not stop the correction of the others" */
    it("takes no read before it stops at a right to write", async () => {
      const limited = await limitedAdminUrl();
      const read = `SELECT ON ${database}_other.*`;
      await admin.command({ query: `GRANT ${read} TO ${user}` });
      // The server lists rights by name, so this one comes after the read.
      await admin.command({ query: `GRANT INSERT ON ${database}_z.elsewhere TO ${user}` });

      await expect(provisionManagedAppUser({ adminUrl: limited, appUrl })).rejects.toMatchObject({
        code: ACCESS_DENIED,
      });
      expect(await accessOf()).toContain(`${user} SELECT ${database}_other.*`);
    });

    /** @scenario "A right the administrator lacks does not stop the correction of the others" */
    it.each([
      ["the user", () => user],
      ["its role", () => role],
    ])("stops where %s keeps a right to write that is not its own", async (_who, holder) => {
      const limited = await limitedAdminUrl();
      await admin.command({ query: `GRANT INSERT ON *.* TO ${holder()}` });

      await expect(provisionManagedAppUser({ adminUrl: limited, appUrl })).rejects.toMatchObject({
        code: ACCESS_DENIED,
      });
    });

    /** @scenario "A right the administrator lacks does not stop the correction of the others" */
    it("stops before it takes a right that holds those of the role inside it", async () => {
      const limited = await limitedAdminUrl();
      await admin.command({ query: `GRANT ALTER ON ${database}.* TO ${role}` });
      await admin.command({ query: `GRANT SELECT ON system.parts TO ${role}` });

      await expect(provisionManagedAppUser({ adminUrl: limited, appUrl })).rejects.toMatchObject({
        code: ACCESS_DENIED,
      });
      expect(await answerTo("ALTER TABLE spans DELETE WHERE Id = 'a'")).toBe("accepted");
    });

    /** @scenario "A system table the administrator may not give does not stop the upgrade" */
    it("goes on without the system tables an administrator may not give", async () => {
      const limited = await limitedAdminUrl();
      await admin.command({ query: `DROP USER ${user}` });
      await admin.command({ query: `DROP ROLE ${role}` });

      await provisionManagedAppUser({ adminUrl: limited, appUrl });

      expect(await accessOf()).toEqual(ownAccess());
      expect(await answerTo("INSERT INTO spans VALUES ('t', 'f', 1)")).toBe("accepted");
      expect(await answerTo("SELECT count() FROM system.parts")).toBe(ACCESS_DENIED);
      expect(await answerTo("SELECT count() FROM system.disks")).toBe("accepted");
      expect(warn.mock.calls.map(([fields]) => fields)).toEqual([
        { user, tables: APP_SYSTEM_TABLES.filter((table) => table !== "disks") },
      ]);
      // A later correction asks for no read the user did not have.
      await admin.command({ query: `GRANT INSERT ON system.parts TO ${user}` });
      await provisionManagedAppUser({ adminUrl: limited, appUrl });
      expect(await accessOf()).toEqual(ownAccess());
    });

    /** @scenario "The app's user is brought back to its rights" */
    it("keeps the write rights inside a wider one it takes away", async () => {
      await admin.command({ query: `GRANT INSERT, ALTER, OPTIMIZE ON *.* TO ${role}` });

      await provision();

      expect(await accessOf()).toEqual(ownAccess());
      expect(await answerTo("INSERT INTO spans VALUES ('t', 'e', 1)")).toBe("accepted");
    });
  });

  describe("when the route names a new password", () => {
    let running: URL;

    beforeEach(async () => {
      await app.close();
      // The running app has the old password, and signs in anew for each of its reads.
      app = createClient({ url: appUrl, keep_alive: { enabled: false } });
      running = new URL(appUrl);
      const moved = new URL(appUrl);
      moved.password = randomBytes(12).toString("hex");
      appUrl = moved.toString();
    });

    /** What the user a URL names is called by the server it signs in to. */
    async function nameAt(url: string) {
      const client = createClient({ url });
      const rows = await rowsOf<{ name: string }>({
        client,
        query: "SELECT currentUser() AS name",
      });
      await client.close();
      return rows.map(({ name }) => name);
    }

    /** @scenario "A new password does not stop the running app" */
    it("adds it beside the old one, and no later upgrade takes either away", async () => {
      const sent: { statements: number }[] = [];
      let names: string[] = [];

      const answers = await answersWhile({
        answerTo,
        statements: ["SELECT count() FROM spans"],
        run: async () => {
          for (let round = 0; round < 3; round += 1) sent.push(await provision());
          names = await nameAt(appUrl);
          // The route goes back to the password the app still runs with.
          appUrl = running.toString();
          sent.push(await provision());
        },
      });

      expect(sent.map(({ statements }) => statements)).toEqual([1, 0, 0, 0]);
      expect(names).toEqual([user]);
      expect(answers).toEqual(["accepted"]);
    });

    /** @scenario "A new password does not stop the running app" */
    it("names the user in the log, with the statement that ends the old password", async () => {
      await provision();
      await provision();
      const told = warn.mock.calls.map(([fields, message]) => ({ fields, message }));
      const statement = `ALTER USER ${user} IDENTIFIED BY '`;
      await admin.command({ query: `${statement}${new URL(appUrl).password}'` });
      warn.mockClear();
      await provision();

      const line = {
        fields: { user, passwords: 2 },
        message: expect.stringContaining(statement),
      };
      expect(told).toEqual([line, line]);
      expect(warn).not.toHaveBeenCalled();
      expect(await nameAt(appUrl)).toEqual([user]);
      expect(await answerTo("SELECT count() FROM spans")).toBe(AUTHENTICATION_FAILED);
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
