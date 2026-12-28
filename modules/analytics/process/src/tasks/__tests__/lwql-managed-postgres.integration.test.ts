/**
 * LangWatch's PostgreSQL datasets on a managed ClickHouse that a placement of two organizations
 * shares: the real upgrade, a real PostgreSQL login of the placement, and what each member reads.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 * @see specs/lwql/isolation.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, ClickHouseLogLevel, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  LWQL_PROJECT_KEYS_VIEW,
  LWQL_SCOPED_SCHEMA,
} from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import {
  createPlacementLogin,
  LOGIN_PASSWORD,
  ORG_A,
  ORG_B,
  PROJECT_A,
  PROJECT_B,
  provisioning,
  SCHEMA,
  type ScopeHarness,
  setPlacement,
  startScopeHarness,
  VIEWS,
} from "../../features/provisioning/services/__tests__/langwatch-ql-postgres-reader-scope.fixtures.ts";
import {
  CLICKHOUSE_ERROR_CODE,
  expectClickHouseError,
  type LangWatchQLClickHouseHarness,
  postgresAddressFromClickHouse,
  postgresTenantSeedStatements,
  selectRows,
  startLangWatchQLClickHouse,
  UNMAPPED_KEY_HASH,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import type { LwqlPostgresCredentials } from "../../repositories/langwatch-ql-provisioning.repository.ts";
import { LWQL_MANAGED_TENANT_SETTING } from "../../rules/lwql-managed-server.rules.ts";
import type { LwqlKeyMapMode } from "../../rules/lwql-private-key-map-mode.rules.ts";
import { privateReaderOf } from "../../rules/lwql-private-reader.rules.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import { convergeManaged, dropManagedReader } from "./lwql-managed-server.fixtures.ts";

const PLACEMENT = "placement_managed_pg";
const LOGIN = "managed_pg_login";
const PROJECT_OUTSIDE = "tenant-outside";
const NEW_PASSWORD = "scope-test-pw-rotated";
const APP_USER = "managed_pg_app_user";
const READER = privateReaderOf({
  organizationId: PLACEMENT,
  keyPepper: "lwql-managed-postgres-test-pepper",
});
/** A dataset every seeded project has two rows in, one of them approved. */
const DATASET = "annotations";
const ALL_TENANTS = `SELECT DISTINCT TenantId FROM ${DATASET} ORDER BY TenantId`;

