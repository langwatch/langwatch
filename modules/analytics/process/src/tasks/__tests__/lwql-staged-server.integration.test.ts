/**
 * The staged server of an organization about to move there, on a real ClickHouse: LangWatchQL's
 * access model and the project keys, and what the organization's reader then sees.
 * @see specs/private-dataplane/clickhouse-live-switch.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, ClickHouseLogLevel, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LWQL_PROJECT_KEYS_VIEW } from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import {
  type LangWatchQLClickHouseHarness,
  recordSeedControl,
  selectRows,
  startLangWatchQLClickHouse,
  TENANT_A,
  TENANT_B,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import type { LwqlProvisioningDatabase } from "../../repositories/langwatch-ql-postgres.repository.ts";
import { LWQL_MANAGED_TENANT_SETTING } from "../../rules/lwql-managed-server.rules.ts";
import { privateReaderOf } from "../../rules/lwql-private-reader.rules.ts";
import { lwqlOrganizationKeyHash } from "../../rules/lwql-pushed-key-map.rules.ts";
import { LwqlStagedServer } from "../lwql-staged-server.task.ts";

const ORGANIZATION_ID = "org-staged-server";
const PEPPER = "lwql-staged-server-test-pepper";
const READER = privateReaderOf({ organizationId: ORGANIZATION_ID, keyPepper: PEPPER });
const ROUTE = `acme__${ORGANIZATION_ID}`;
const TABLES = ["trace_summaries", "traces", LWQL_PROJECT_KEYS_VIEW];
const LATER = { id: "project_made_later", lwqlKey: "made-up-key-of-a-later-project" };

/** A Postgres that gives the lock at once: the private half reads and writes none of it. */
const database: LwqlProvisioningDatabase = {
  $executeRawUnsafe: async () => 0,
  $queryRawUnsafe: async () => [],
  $transaction: (run) => run({ $executeRawUnsafe: async () => 0 }),
};

describe("given a staged managed server holding rows of two organizations", () => {
  let harness: LangWatchQLClickHouseHarness;
  let reader: ClickHouseClient;
  let source: Record<string, string>;
  let staged: LwqlStagedServer;
  const projects = [{ id: TENANT_A.tenantId, lwqlKey: TENANT_A.rawSecret }];

  const openWith = (environment: Record<string, string>) =>
    LwqlStagedServer.open({
      organizationId: ORGANIZATION_ID,
      database,
      findProjects: async () => [...projects],
      source: environment,
    });

  /** The projects a read with this project key gets rows of. */
  const projectsSeen = async ({ from, lwqlKey }: { from: string; lwqlKey: string }) => {
    const hash = lwqlOrganizationKeyHash({ organizationId: ORGANIZATION_ID, lwqlKey });
    const rows = await selectRows<{ TenantId: string }>(
      reader,
      `SELECT DISTINCT TenantId FROM ${harness.factDatabase}.${from} ` +
        `SETTINGS ${LWQL_MANAGED_TENANT_SETTING} = '${hash}'`,
    );
    return rows.map((row) => row.TenantId);
  };

  const dropReader = async () => {
    const policies = await selectRows<{ name: string; object: string }>(
      harness.admin,
      "SELECT short_name AS name, concat(database, '.', table) AS object " +
        `FROM system.row_policies WHERE has(apply_to_list, '${READER.username}')`,
    );
    await harness.applyAsAdmin([
      ...policies.map(({ name, object }) => `DROP ROW POLICY IF EXISTS ${name} ON ${object}`),
      `DROP USER IF EXISTS ${READER.username}`,
      `DROP SETTINGS PROFILE IF EXISTS ${READER.settingsProfile}`,
    ]);
  };

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "staged_server",
      facts: "migrated",
      server: "native-when-configured",
    });
    await dropReader();
    const url = new URL(harness.connectionUrl);
    url.pathname = `/${harness.factDatabase}`;
    source = {
      CLICKHOUSE_URL: "http://shared.invalid:8123/langwatch",
      DATABASE_URL: "postgresql://made:up@postgres.invalid:5432/langwatch",
      API_KEY_PEPPER: PEPPER,
      [`CLICKHOUSE_STAGED_URL__${ROUTE}`]: url.toString(),
      [`CLICKHOUSE_SERVER_KIND__${ROUTE}`]: "managed",
      [`LWQL_PRIVATE_KEY_MAP__${ROUTE}`]: "pushed",
    };
    staged = await openWith(source);
    await staged.provision();
    await staged.fillProjectKeys();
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
        `DROP DATABASE IF EXISTS ${harness.factDatabase} SYNC`,
        `DROP DATABASE IF EXISTS ${harness.names.database} SYNC`,
      ]);
    }
    await harness?.stop();
  }, 60_000);

  /** @scenario "LangWatchQL answers on the staged server from the switch on" */
  it("answers a project's key with the rows of that project alone", async () => {
    const control = await recordSeedControl({
      harness,
      table: "trace_summaries",
      tenantColumn: "TenantId",
      database: harness.factDatabase,
    });
    expect(control.tenantB, "the other organization holds rows to leak").toBeGreaterThan(0);

    for (const from of TABLES) {
      expect(await projectsSeen({ from, lwqlKey: TENANT_A.rawSecret }), from).toEqual([
        TENANT_A.tenantId,
      ]);
      expect(await projectsSeen({ from, lwqlKey: TENANT_B.rawSecret }), from).toEqual([]);
    }
  });

  /** @scenario "LangWatchQL answers on the staged server from the switch on" */
  it("writes the key of a project made since, and no key twice", async () => {
    projects.push(LATER);

    expect([await staged.fillProjectKeys(), await staged.fillProjectKeys()]).toEqual([1, 0]);
    expect(await projectsSeen({ from: LWQL_PROJECT_KEYS_VIEW, lwqlKey: LATER.lwqlKey })).toEqual([
      LATER.id,
    ]);
  });

  /** @scenario "A move stops before the copy when LangWatchQL is not ready on the staged server" */
  it.each([
    ["does not answer", { [`CLICKHOUSE_STAGED_URL__${ROUTE}`]: "http://made:up@127.0.0.1:1/lw" }],
    ["has no key map to read", { [`LWQL_PRIVATE_KEY_MAP__${ROUTE}`]: "postgres" }],
    ["has an unclear key map", { [`LWQL_PRIVATE_KEY_MAP__${ROUTE}`]: "Pushed" }],
  ])(
    "throws when the server %s",
    async (_case, changed) => {
      const broken = await openWith({ ...source, ...changed });

      await expect(broken.provision()).rejects.toThrow(/LangWatchQL is not ready on the staged/);
    },
    60_000,
  );

  /** @scenario "A move stops before the copy when LangWatchQL is not ready on the staged server" */
  it.each([
    ["LangWatchQL's settings", { API_KEY_PEPPER: "" }, /no LangWatchQL settings/],
    ["one of them", { LWQL_CLICKHOUSE_PASSWORD: "made-up" }, /settings are missing/],
    ["the staged route", { [`CLICKHOUSE_STAGED_URL__${ROUTE}`]: "" }, /no staged route/],
  ])("throws before it reaches the server without %s", async (_case, changed, reason) => {
    await expect(openWith({ ...source, ...changed })).rejects.toThrow(reason);
  });
});
