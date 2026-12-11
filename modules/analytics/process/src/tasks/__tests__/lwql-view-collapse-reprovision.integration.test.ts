/**
 * An install whose fanned-out views still collapse their rows reads the new bodies once the
 * upgrade's LangWatchQL converge has run, and a second converge changes nothing (ADR-157).
 * @see specs/lwql/postgres-catalog.feature
 * @vitest-environment node
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LWQL_SOURCE_ALIAS } from "../../features/lwql-catalogue/rules/lwql-source-alias.rules.ts";
import { LangWatchQLCollectionBindingService } from "../../features/provisioning/services/langwatch-ql-collection-binding.service.ts";
import { LWQL_POSTGRES_READER_ROLE } from "../../features/provisioning/services/langwatch-ql-production-provisioning.service.ts";
import { LangWatchQLSelfProvisioningService } from "../../features/provisioning/services/langwatch-ql-self-provisioning.service.ts";
import {
  LangWatchQLViewStatementsService,
  SHIPPED_LWQL_DEDUP,
} from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import {
  type LangWatchQLClickHouseHarness,
  type LangWatchQLPostgresHarness,
  removeNamedCollectionFile,
  startLangWatchQLClickHouse,
  startLangWatchQLPostgres,
  writeNamedCollectionFile,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import type { LwqlProvisioningDatabase } from "../../repositories/langwatch-ql-postgres.repository.ts";
import { LWQL_VIEW_CATALOG, TENANT_COLUMN } from "../../rules/lwql-view-catalog.rules.ts";
import type { LangWatchQLNames } from "../../services/langwatch-ql-access-model.service.ts";
import { LangWatchQLCatalogShapesService } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { convergeLwqlAccessModel, type LwqlConvergencePlan } from "../lwql-provision.task.ts";

const selfProvisioning = LangWatchQLSelfProvisioningService.create();
const collectionBinding = LangWatchQLCollectionBindingService.create();
const viewStatements = LangWatchQLViewStatementsService.create();
const POSTGRES_VIEWS = LangWatchQLCatalogShapesService.create().postgresViews(LWQL_VIEW_CATALOG);
const ENGINE_TABLES = [...new Set(POSTGRES_VIEWS.map((view) => view.sourceTable))];
const GATEWAY_BUDGETS = POSTGRES_VIEWS.find((view) => view.name === "gateway_budgets");

/** The PostgreSQL half runs against the harness's own server in its own suite. */
const noPostgres: LwqlProvisioningDatabase = {
  $executeRawUnsafe: async () => 0,
  $queryRawUnsafe: async () => [],
  $transaction: (fn) => fn({ $executeRawUnsafe: async () => 0 }),
};

function repositoryOver(client: ClickHouseClient) {
  return ClickHouseLangWatchQLProvisioningRepository.create({
    statements: {
      async command(statement) {
        await client.command({ query: statement });
      },
      async rows(sql, params) {
        const result = await client.query({
          query: sql,
          format: "JSONEachRow",
          ...(params ? { query_params: { ...params } } : {}),
        });
        return result.json<Record<string, unknown>>();
      },
      async insert({ table, rows }) {
        await client.insert({ table, values: [...rows], format: "JSONEachRow" });
      },
    },
  });
}

/** The collapse every fanned-out view body ended with before the read took it over. */
function oldCollapse(keys: readonly string[]): string {
  const byEntity = keys.map((key) => `${LWQL_SOURCE_ALIAS}.\`${key}\``).join(", ");
  return `\nORDER BY ${byEntity}, ${LWQL_SOURCE_ALIAS}.\`${TENANT_COLUMN}\`\nLIMIT 1 BY ${byEntity}`;
}