describe("given a placement of two organizations on a managed server and a third elsewhere", () => {
  let clickHouse: LangWatchQLClickHouseHarness;
  let scope: ScopeHarness;
  let database = "";
  let collection = "";
  let login: LwqlPostgresCredentials;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let reader: ClickHouseClient;
  let hashes: Record<string, string>;

  /** What a member's run returns: the statement as sent, with the project's plain key hash. */
  async function run({ sql, hash }: { sql: string; hash: string }) {
    const { rows } = await executor.execute({
      sql,
      tenantCapability: hash,
      projectIds: [PROJECT_A],
    });
    return rows;
  }

  const converge = ({
    keyMapMode = "postgres",
    postgresLogin = login,
  }: { keyMapMode?: LwqlKeyMapMode; postgresLogin?: LwqlPostgresCredentials } = {}) =>
    convergeManaged({
      harness: clickHouse,
      organizationId: PLACEMENT,
      reader: READER,
      keyMapMode,
      postgresLogin,
    });

  const signInAs = ({ username, password }: { username: string; password: string }) =>
    createClient({
      url: clickHouse.httpUrl,
      username,
      password,
      log: { level: ClickHouseLogLevel.OFF },
    });

  async function hashesOfEachProject(): Promise<Record<string, string>> {
    const capability = LangWatchQLCapabilityService.create();
    const keys: Record<string, string> = JSON.parse(
      await scope.admin(`SELECT jsonb_object_agg(id, "lwqlKey") FROM ${SCHEMA}."Project"`),
    );
    return Object.fromEntries(
      Object.entries(keys).map(([project, secret]) => [
        project,
        capability.tenantCapability({ secret }),
      ]),
    );
  }

  const dropWhatRunsLeave = async (): Promise<void> => {
    await dropManagedReader({ harness: clickHouse, reader: READER });
    await clickHouse.applyAsAdmin([
      `DROP USER IF EXISTS ${APP_USER}`,
      `DROP DATABASE IF EXISTS ${database} SYNC`,
    ]);
    await clickHouse.dropNamedCollection(collection);
  };

  beforeAll(async () => {
    clickHouse = await startLangWatchQLClickHouse({
      suite: "managed_postgres",
      facts: "migrated",
      server: "native-when-configured",
    });
    scope = await startScopeHarness();
    database = clickHouse.factDatabase;
    collection = `lwql_postgres_${database}`;
    await dropManagedReader({ harness: clickHouse, reader: READER });
    await clickHouse.dropNamedCollection(collection);

    await scope.applyAll([
      ...postgresTenantSeedStatements({ tenantId: PROJECT_OUTSIDE }),
      ...provisioning.postgresProjectKeysStatements({ schema: SCHEMA }),
    ]);
    await setPlacement({
      harness: scope,
      organizationIds: [ORG_A, ORG_B],
      placementId: PLACEMENT,
    });
    await createPlacementLogin({ harness: scope, login: LOGIN, placementId: PLACEMENT });
    login = {
      ...(await postgresAddressFromClickHouse({ harness: clickHouse, postgres: scope.postgres })),
      database: scope.postgres.container.getDatabase(),
      user: LOGIN,
      password: LOGIN_PASSWORD,
    };
    hashes = await hashesOfEachProject();
    await converge();

    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        url: clickHouse.httpUrl,
        username: READER.username,
        password: READER.password,
        database,
        tenantSetting: LWQL_MANAGED_TENANT_SETTING,
      },
      target: "private",
    });
    reader = signInAs(READER);
  }, 600_000);

  afterAll(async () => {
    await executor?.close();
    await reader?.close();
    if (clickHouse) await dropWhatRunsLeave();
    await clickHouse?.stop();
    await scope?.stop();
  }, 60_000);

  describe("when a project of each organization runs a query over a PostgreSQL dataset", () => {
    /** @scenario "Organisations on one placement each read only their own PostgreSQL rows" */
    it("reads its own rows alone, and counts them alone", async () => {
      const counted = `SELECT count() AS n, uniqExact(TenantId) AS tenants FROM ${DATASET}`;
      const projects = [PROJECT_A, PROJECT_B, PROJECT_OUTSIDE].map((id) => `'${id}'`).join(", ");
      const inPostgres = await scope.admin(
        `SELECT count(*) FROM ${SCHEMA}."Annotation" WHERE "projectId" IN (${projects})`,
      );
      expect(inPostgres, "three projects with two rows each").toBe("6");

      for (const project of [PROJECT_A, PROJECT_B]) {
        const hash = hashes[project] ?? "";
        expect(await run({ sql: ALL_TENANTS, hash })).toEqual([{ TenantId: project }]);
        expect(await run({ sql: counted, hash })).toEqual([{ n: 2, tenants: 1 }]);
      }
    });

    /** @scenario "Organisations on one placement each read only their own PostgreSQL rows" */
    it("reads nothing with the third organization's hash or with an unknown one", async () => {
      for (const hash of [hashes[PROJECT_OUTSIDE] ?? "", UNMAPPED_KEY_HASH]) {
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(await run({ sql: ALL_TENANTS, hash })).toEqual([]);
        expect(await run({ sql: `SELECT count() AS n FROM ${DATASET}`, hash })).toEqual([{ n: 0 }]);
      }
    });

    /** @scenario "Organisations on one placement each read only their own PostgreSQL rows" */
    it("reads nothing of the other organization by naming its project", async () => {
      const hash = hashes[PROJECT_A] ?? "";
      const sql = (from: string) => `SELECT * FROM ${from} WHERE TenantId = '${PROJECT_B}'`;

      expect(await run({ sql: sql(DATASET), hash })).toEqual([]);
      expect(await run({ sql: sql(`${DATASET}_pg`), hash })).toEqual([]);
      expect(await run({ sql: sql(LWQL_PROJECT_KEYS_VIEW), hash })).toEqual([]);
    });

    /** @scenario "Organisations on one placement each read only their own PostgreSQL rows" */
    it("reads nothing when the reader itself sends no key hash", async () => {
      for (const from of [DATASET, `${DATASET}_pg`, LWQL_PROJECT_KEYS_VIEW]) {
        const [row] = await selectRows<{ n: number }>(
          reader,
          `SELECT count() AS n FROM ${database}.${from}`,
        );
        expect(row, from).toEqual({ n: 0 });
      }
    });
  });

  describe("when the upgrade runs a second time", () => {
    /** @scenario "A managed server reads the PostgreSQL datasets as its own login" */
    it("leaves every engine table and every row a member reads as they were", async () => {
      const hash = hashes[PROJECT_A] ?? "";
      const tables = () =>
        selectRows<{ name: string; uuid: string }>(
          clickHouse.admin,
          `SELECT name, toString(uuid) AS uuid FROM system.tables ` +
            `WHERE database = '${database}' AND engine = 'PostgreSQL' ORDER BY name`,
        );
      const before = { tables: await tables(), rows: await run({ sql: ALL_TENANTS, hash }) };

      await converge();

      expect(before.tables).toHaveLength(VIEWS.length + 1);
      expect((await tables()).map(({ name }) => name)).toEqual(
        before.tables.map(({ name }) => name),
      );
      expect(await run({ sql: ALL_TENANTS, hash })).toEqual(before.rows);
    });
  });

  describe("when someone reaches for the login itself", () => {
    const direct = () =>
      `SELECT * FROM postgresql(${collection}, schema = '${LWQL_SCOPED_SCHEMA}', ` +
      `table = '${LWQL_PROJECT_KEYS_VIEW}')`;

    /** @scenario "Only the administrator may use a managed server's PostgreSQL login" */
    it("refuses the reader and the app's user, and shows neither the password", async () => {
      await clickHouse.applyAsAdmin([
        `CREATE USER ${APP_USER} IDENTIFIED WITH sha256_password BY '${READER.password}'`,
        `GRANT SELECT, INSERT, CREATE TEMPORARY TABLE ON *.* TO ${APP_USER}`,
      ]);
      const appUser = signInAs({ username: APP_USER, password: READER.password });
      expect(await selectRows(clickHouse.admin, direct())).toHaveLength(2);
      try {
        for (const client of [reader, appUser]) {
          await expectClickHouseError(
            () => selectRows(client, direct()),
            CLICKHOUSE_ERROR_CODE.ACCESS_DENIED,
            "postgresql() over the managed server's collection",
          );
          const held = await selectRows<{ name: string }>(
            client,
            "SELECT name FROM system.named_collections",
          ).catch(() => []);
          expect(held).toEqual([]);
        }
      } finally {
        await appUser.close();
      }
    });

    /** @scenario "A managed server's PostgreSQL password is in no log of its own" */
    it("leaves the password in no statement or error the server logged, nor in a table", async () => {
      await clickHouse.applyAsAdmin(["SYSTEM FLUSH LOGS"]);
      // In two halves, or the search would find its own statement.
      const half = Math.floor(LOGIN_PASSWORD.length / 2);
      const secret = `concat('${LOGIN_PASSWORD.slice(0, half)}', '${LOGIN_PASSWORD.slice(half)}')`;
      const [logged] = await selectRows<{ own: number; leaked: number }>(
        clickHouse.admin,
        `SELECT toUInt32(countIf(position(query, '${collection}') > 0)) AS own, ` +
          `toUInt32(countIf(position(concat(query, exception), ${secret}) > 0)) AS leaked ` +
          `FROM system.query_log`,
      );
      const [tables] = await selectRows<{ leaked: number }>(
        clickHouse.admin,
        `SELECT toUInt32(countIf(position(create_table_query, ${secret}) > 0)) AS leaked ` +
          `FROM system.tables WHERE database = '${database}'`,
      );

      expect(logged?.own, "the converge's own statements are in the log").toBeGreaterThan(0);
      expect([logged?.leaked, tables?.leaked]).toEqual([0, 0]);
    });
  });

  describe("when every connection of the login is in use", () => {
    const CONNECTIONS = 4;
    const inUse = () =>
      scope.admin(`SELECT count(*) FROM pg_stat_activity WHERE usename = '${LOGIN}'`);
    /** Holds every connection the login may have until the returned release. */
    async function holdEveryConnection(): Promise<() => Promise<void>> {
      await vi.waitFor(async () => expect(await inUse()).toBe("0"), { timeout: 10_000 });
      await scope.applyAll([`ALTER ROLE ${LOGIN} CONNECTION LIMIT ${CONNECTIONS}`]);
      const holders = Promise.allSettled(
        Array.from({ length: CONNECTIONS }, () =>
          scope.runAs({ user: LOGIN, sql: "SELECT pg_sleep(120)" }),
        ),
      );
      await vi.waitFor(async () => expect(await inUse()).toBe(String(CONNECTIONS)), {
        timeout: 10_000,
      });
      return async () => {
        await scope.applyAll([
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '${LOGIN}'`,
        ]);
        await holders;
      };
    }

    /** @scenario "A query past the login's connection limit waits for a free connection" */
    it("answers a query sent while they are held, once they are free", async () => {
      const release = await holdEveryConnection();
      const answer = run({ sql: ALL_TENANTS, hash: hashes[PROJECT_A] ?? "" });
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await release();

      expect(await answer).toEqual([{ TenantId: PROJECT_A }]);
    }, 60_000);

    /** @scenario "A query is refused when no connection comes free" */
    it("refuses within seconds as busy, and opens no connection past the limit", async () => {
      const release = await holdEveryConnection();
      const startedAt = performance.now();
      try {
        await expect(
          run({ sql: ALL_TENANTS, hash: hashes[PROJECT_A] ?? "" }),
        ).rejects.toMatchObject({ code: "lwql_busy", retryable: true });
        expect(performance.now() - startedAt).toBeLessThan(20_000);
        expect(await inUse()).toBe(String(CONNECTIONS));
      } finally {
        await release();
        await scope.applyAll([`ALTER ROLE ${LOGIN} CONNECTION LIMIT 15`]);
      }
    }, 60_000);
  });

  describe("when the login gets a new password", () => {
    /** @scenario "Every PostgreSQL dataset takes a new password" */
    it("refuses every dataset until the upgrade ran with it, then answers them all", async () => {
      const hash = hashes[PROJECT_A] ?? "";
      // One at a time, so no dataset waits for a connection another one holds.
      const failed = async () => {
        let count = 0;
        for (const view of VIEWS) {
          const read = run({ sql: `SELECT count() AS n FROM ${view.name}`, hash });
          count += await read.then(
            () => 0,
            () => 1,
          );
        }
        return count;
      };
      await scope.applyAll([`ALTER ROLE ${LOGIN} PASSWORD '${NEW_PASSWORD}'`]);

      expect(await failed()).toBe(VIEWS.length);
      login = { ...login, password: NEW_PASSWORD };
      await converge();
      expect(await failed()).toBe(0);
    }, 120_000);
  });

  describe("when the placement changes to a pushed key map and back", () => {
    const keyMapEngine = async () => {
      const [table] = await selectRows<{ engine: string }>(
        clickHouse.admin,
        `SELECT engine FROM system.tables ` +
          `WHERE database = '${database}' AND name = '${LWQL_PROJECT_KEYS_VIEW}'`,
      );
      return table?.engine;
    };

    /** @scenario "A managed server changes from pushed key rows to the PostgreSQL datasets" */
    it("holds rows of its own, then reads PostgreSQL again for each member alone", async () => {
      const pushed = { KeyHash: hashes[PROJECT_A] ?? "", TenantId: PROJECT_B };
      await converge({ keyMapMode: "pushed", postgresLogin: undefined });
      const whilePushed = await keyMapEngine();
      await clickHouse.admin.insert({
        table: `${database}.${LWQL_PROJECT_KEYS_VIEW}`,
        values: [pushed],
        format: "JSONEachRow",
      });

      await converge();

      expect([whilePushed, await keyMapEngine()]).toEqual(["MergeTree", "PostgreSQL"]);
      expect(await run({ sql: ALL_TENANTS, hash: pushed.KeyHash })).toEqual([
        { TenantId: PROJECT_A },
      ]);
    });
  });
});
