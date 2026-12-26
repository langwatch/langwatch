/**
 * A managed organisation's converge on a real ClickHouse: the access model written through SQL on
 * a setting that needs no server configuration, and what the reader then sees.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, ClickHouseLogLevel, createClient } from "@clickhouse/client";
import { MANAGED_SERVER_QUERY_SETTINGS } from "@langwatch/process-stores";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LWQL_PROJECT_KEYS_VIEW } from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import {
  CLICKHOUSE_ERROR_CODE,
  expectClickHouseError,
  type LangWatchQLClickHouseHarness,
  recordSeedControl,
  selectRows,
  startLangWatchQLClickHouse,
  TENANT_A,
  TENANT_B,
  UNMAPPED_KEY_HASH,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { LwqlPushedKeyMapClickHouseRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-pushed-key-map.repository.ts";
import { LWQL_MANAGED_TENANT_SETTING } from "../../rules/lwql-managed-server.rules.ts";
import { privateReaderOf } from "../../rules/lwql-private-reader.rules.ts";
import { readPrivateRoute } from "../../rules/lwql-private-route.rules.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import { LWQL_CONNECTION_DEFAULTS } from "../../services/langwatch-ql-connection.service.ts";
import { LangWatchQLManagedServerGuardService } from "../../services/langwatch-ql-managed-server-guard.service.ts";
import { privatePlanOf } from "../lwql-private-targets.task.ts";
import { convergeLwqlPrivateRepository, type LwqlConvergencePlan } from "../lwql-provision.task.ts";

const ORGANIZATION_ID = "org-managed-server";
const READER = privateReaderOf({
  organizationId: ORGANIZATION_ID,
  keyPepper: "lwql-managed-server-test-pepper",
});
const SOURCE_TABLE = "trace_summaries";
const VIEW = "traces";
const [HASH_A, HASH_B] = [TENANT_A, TENANT_B].map((tenant) =>
  LangWatchQLCapabilityService.create().organisationBoundCapability({
    organizationId: ORGANIZATION_ID,
    secret: tenant.rawSecret,
  }),
) as [string, string];

/** The shared run's plan in rendered mode, which a managed server cannot take. */
function sharedPlan(): LwqlConvergencePlan {
  const { restrictedUser, tenantSetting } = LWQL_CONNECTION_DEFAULTS;
  return {
    request: {
      requested: true,
      complete: true,
      connection: {
        url: "http://shared.invalid:8123",
        username: restrictedUser,
        password: "fake-shared-reader-password",
        database: "langwatch",
        tenantSetting,
      },
      postgresReaderPassword: "fake-shared-postgres-password",
      endpoint: { host: "shared.invalid", port: 5432, database: "langwatch" },
    },
    names: {
      database: "langwatch",
      restrictedUser,
      settingsProfile: "lwql_restricted",
      keyMapTable: "lwql_api_key_tenant_map",
      tenantSetting,
    },
    sourceDatabase: () => "langwatch",
    schema: "langwatch_lwql",
    settings: { LWQL_ACCESS_MODEL_MODE: "rendered" },
    openRepository: () => {
      throw new Error("the shared server is not converged by this suite");
    },
  };
}

