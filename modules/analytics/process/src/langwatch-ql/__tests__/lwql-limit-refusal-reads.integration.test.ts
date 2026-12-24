/**
 * @vitest-environment node
 * A read refused on a lowered profile ceiling (the shipped access model, re-run) reaches the
 * caller through the shipped service, executor and mapper carrying the views it read.
 * @see specs/lwql/query-errors.feature
 */
import {
  QueryMemoryExceededError,
  QueryScanLimitExceededError,
} from "@langwatch/analytics-contract";
import {
  DEFAULT_LWQL_RESOURCE_LIMITS,
  type LangWatchQLResourceLimits,
} from "@langwatch/analytics-contract/langwatch-ql-limits";
import { HandledError } from "@langwatch/handled-error";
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
  TENANT_A,
} from "./lwql-clickhouse-harness.ts";

const VIEWS = LWQL_VIEW_CATALOG.filter((view) => view.name === "traces");
const TENANT = TENANT_A.tenantId;
const ROWS = 2_000;
/** One key of the wide map, with no bound on the view's time column. */
const UNBOUNDED_ATTRIBUTE_READ =
  "SELECT Attributes['laze.agent.name'] AS agent, count() AS n FROM traces GROUP BY agent";

describe("given a traces read refused on a lowered profile ceiling", () => {
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;

  const refusalOf = async (limits: LangWatchQLResourceLimits): Promise<HandledError> => {
    await harness.applyAccessModel({ views: VIEWS, limits });
    const service = LangWatchQLService.create({
      accessRefusals: TEST_ACCESS_REFUSALS,
      runTelemetry: TEST_RUN_TELEMETRY,
      placement: ADMIT_EVERY_PLACEMENT,
      executor,
      database: harness.names.database,
      views: VIEWS,
    });
    const error = await service
      .executeForProjects({
        projects: [{ id: TENANT, lwqlKey: TENANT_A.rawSecret }],
        protections: {
          catalogue: EVERY_CATALOGUE_PERMISSION,
          canSeeCosts: true,
          canSeeCapturedInput: true,
          canSeeCapturedOutput: true,
        },
        sql: UNBOUNDED_ATTRIBUTE_READ,
      })
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
    if (!(error instanceof HandledError)) throw new Error(`expected a refusal: ${String(error)}`);
    return error;
  };

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "limit_refusal_reads",
      facts: "migrated",
      server: "native-when-configured",
    });
    const { names, factDatabase: facts } = harness;
    await harness.applyAsAdmin([
      ...LangWatchQLViewProvisioningService.create().setupStatements({
        names,
        sourceDatabase: facts,
        views: VIEWS,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
      `INSERT INTO ${facts}.trace_summaries (ProjectionId, TenantId, TraceId, Version, OccurredAt, ` +
        `CreatedAt, UpdatedAt, TraceName, Attributes, _retention_days) ` +
        `SELECT concat('t-', toString(number)), '${TENANT}', concat('t-', toString(number)), '1', ` +
        `now64(3) - toIntervalSecond(number), now64(3) - toIntervalSecond(number), now64(3), ` +
        `'trace', map('laze.agent.name', concat('agent-', toString(number % 7)), ` +
        `'padding', repeat('x', 512)), 0 FROM numbers(${ROWS})`,
    ]);
    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database: names.database,
        tenantSetting: names.tenantSetting,
      },
    });
  }, 600_000);

  afterAll(async () => {
    await executor?.close();
    await harness?.stop();
  });

  /** @scenario "A memory refusal names the views it read and leads with the hint for their window" */
  it("returns query_memory_exceeded at 422 naming traces, its window and Attributes", async () => {
    const error = await refusalOf({
      ...DEFAULT_LWQL_RESOURCE_LIMITS,
      maxMemoryUsageBytes: 1_000_000,
      maxBytesBeforeExternalGroupBy: 0,
      maxBytesBeforeExternalSort: 0,
    });

    expect(error).toBeInstanceOf(QueryMemoryExceededError);
    expect(error.httpStatus).toBe(422);
    expect(error.retryable).toBe(false);
    expect(error.meta.reads).toEqual([
      { view: "traces", timeColumn: "OccurredAt", window: "none", wideColumns: ["Attributes"] },
    ]);
    expect(error.tips[0]).toMatch(/^traces was read with no lower bound on OccurredAt/);
  });

  /** @scenario "Scan and time refusals carry the same reads" */
  it("returns query_scan_limit_exceeded carrying the same reads", async () => {
    const error = await refusalOf({ ...DEFAULT_LWQL_RESOURCE_LIMITS, maxRowsToRead: 1 });

    expect(error).toBeInstanceOf(QueryScanLimitExceededError);
    expect(error.meta.reads).toEqual([
      { view: "traces", timeColumn: "OccurredAt", window: "none", wideColumns: ["Attributes"] },
    ]);
  });
});
