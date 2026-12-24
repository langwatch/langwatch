/**
 * A keys pass asking for the newest traces, read by a real ClickHouse as the restricted identity
 * over the shipped migrations and views: ids that sort opposite to arrival still answer by time.
 * @see modules/evaluation/specs/online-evaluation-backtest.feature
 * @vitest-environment node
 */
import type { LangWatchQLPassKeyColumn } from "@langwatch/analytics-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_ACCESS_REFUSALS,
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

const START_MS = Date.parse("2026-06-10T00:00:00.000Z");
const MINUTE_MS = 60_000;
const COUNT = 30;
const VIEWS = ["traces", "trace_metrics", "conversations"];

/** An id that sorts opposite to the minute its trace arrived. */
const traceIdOf = (minute: number) => `newest-${String(99 - minute).padStart(2, "0")}`;
const chTime = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

describe("given traces whose ids sort opposite to when they arrived", () => {
  let harness: LangWatchQLClickHouseHarness;
  let service: LangWatchQLService;

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({ suite: "passnewest", facts: "migrated" });
    const { names, factDatabase: facts, tenantA } = harness;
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
    const rows = Array.from({ length: COUNT }, (_, minute) => {
      const at = chTime(START_MS + minute * MINUTE_MS);
      const traceId = traceIdOf(minute);
      return {
        ProjectionId: `${tenantA.tenantId}/${traceId}`,
        TenantId: tenantA.tenantId,
        TraceId: traceId,
        Version: "1",
        OccurredAt: at,
        UpdatedAt: at,
        TraceName: minute === COUNT - 2 ? "other" : "agent",
      };
    });
    await harness.admin.insert({
      table: `${facts}.trace_summaries`,
      format: "JSONEachRow",
      values: rows,
    });
    await harness.admin.insert({
      table: `${facts}.trace_analytics`,
      format: "JSONEachRow",
      values: rows.map((row, minute) => ({ ...row, ConversationId: `c-${minute}` })),
    });

    service = LangWatchQLService.create({
      accessRefusals: TEST_ACCESS_REFUSALS,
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

  const newest = ({
    sql,
    keyColumns = [],
    sinceMinute = 0,
  }: {
    sql: string;
    keyColumns?: readonly LangWatchQLPassKeyColumn[];
    sinceMinute?: number;
  }) =>
    service
      .executePass({
        project: { id: harness.tenantA.tenantId, lwqlKey: harness.tenantA.rawSecret },
        protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
        sql,
        pass: {
          kind: "keys",
          keyColumns,
          limit: 4,
          newestSinceMs: START_MS + sinceMinute * MINUTE_MS,
        },
        window: { fromMs: START_MS },
        isInstantEvalsEnabled: false,
      })
      .then((result) => result.rows);

  describe("when a pass asks for the newest matches of a query that selects no time", () => {
    /** @scenario "The newest matched traces are picked by each trace's own time, not by its id" */
    it("answers the matched traces that arrived last, the latest first, one row each", async () => {
      const rows = await newest({
        sql: "SELECT TraceId, arrayJoin([1, 2]) AS copy FROM traces WHERE TraceName = 'agent'",
      });

      expect(rows.map((row) => row.TraceId)).toEqual([29, 27, 26, 25].map(traceIdOf));
    });

    /** @scenario "The newest matched traces are picked by each trace's own time, not by its id" */
    it("answers only the traces since the start it names", async () => {
      const rows = await newest({ sql: "SELECT TraceId FROM traces", sinceMinute: COUNT - 2 });

      expect(rows.map((row) => row.TraceId)).toEqual([29, 28].map(traceIdOf));
    });

    /** @scenario "The newest matched traces are picked by each trace's own time, not by its id" */
    it("reads each picked trace's conversation with it", async () => {
      const rows = await newest({
        sql: "SELECT TraceId, ConversationId FROM conversations",
        keyColumns: ["ConversationId"],
      });

      expect(rows.map((row) => [row.TraceId, row.ConversationId])).toEqual(
        [29, 28, 27, 26].map((minute) => [traceIdOf(minute), `c-${minute}`]),
      );
    });
  });
});