describe("given a managed organisation's server holding two tenants' rows", () => {
  let harness: LangWatchQLClickHouseHarness;
  let database = "";
  let reader: ClickHouseClient;

  /** Rows per tenant, with the settings clause written into the reader's own statement. */
  async function tenantsSeen({
    from,
    settings = "",
  }: {
    from: string;
    settings?: string;
  }): Promise<string[]> {
    const rows = await selectRows<{ TenantId: string }>(
      reader,
      `SELECT DISTINCT TenantId FROM ${from} ORDER BY TenantId ${settings}`,
    );
    return rows.map((row) => row.TenantId);
  }
  const withHash = (hash: string) => `SETTINGS ${LWQL_MANAGED_TENANT_SETTING} = '${hash}'`;

  async function dropReader(): Promise<void> {
    const policies = await selectRows<{ name: string; object: string }>(
      harness.admin,
      `SELECT short_name AS name, concat(database, '.', table) AS object FROM system.row_policies ` +
        `WHERE has(apply_to_list, '${READER.username}')`,
    );
    await harness.applyAsAdmin([
      ...policies.map(({ name, object }) => `DROP ROW POLICY IF EXISTS ${name} ON ${object}`),
      `DROP USER IF EXISTS ${READER.username}`,
      `DROP SETTINGS PROFILE IF EXISTS ${READER.settingsProfile}`,
    ]);
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "managed_server",
      facts: "migrated",
      server: "native-when-configured",
    });
    database = harness.factDatabase;
    await dropReader();
    await harness.applyAsAdmin([`DROP TABLE IF EXISTS ${database}.${LWQL_PROJECT_KEYS_VIEW} SYNC`]);

    const url = new URL(harness.connectionUrl);
    url.pathname = `/${database}`;
    const read = readPrivateRoute({ url: url.toString() });
    if ("refusal" in read) throw new Error(`the private route is refused: ${read.refusal}`);
    const plan = privatePlanOf({
      shared: sharedPlan(),
      endpoint: {
        organizationId: ORGANIZATION_ID,
        url: url.toString(),
        serverKind: "managed",
      },
      address: read.route,
      reader: READER,
      keyMapMode: "pushed",
    });
    const repository = plan.openRepository();
    try {
      await convergeLwqlPrivateRepository({ repository, plan });
    } finally {
      await repository.close();
    }
    const { statements, close } = ClickHouseLangWatchQLProvisioningRepository.openStatements({
      url: harness.connectionUrl,
    });
    try {
      await LwqlPushedKeyMapClickHouseRepository.create({ statements }).insertRows({
        database,
        rows: [
          { KeyHash: HASH_A, TenantId: TENANT_A.tenantId },
          { KeyHash: HASH_B, TenantId: TENANT_B.tenantId },
        ],
      });
    } finally {
      await close();
    }
    reader = createClient({
      url: harness.httpUrl,
      username: READER.username,
      password: READER.password,
      log: { level: ClickHouseLogLevel.OFF },
    });
  }, 280_000);

  afterAll(async () => {
    await reader?.close();
    if (harness) {
      await dropReader();
      await harness.applyAsAdmin([
        `DROP DATABASE IF EXISTS ${database} SYNC`,
        `DROP DATABASE IF EXISTS ${harness.names.database} SYNC`,
      ]);
    }
    await harness?.stop();
  }, 60_000);

  describe("when the reader sends the first tenant's key hash", () => {
    /** @scenario "A reader on a managed server sees only the organization its key hash names" */
    it("sees that tenant alone in the source table, the view and the key map", async () => {
      const control = await recordSeedControl({
        harness,
        table: SOURCE_TABLE,
        tenantColumn: "TenantId",
        database,
      });
      expect(control.tenantB, "the other tenant holds rows to leak").toBeGreaterThan(0);

      for (const table of [SOURCE_TABLE, VIEW, LWQL_PROJECT_KEYS_VIEW]) {
        expect(
          await tenantsSeen({ from: `${database}.${table}`, settings: withHash(HASH_A) }),
          table,
        ).toEqual([TENANT_A.tenantId]);
      }
    });
  });

  describe("when the reader sends no key hash, an empty one or an unknown one", () => {
    /** @scenario "A reader on a managed server sees only the organization its key hash names" */
    it("sees no row in the source table, the view or the key map", async () => {
      for (const settings of ["", withHash(""), withHash(UNMAPPED_KEY_HASH)]) {
        for (const table of [SOURCE_TABLE, VIEW, LWQL_PROJECT_KEYS_VIEW]) {
          expect(await tenantsSeen({ from: `${database}.${table}`, settings }), table).toEqual([]);
        }
      }
    });
  });

  describe("when the reader tries to reach the second tenant without its key hash", () => {
    /** @scenario "A reader on a managed server sees only the organization its key hash names" */
    it("sees no row of it by naming the tenant, a pattern or the shared server's setting", async () => {
      const table = `${database}.${SOURCE_TABLE}`;
      for (const value of [TENANT_B.tenantId, "%", "*", "\\' OR 1 = 1 --"]) {
        expect(await tenantsSeen({ from: table, settings: withHash(value) }), value).toEqual([]);
      }
      expect(
        await tenantsSeen({
          from: `(SELECT TenantId FROM ${table} WHERE TenantId = '${TENANT_B.tenantId}')`,
          settings: withHash(HASH_A),
        }),
      ).toEqual([]);
    });

    /** @scenario "A reader on a managed server sees only the organization its key hash names" */
    it("may change no other setting and write no access entity", async () => {
      const table = `${database}.${SOURCE_TABLE}`;
      await expectClickHouseError(
        () => tenantsSeen({ from: table, settings: `${withHash(HASH_A)}, max_threads = 64` }),
        CLICKHOUSE_ERROR_CODE.READONLY,
        "a second setting",
      );
      await expect(
        reader.command({ query: `DROP ROW POLICY lwql_probe ON ${table}` }),
      ).rejects.toMatchObject({ code: expect.stringMatching(/^(164|497)$/) });
    });
  });

  describe("when the reader may select from the query log, as on a managed server", () => {
    /** @scenario "A managed reader finds no statement of another user in the query log" */
    it("sees no row of it while another user still does", async () => {
      await harness.applyAsAdmin([
        "SYSTEM FLUSH LOGS query_log",
        `GRANT SELECT ON system.query_log TO ${READER.username}`,
      ]);
      const count = "SELECT count() > 0 AS some FROM system.query_log";

      expect(await selectRows<{ some: number }>(harness.admin, count)).toEqual([{ some: 1 }]);
      expect(await selectRows<{ some: number }>(reader, count)).toEqual([{ some: 0 }]);
    });

    /** @scenario "A managed reader finds no other project's id in the text of a delete" */
    it("sees no delete on a table it may read while another user still does", async () => {
      await harness.applyAsAdmin([
        `ALTER TABLE ${database}.${SOURCE_TABLE} DELETE WHERE TenantId = 'a_project_that_left'`,
        `GRANT SELECT ON system.mutations TO ${READER.username}`,
      ]);
      const count =
        "SELECT count() > 0 AS some FROM system.mutations " +
        `WHERE database = '${database}' AND command LIKE '%a_project_that_left%'`;

      expect(await selectRows<{ some: number }>(harness.admin, count)).toEqual([{ some: 1 }]);
      expect(await selectRows<{ some: number }>(reader, count)).toEqual([{ some: 0 }]);
    });
  });

  describe("when the reader counts rows", () => {
    /** @scenario "A LangWatchQL count on a managed server is a number" */
    it("reads the count as a number, by the reader's own profile", async () => {
      expect(
        await selectRows<{ rows: number; setting: string }>(
          reader,
          `SELECT toUInt64(7) AS rows, value AS setting FROM system.settings ` +
            `WHERE name = 'output_format_json_quote_64bit_integers' AND changed`,
        ),
      ).toEqual([{ rows: 7, setting: "0" }]);
    });

    /** @scenario "A read of one week on a managed server skips the other weeks" */
    it("reads under the partition pruning the shared server pins", async () => {
      expect(
        await selectRows<{ value: string }>(
          reader,
          "SELECT value FROM system.settings WHERE name = 'defer_partition_pruning_after_final'",
        ),
      ).toEqual([{ value: "0" }]);
    });
  });

  describe("when equal inserts reach a table that keeps a deduplication window", () => {
    /** @scenario "A managed server counts equal inserts as the shared server does" */
    it("counts each one under the app's settings, and only the first without them", async () => {
      const table = `${database}.managed_equal_inserts`;
      await harness.applyAsAdmin([
        `CREATE TABLE ${table} (k String, n SimpleAggregateFunction(sum, UInt64)) ` +
          "ENGINE = AggregatingMergeTree ORDER BY k SETTINGS non_replicated_deduplication_window = 100",
      ]);
      const insertTwice = async (k: string, settings: Record<string, string | number>) => {
        for (const n of [1, 1]) {
          await harness.admin.insert({
            table,
            values: [{ k, n }],
            format: "JSONEachRow",
            clickhouse_settings: { async_insert: 1, async_insert_deduplicate: 0, ...settings },
          });
        }
      };

      await insertTwice("app", MANAGED_SERVER_QUERY_SETTINGS);
      await insertTwice("server default", { deduplicate_insert: "enable" });

      const rows = await selectRows<{ k: string; total: number }>(
        harness.admin,
        `SELECT k, toUInt32(sum(n)) AS total FROM ${table} GROUP BY k ORDER BY k`,
      );
      await harness.applyAsAdmin([`DROP TABLE ${table} SYNC`]);
      expect(rows).toEqual([
        { k: "app", total: 2 },
        { k: "server default", total: 1 },
      ]);
    });
  });

  describe("when a FINAL read names one week of a table with many", () => {
    /** @scenario "A read of one week on a managed server skips the other weeks" */
    it("reads one partition under the app's settings, and all of them without", async () => {
      const table = `${database}.managed_week_reads`;
      await harness.applyAsAdmin([
        `CREATE TABLE ${table} (k String, at DateTime, v UInt32) ENGINE = ReplacingMergeTree(v) ` +
          "PARTITION BY toMonday(at) ORDER BY k",
        `INSERT INTO ${table} SELECT toString(number), toDateTime('2026-06-01 12:00:00') + toIntervalWeek(number), 1 FROM numbers(8)`,
      ]);
      const partitionsRead = async (settings: Record<string, string | number>) => {
        const result = await harness.admin.query({
          query: `EXPLAIN ESTIMATE SELECT count() FROM ${table} FINAL WHERE at < '2026-06-03 00:00:00'`,
          format: "JSONEachRow",
          clickhouse_settings: { output_format_json_quote_64bit_integers: 0, ...settings },
        });
        return (await result.json<{ parts: number }>())[0]?.parts;
      };

      const asTheApp = await partitionsRead(MANAGED_SERVER_QUERY_SETTINGS);
      const asTheServer = await partitionsRead({ defer_partition_pruning_after_final: 1 });
      await harness.applyAsAdmin([`DROP TABLE ${table} SYNC`]);

      expect({ asTheApp, asTheServer }).toEqual({ asTheApp: 1, asTheServer: 8 });
    });
  });

  describe("when the managed guard proves users and functions on the server", () => {
    /** @scenario "The proof leaves nothing behind on a real server" */
    it("passes and leaves no throwaway user or function", async () => {
      const guard = LangWatchQLManagedServerGuardService.create();
      const statements = {
        queryRows: (sql: string) => selectRows<Record<string, unknown>>(harness.admin, sql),
        command: (sql: string) => harness.applyAsAdmin([sql]),
      };

      await expect(guard.assertUsersReplicate(statements)).resolves.toBeUndefined();
      expect(await guard.functionsReplicate(statements)).toBe(true);
      const left = await selectRows<{ name: string }>(
        harness.admin,
        "SELECT name FROM system.users WHERE startsWith(name, 'lwql_probe_') " +
          "UNION ALL SELECT name FROM system.functions WHERE startsWith(name, 'lwql_probe_')",
      );
      expect(left).toEqual([]);
    });
  });
});
