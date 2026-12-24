/**
 * A windowed keys pass read by a real ClickHouse as the restricted identity, over the shipped
 * migrations and views: a stored statement with no time bound answers only the traces at or
 * after the window's start (ADR-244), and a page pass reads them through the trace-ids twin.
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 * @see specs/lwql/dedup-trace-ids.feature
 * @see specs/lwql/dedup-window.feature
 * @vitest-environment node
 */
import type { LangWatchQLPass } from "@langwatch/analytics-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_ACCESS_REFUSALS,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import {
  LangWatchQLExecutorRepository,
  type LangWatchQLExecutionRequest,
  type LangWatchQLExecutionResult,
} from "../../repositories/langwatch-ql-executor.repository.ts";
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

/** The shipped executor, keeping each statement it was handed. */
class RecordingExecutor extends LangWatchQLExecutorRepository {
  readonly sent: string[] = [];

  constructor(private readonly executor: LangWatchQLExecutorRepository) {
    super();
  }

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.sent.push(request.sql);
    return this.executor.execute(request);
  }
}

describe("given project A's traces from before and after noon", () => {
  let harness: LangWatchQLClickHouseHarness;
  let service: LangWatchQLService;
  let shipped: ClickHouseLangWatchQLExecutorRepository;
  let executor: RecordingExecutor;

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

    shipped = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database: names.database,
        tenantSetting: names.tenantSetting,
      },
    });
    executor = new RecordingExecutor(shipped);
    service = LangWatchQLService.create({
      accessRefusals: TEST_ACCESS_REFUSALS,
      runTelemetry: TEST_RUN_TELEMETRY,
      placement: ADMIT_EVERY_PLACEMENT,
      executor,
      database: names.database,
      views,
    });
  }, 600_000);

  afterAll(async () => {
    await shipped?.close();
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

  describe("when the end of the period is a parameter bound to NULL", () => {
    /** @scenario "A read of traces that is not bounded on both sides is sent as written" */
    it("counts nothing, as the statement does, instead of failing", async () => {
      const { tenantA } = harness;

      const { rows } = await service.executePass({
        project: { id: tenantA.tenantId, lwqlKey: tenantA.rawSecret },
        protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
        sql:
          "SELECT TraceId FROM traces WHERE OccurredAt >= '2026-06-10 12:00:00' " +
          "AND OccurredAt < {hi:Nullable(DateTime)}",
        parameters: { hi: null },
        pass: { kind: "keys", keyColumns: [], limit: 10 },
        isInstantEvalsEnabled: false,
      });

      expect(rows).toEqual([]);
    });
  });

  describe("when an upgraded deployment has not provisioned the windowed twin yet", () => {
    const TWIN = "traces__window";
    const PASSES: readonly LangWatchQLPass[] = [
      { kind: "count", limit: 1_000 },
      { kind: "keys", keyColumns: [], limit: 10 },
      { kind: "sample", keyColumns: [], limit: 10, buckets: 1 },
    ];

    /** Every pass over one dated statement: its rows, and what the server was sent. */
    async function readAll() {
      const { tenantA } = harness;
      const reads = [];
      for (const pass of PASSES) {
        executor.sent.length = 0;
        const { rows } = await service.executePass({
          project: { id: tenantA.tenantId, lwqlKey: tenantA.rawSecret },
          protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
          sql:
            "SELECT TraceId FROM traces WHERE OccurredAt >= '2026-06-10 12:00:00' " +
            "AND OccurredAt < '2026-06-11 00:00:00'",
          pass,
          isInstantEvalsEnabled: false,
        });
        reads.push({ rows, twinReads: executor.sent.map((sql) => sql.includes(`${TWIN}(`)) });
      }
      return reads;
    }

    /** @scenario "An upgraded deployment without the windowed twin still answers" */
    it("answers the same rows with the twin, without its grant, and without the twin", async () => {
      const { database, restrictedUser } = harness.names;
      const provisioned = await readAll();
      expect(provisioned.map((read) => read.twinReads)).toEqual([[true], [true], [true]]);
      expect(provisioned[1]?.rows.map((row) => row.TraceId)).toEqual([
        "pass-window-1",
        "pass-window-2",
      ]);
      const asWritten = provisioned.map(({ rows }) => ({ rows, twinReads: [true, false] }));

      await harness.applyAsAdmin([`REVOKE SELECT ON ${database}.${TWIN} FROM ${restrictedUser}`]);
      expect(await readAll()).toEqual(asWritten);

      await harness.applyAsAdmin([`DROP VIEW ${database}.${TWIN}`]);
      expect(await readAll()).toEqual(asWritten);
    });
  });
});
