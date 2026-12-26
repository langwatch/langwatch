/**
 * Every catalogued view is readable by the restricted identity the access model provisions, and
 * the queries of the dashboards demo seed run over them.
 * @see specs/setup/dashboards-demo-seed.feature
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { EVERY_CATALOGUE_PERMISSION } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { LangWatchQLCatalogShapesService } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLService } from "../../services/langwatch-ql.service.ts";
import {
  type LangWatchQLClickHouseHarness,
  type LangWatchQLPostgresHarness,
  mapPostgresIntoClickHouse,
  selectRows,
  startLangWatchQLClickHouse,
  startLangWatchQLPostgres,
} from "./lwql-clickhouse-harness.ts";
import { mapConcurrently, startSideBySide } from "./lwql-concurrent-reads.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();
const viewProvisioning = LangWatchQLViewProvisioningService.create();

const DEMO_LANGY_SEED = fileURLToPath(
  new URL(
    "../../../../../../apps/tasks/src/storage-seed/dashboards-demo-langy.ts",
    import.meta.url,
  ),
);

describe("given the whole LangWatchQL catalog provisioned over the shipped fact tables", () => {
  let harness: LangWatchQLClickHouseHarness;
  let postgres: LangWatchQLPostgresHarness;
  /** The restricted identity carrying tenant-a's valid key-hash context. */
  let tenantA: ClickHouseClient;
  let database: string;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let service: LangWatchQLService;

  /** Runs `sql` as a member of tenant-a does: validated, floored and sent by the shipped path. */
  const run = (sql: string) =>
    service.execute({
      project: { id: harness.tenantA.tenantId, lwqlKey: harness.tenantA.rawSecret },
      protections: {
        catalogue: EVERY_CATALOGUE_PERMISSION,
        canSeeCosts: true,
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
      },
      sql,
      isInstantEvalsEnabled: false,
    });

  beforeAll(async () => {
    // The catalog spans both residences, and the PostgreSQL-resident views
    // cannot be created until the engine tables they read exist. Stood up before
    // the views for that reason, as `catalogStatements.integration.test.ts` does.
    await startSideBySide({
      postgres: startLangWatchQLPostgres(),
      clickhouse: startLangWatchQLClickHouse({
        suite: "every-view-readable",
        // The shipped migrations, so every fact table the catalog reads exists.
        facts: "migrated",
      }),
      keepPostgres: (started) => {
        postgres = started;
      },
      keepClickHouse: (started) => {
        harness = started;
      },
    });
    database = harness.names.database;
    // Maps the approved PostgreSQL views in as engine tables under the
    // LangWatchQL database, so the PostgreSQL-resident views resolve — a broken
    // named collection or a missing grant surfaces on the read below, per view.
    await mapPostgresIntoClickHouse({ harness, postgres });
    // Structural view objects, then the whole access model (grants, row
    // policies) rendered from the one shared definition (#8258).
    await harness.applyAsAdmin(
      viewProvisioning.setupStatements({
        names: harness.names,
        sourceDatabase: harness.factDatabase,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    );
    await harness.applyAccessModel({
      views: LWQL_VIEW_CATALOG,
      sourceDatabase: harness.factDatabase,
    });
    tenantA = await harness.restrictedClient({
      keyHash: harness.tenantA.keyHash,
    });
    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database,
        tenantSetting: harness.names.tenantSetting,
      },
    });
    service = LangWatchQLService.create({
      runTelemetry: TEST_RUN_TELEMETRY,
      placement: ADMIT_EVERY_PLACEMENT,
      executor,
      database,
    });
  }, 600_000);

  afterAll(async () => {
    await executor?.close();
    await harness?.stop();
    await postgres?.stop();
  });

  describe("when the restricted identity reads every catalog view", () => {
    /**
     * One read per view, projecting every column (`SELECT *` expands to the
     * view's whole column list), so a projection that needs an ungranted source
     * column — or a PostgreSQL-resident view whose collection cannot dial Postgres
     */
    it("returns without error for every view, both residences", async () => {
      // The iteration must not be vacuous: an empty or truncated catalog would
      // make "every view read" trivially true.
      expect(
        LWQL_VIEW_CATALOG.length,
        "the catalog is unexpectedly small — this proof would certify almost nothing",
      ).toBeGreaterThan(100);

      let clickhouseResidentRead = 0;
      let postgresResidentRead = 0;
      const failures: string[] = [];

      await mapConcurrently({
        items: LWQL_VIEW_CATALOG,
        run: async (view) => {
          try {
            await selectRows(tenantA, `SELECT * FROM ${database}.${view.name} LIMIT 1`);
            if (catalogShapes.isPostgresResident(view)) postgresResidentRead += 1;
            else clickhouseResidentRead += 1;
          } catch (error) {
            failures.push(
              `${view.name} (${catalogShapes.isPostgresResident(view) ? "postgres" : "clickhouse"}-resident): ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        },
      });

      expect(
        failures,
        `views the restricted identity could not read:\n${failures.join("\n")}`,
      ).toEqual([]);

      // Both residences were actually exercised, so a run that read only the
      // ClickHouse half (a PostgreSQL mapping that silently produced nothing)
      // cannot pass as full coverage.
      expect(
        postgresResidentRead,
        "no PostgreSQL-resident view was read — the mapping or collection did not stand up",
      ).toBeGreaterThan(0);
      expect(clickhouseResidentRead, "no ClickHouse-resident view was read").toBeGreaterThan(0);
      // Every view was accounted for: read count equals catalog size.
      expect(clickhouseResidentRead + postgresResidentRead).toBe(LWQL_VIEW_CATALOG.length);
    });
  });

  describe("when the queries Langy runs in the dashboards demo are run", () => {
    /** @scenario "The queries Langy runs in its demo history run on the catalogue" */
    it("refuses none", async () => {
      const source = readFileSync(DEMO_LANGY_SEED, "utf8");
      const queries = [...source.matchAll(/langwatch query run '([^']+)'/g)].map(([, sql]) =>
        String(sql),
      );

      expect(queries.length).toBeGreaterThan(0);
      for (const sql of queries) {
        await expect(run(sql), sql).resolves.toBeDefined();
      }
    });
  });
});
