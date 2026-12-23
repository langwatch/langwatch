/**
 * A windowed keys pass read by a real ClickHouse as the restricted identity, over the shipped
 * migrations and views: a stored statement with no time bound answers only the traces at or
 * after the window's start (ADR-244), and a page pass reads them through the trace-ids twin.
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 * @see specs/lwql/dedup-trace-ids.feature
 * @vitest-environment node
 */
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
import { LangWatchQLService } from "../../services/langwatch-ql.service.ts";
import {
  type LangWatchQLClickHouseHarness,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();

const BEFORE = "2026-06-10 06:00:00.000";
const AFTER = "2026-06-10 18:00:00.000";
const FROM_MS = Date.parse("2026-06-10T12:00:00.000Z");
const VIEWS = ["traces"];

describe("given project A's traces from before and after noon", () => {
  let harness: LangWatchQLClickHouseHarness;
  let service: LangWatchQLService;

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({ suite: "passwindow", facts: "migrated" });
    const { names, factDatabase: facts, tenantA, tenantB } = harness;
    const views = LWQL_VIEW_CATALOG.filter((view) => VIEWS.includes(view.name));
    await harness.applyAsAdmin(
      viewProvisioning.setupStatements({
        names,
        sourceDatabase: facts,
        views,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    );
    await harness.applyAccessModel({ views, sourceDatabase: facts });
    await harness.admin.insert({
      table: `${facts}.trace_summaries`,
      format: "JSONEachRow",
      values: [tenantA, tenantB].flatMap(({ tenantId }) =>
        [BEFORE, AFTER, AFTER].map((at, index) => ({
          ProjectionId: `${tenantId}/pass-window-${index}`,
          TenantId: tenantId,
          TraceId: `pass-window-${index}`,
          TraceName: tenantId,
          Version: "1",
          OccurredAt: at,
          UpdatedAt: at,
        })),
      ),
    });

    service = LangWatchQLService.create({
      runTelemetry: TEST_RUN_TELEMETRY,
      placement: ADMIT_EVERY_PLACEMENT,
      executor: ClickHouseLangWatchQLExecutorRepository.create({
        connection: {
          ...harness.restrictedConnection(),
          database: names.database,
          tenantSetting: names.tenantSetting,
        },
      }),
      database: names.database,
      views,
    });
  }, 600_000);

  afterAll(async () => {
    await service?.close();
    await harness?.stop();
  });

  describe("when a test runs a keys pass windowed at noon over a statement with no time bound", () => {
    /** @scenario "A windowed pass cuts every view at its time column" */
    it("answers only the traces from noon on", async () => {
      const { tenantA } = harness;

      const result = await service.executePass({
        project: { id: tenantA.tenantId, lwqlKey: tenantA.rawSecret },
        protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
        sql: "SELECT TraceId FROM traces",
        pass: { kind: "keys", keyColumns: [], limit: 10 },
        window: { fromMs: FROM_MS },
        isInstantEvalsEnabled: false,
      });

      expect(result.rows.map((row) => row.TraceId)).toEqual(["pass-window-1", "pass-window-2"]);
    });

    /** @scenario "A windowed pass returns the rows the read as written returns" */
    it("answers a page with the caller's own traces from noon on, never another tenant's", async () => {
      const { tenantA } = harness;

      const result = await service.executePass({
        project: { id: tenantA.tenantId, lwqlKey: tenantA.rawSecret },
        protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
        sql: "SELECT TraceId, TraceName FROM traces",
        pass: { kind: "page", traceIds: ["pass-window-0", "pass-window-1", "pass-window-2"] },
        window: { fromMs: FROM_MS },
        isInstantEvalsEnabled: false,
      });

      expect(result.rows).toEqual([
        { TraceId: "pass-window-1", TraceName: tenantA.tenantId },
        { TraceId: "pass-window-2", TraceName: tenantA.tenantId },
      ]);
    });
  });
});
