/**
 * Two routes to different databases on one real ClickHouse: the upgrade walk provisions the app
 * reader for the first database only, so its grants survive the second route.
 * @see specs/clickhouse/app-reader-identity.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { cloneClickHouseDatabase } from "@langwatch/clickhouse-client/testing";
import { APP_READER_NAMES, APP_READER_SETTINGS_PREFIX } from "@langwatch/clickhouse-migrations";
import { holdTestClickHouseServer } from "@langwatch/test-harness/clickhouse-server-lock";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type LangWatchQLClickHouseHarness,
  startLangWatchQLClickHouse,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { convergeAppReaders } from "../lwql-provision.task.ts";

const READER_LOGIN = "two-databases-reader-login";
const ACCESS_DENIED = "497";
const TENANT = "project_two_databases";

function urlOf({
  base,
  database,
  user,
  password,
}: {
  base: string;
  database: string;
  user?: string;
  password?: string;
}): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  if (user !== undefined) url.username = encodeURIComponent(user);
  if (password !== undefined) url.password = encodeURIComponent(password);
  return url.toString();
}

async function dropReader(admin: ClickHouseClient, databases: readonly string[]): Promise<void> {
  await admin.command({ query: `DROP USER IF EXISTS ${APP_READER_NAMES.user}` });
  await admin.command({
    query: `DROP SETTINGS PROFILE IF EXISTS ${APP_READER_NAMES.settingsProfile}`,
  });
  for (const database of databases) {
    const listed = await admin.query({
      query: "SELECT short_name, table FROM system.row_policies WHERE database = {db:String}",
      query_params: { db: database },
      format: "JSONEachRow",
    });
    for (const { short_name, table } of await listed.json<{
      short_name: string;
      table: string;
    }>()) {
      await admin.command({
        query: `DROP ROW POLICY IF EXISTS \`${short_name}\` ON ${database}.\`${table}\``,
      });
    }
  }
}

describe("given ClickHouse 26.8 with two databases holding the shipped tables", () => {
  let harness: LangWatchQLClickHouseHarness | undefined;
  let admin: ClickHouseClient;
  let sharedDatabase: string;
  let orgDatabase: string;
  let release: (() => Promise<void>) | undefined;
  let reader: ClickHouseClient | undefined;

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "app_reader_two_databases",
      facts: "migrated",
      settingsPrefixes: ["custom_", APP_READER_SETTINGS_PREFIX],
    });
    // The app reader is server-wide: no other file replaces or drops it mid-run.
    release = await holdTestClickHouseServer({ url: harness.httpUrl });
    admin = harness.admin;
    sharedDatabase = harness.factDatabase;
    orgDatabase = `${sharedDatabase}_org`;
    await admin.command({ query: `DROP DATABASE IF EXISTS ${orgDatabase} SYNC` });
    await cloneClickHouseDatabase({ client: admin, from: sharedDatabase, to: orgDatabase });
    await dropReader(admin, [sharedDatabase, orgDatabase]);
  }, 300_000);

  afterAll(async () => {
    try {
      await reader?.close();
      if (!admin) return;
      await dropReader(admin, [sharedDatabase, orgDatabase]);
      await admin.command({ query: `DROP DATABASE IF EXISTS ${orgDatabase} SYNC` });
      await harness?.stop();
    } finally {
      await release?.();
    }
  });

  describe("when the upgrade walks the shared route and an organisation's route to the other database", () => {
    let failed: readonly string[] = [];

    beforeAll(async () => {
      const base = harness?.connectionUrl ?? "";
      const readerOn = (database: string) =>
        urlOf({ base, database, user: APP_READER_NAMES.user, password: READER_LOGIN });
      failed = await convergeAppReaders({
        source: {
          CLICKHOUSE_URL: urlOf({ base, database: sharedDatabase }),
          CLICKHOUSE_READER_URL: readerOn(sharedDatabase),
          LWQL_ACCESS_MODEL_MODE: "sql",
          LWQL_ACCESS_MODEL_SQL_SINGLE_NODE: "true",
          CLICKHOUSE_URL__acme__org_two_databases: urlOf({ base, database: orgDatabase }),
          CLICKHOUSE_READER_URL__acme__org_two_databases: readerOn(orgDatabase),
        },
      });
      reader = createClient({
        url: harness?.httpUrl,
        username: APP_READER_NAMES.user,
        password: READER_LOGIN,
      });
    }, 120_000);

    /** @scenario "Two databases on one server keep the first database's reader grants" */
    it("keeps the shared database's reader grants, so its reader read is answered", async () => {
      const answered = await reader?.query({
        query: `SELECT count() AS n FROM ${sharedDatabase}.stored_spans`,
        format: "JSONEachRow",
        clickhouse_settings: { [APP_READER_NAMES.tenantSetting]: TENANT },
      });

      expect(failed).toEqual([]);
      expect(await answered?.json<{ n: string }>()).toHaveLength(1);
    });

    /** @scenario "Two databases on one server keep the first database's reader grants" */
    it("leaves the organisation's database unprovisioned, so its reader read is refused", async () => {
      await expect(
        reader?.query({
          query: `SELECT count() AS n FROM ${orgDatabase}.stored_spans`,
          format: "JSONEachRow",
          clickhouse_settings: { [APP_READER_NAMES.tenantSetting]: TENANT },
        }),
      ).rejects.toMatchObject({ code: ACCESS_DENIED });
    });
  });
});