describe("given an install whose gateway_budgets view was provisioned with the old collapse", () => {
  let harness: LangWatchQLClickHouseHarness;
  let postgres: LangWatchQLPostgresHarness;
  let names: LangWatchQLNames;
  let collection: string;

  const plan = (): LwqlConvergencePlan => ({
    request: {
      requested: true,
      complete: true,
      connection: {
        url: "http://127.0.0.1:8123",
        username: names.restrictedUser,
        password: "restricted-view-collapse-secret",
        database: names.database,
        tenantSetting: names.tenantSetting,
      },
      postgresReaderPassword: postgres.readerPassword,
      endpoint: {
        host: postgres.container.getIpAddress("bridge"),
        port: 5432,
        database: postgres.container.getDatabase(),
      },
    },
    names,
    sourceDatabase: () => names.database,
    schema: "public",
    settings: { LWQL_ACCESS_MODEL_MODE: "rendered" },
    openRepository: () => repositoryOver(harness.admin),
  });

  /** What `pnpm task upgrade lwql-provision`, the upgrade's reconciler, runs: the whole model. */
  const converge = () =>
    convergeLwqlAccessModel({ database: noPostgres, plan: plan(), failOnError: true });

  async function definitions(): Promise<Record<string, string>> {
    const result = await harness.admin.query({
      query:
        "SELECT name, create_table_query FROM system.tables " +
        "WHERE database = {database:String} AND name IN {views:Array(String)}",
      query_params: { database: names.database, views: POSTGRES_VIEWS.map((view) => view.name) },
      format: "JSONEachRow",
    });
    const rows = await result.json<{ name: string; create_table_query: string }>();
    return Object.fromEntries(rows.map((row) => [row.name, row.create_table_query]));
  }

  async function budgetCount(): Promise<number> {
    const result = await harness.admin.query({
      query: `SELECT count() AS n FROM ${names.database}.gateway_budgets`,
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ n: string }>();
    return Number(row?.n);
  }

  beforeAll(async () => {
    const keys = GATEWAY_BUDGETS?.postgres.entityKeyColumns ?? [];
    if (!GATEWAY_BUDGETS || keys.length === 0) {
      throw new Error("the shipped catalog has no fanned-out gateway_budgets view");
    }
    [harness, postgres] = await Promise.all([
      startLangWatchQLClickHouse({ suite: "view-collapse-reprovision", facts: "migrated" }),
      startLangWatchQLPostgres(),
    ]);
    names = { ...harness.names, database: harness.factDatabase };
    // Per-suite name, never the server-global lwql_postgres: suites share one ClickHouse server.
    collection = collectionBinding.namedCollection({ names, mode: "sql" });
    for (const statement of selfProvisioning.postgresReaderStatements({
      readerPassword: postgres.readerPassword,
      schema: "public",
    })) {
      const result = await postgres.asAdmin(statement);
      if (result.exitCode !== 0) throw new Error(`reader role setup failed: ${result.stderr}`);
    }
    await writeNamedCollectionFile({
      harness,
      collection,
      values: {
        host: postgres.container.getIpAddress("bridge"),
        port: 5432,
        database: postgres.container.getDatabase(),
        user: LWQL_POSTGRES_READER_ROLE,
        password: postgres.readerPassword,
      },
    });
    await converge();
    // As the previous release left it: today's body with the collapse it then ended with.
    const current = viewStatements.viewStatement({
      names,
      sourceDatabase: names.database,
      view: GATEWAY_BUDGETS,
      dedup: SHIPPED_LWQL_DEDUP,
      traceRemovalsGranted: false,
    });
    await harness.admin.command({
      query: `${current}${oldCollapse(keys)}`,
    });
  }, 600_000);

  afterAll(async () => {
    // A reused container reloads each table at restart; one whose collection is gone never loads.
    await harness?.applyAsAdmin(
      ENGINE_TABLES.map((table) => `DROP TABLE IF EXISTS ${names.database}.${table}`),
    );
    if (harness) await removeNamedCollectionFile({ harness, collection });
    await Promise.all([harness?.stop(), postgres?.stop()]);
  });

  describe("when the upgrade's LangWatchQL converge runs, and runs again", () => {
    /** @scenario "An install upgraded from views that collapsed shared rows reads the new view bodies" */
    it("replaces the collapsing body, and the second run succeeds and leaves every body as the first left it", async () => {
      expect((await definitions()).gateway_budgets).toContain("LIMIT 1 BY");
      const countBefore = await budgetCount();

      await expect(converge()).resolves.toBeUndefined();
      const replaced = await definitions();
      await expect(converge()).resolves.toBeUndefined();
      const again = await definitions();

      expect(Object.keys(replaced).toSorted()).toEqual(
        POSTGRES_VIEWS.map((view) => view.name).toSorted(),
      );
      expect(replaced.gateway_budgets).not.toContain("LIMIT 1 BY");
      expect(Object.values(replaced).filter((body) => body.includes("LIMIT 1 BY"))).toEqual([]);
      expect(again).toEqual(replaced);
      expect(await budgetCount()).toBeGreaterThanOrEqual(countBefore);
    });
  });
});
