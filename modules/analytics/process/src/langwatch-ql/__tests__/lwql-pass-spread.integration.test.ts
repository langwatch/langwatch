/**
 * A keys pass in spread order, read by a real ClickHouse as the restricted identity over the
 * shipped migrations and views: a day of traffic whose trace ids sort by time, paged up to a cap
 * a tenth of its size, yields traces from across the day, the same ones on every read (ADR-261).
 * @see modules/evaluation/specs/online-evaluation-batch-level.feature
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

const DAY_START_MS = Date.parse("2026-06-10T00:00:00.000Z");
const HOUR_MS = 3_600_000;
const PER_HOUR = 10;
const CAP = 24;
const PAGE = 8;
const VIEWS = ["traces"];

/** A trace id that sorts by its hour, as ids carrying a timestamp do. */
const traceIdOf = (hour: number, n: number) =>
  `spread-${String(hour).padStart(2, "0")}-${String(n).padStart(2, "0")}`;
const hourOf = (traceId: string) => Number(traceId.split("-")[1]);
const chTime = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

describe("given a day of traces whose ids sort by the hour they arrived", () => {
  let harness: LangWatchQLClickHouseHarness;
  let service: LangWatchQLService;

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({ suite: "passspread", facts: "migrated" });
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
    await harness.admin.insert({
      table: `${facts}.trace_summaries`,
      format: "JSONEachRow",
      values: Array.from({ length: 24 * PER_HOUR }, (_, index) => {
        const hour = Math.floor(index / PER_HOUR);
        const at = chTime(DAY_START_MS + hour * HOUR_MS + (index % PER_HOUR) * 60_000);
        const traceId = traceIdOf(hour, index % PER_HOUR);
        return {
          ProjectionId: `${tenantA.tenantId}/${traceId}`,
          TenantId: tenantA.tenantId,
          TraceId: traceId,
          Version: "1",
          OccurredAt: at,
          UpdatedAt: at,
        };
      }),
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

  /** Pages the day's keys up to the cap, as a batch window does, in the order asked for. */
  async function pageToCap(order: "spread" | undefined): Promise<string[]> {
    const { tenantA } = harness;
    const picked: string[] = [];
    let after: string | undefined;
    while (picked.length < CAP) {
      const result = await service.executePass({
        project: { id: tenantA.tenantId, lwqlKey: tenantA.rawSecret },
        protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
        sql: "SELECT TraceId FROM traces",
        pass: {
          kind: "keys",
          keyColumns: [],
          limit: Math.min(PAGE, CAP - picked.length),
          ...(order ? { order } : {}),
          ...(after === undefined ? {} : { after: { traceId: after, spanId: null } }),
        },
        window: { fromMs: DAY_START_MS },
        isInstantEvalsEnabled: false,
      });
      const ids = result.rows.map((row) => String(row.TraceId));
      if (ids.length === 0) break;
      picked.push(...ids);
      after = ids.at(-1);
    }
    return picked;
  }

  describe("when a capped window pages its keys in spread order", () => {
    /** @scenario "A capped window judges items from the whole window, not only its start" */
    it("picks traces from across the day, and the same ones on every read", async () => {
      const picked = await pageToCap("spread");
      const hours = picked.map(hourOf);

      expect(picked).toHaveLength(CAP);
      expect(new Set(picked).size).toBe(CAP);
      expect(hours.filter((hour) => hour < 12).length).toBeGreaterThanOrEqual(6);
      expect(hours.filter((hour) => hour >= 12).length).toBeGreaterThanOrEqual(6);
      expect(Math.max(...hours) - Math.min(...hours)).toBeGreaterThanOrEqual(18);
      await expect(pageToCap("spread")).resolves.toEqual(picked);
    });
  });

  describe("when the newest traces are asked for", () => {
    /** @scenario "The newest matches are listed first" */
    it("answers the last hour's traces, newest first, each once", async () => {
      const { tenantA } = harness;
      const result = await service.executePass({
        project: { id: tenantA.tenantId, lwqlKey: tenantA.rawSecret },
        protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
        sql:
          "SELECT TraceId, arrayJoin([1, 2]) AS twice, OccurredAt AS lwql_row_time FROM traces " +
          "WHERE TraceId != ''",
        pass: { kind: "newest", limit: 3 },
        window: { fromMs: DAY_START_MS },
        isInstantEvalsEnabled: false,
      });

      expect(result.rows.map((row) => row.TraceId)).toEqual([
        traceIdOf(23, 9),
        traceIdOf(23, 8),
        traceIdOf(23, 7),
      ]);
    });
  });

  describe("when the same window pages its keys in id order", () => {
    /** @scenario "A capped window judges items from the whole window, not only its start" */
    it("picks only the first hours, which is what the spread order avoids", async () => {
      const hours = (await pageToCap(undefined)).map(hourOf);

      expect(Math.max(...hours)).toBeLessThan(3);
    });
  });
});
