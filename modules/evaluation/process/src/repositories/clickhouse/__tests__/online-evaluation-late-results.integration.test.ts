/**
 * @vitest-environment node
 * The day a late trace's result is stored on: the reported event of a run judged now on a trace
 * that ended 30 hours ago, folded and written to the migrated `evaluation_runs`.
 * @see modules/evaluation/specs/online-evaluation-late-traces.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import {
  evaluationReportedEventSchema,
  type EvaluationRunData,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import type { FoldProjectionStore } from "@langwatch/eventing";
import { generate } from "@langwatch/ksuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ErasedTraces } from "../../../__tests__/support/erased-traces.fixture.ts";
import { buildExecuteCommand } from "../../../__tests__/support/evaluation-execution.fixtures.ts";
import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import { EvaluationRunFoldProjection } from "../../../eventing/evaluation-run.projection.ts";
import { EvaluationErasedTraceService } from "../../../services/evaluation-erased-trace.service.ts";
import { EvaluationReportedEventService } from "../../../services/evaluation-reported-event.service.ts";
import { EvaluationRunClickHouseWriteRepository } from "../evaluation-run-write.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const HOUR_MS = 60 * 60 * 1000;
const tenantId = `test-late-results-${generate("test").toString()}`;
const NOW = Date.now();

describe.skipIf(!clickHouseUrl)("the day a late trace's result is stored on", () => {
  let clickHouse: ClickHouseClient;

  /** Hours between the stored `ScheduledAt` and now, for a run judged now. */
  async function storedHoursAgo(run: Partial<ExecuteEvaluationCommandData>) {
    const evaluationId = generate("eval").toString();
    const data = {
      ...buildExecuteCommand({ occurredAt: NOW }).data,
      tenantId,
      evaluationId,
      ...run,
    };
    const [event] = await EvaluationReportedEventService.create({
      inputsOffload: { offload: async ({ inputs }) => inputs },
      erasedTraces: EvaluationErasedTraceService.create({ traces: new ErasedTraces().api }),
    }).emit(data, { status: "processed", passed: true, inputs: {} });
    const store: FoldProjectionStore<EvaluationRunData> = {
      get: async () => ({ kind: "empty" as const }),
      store: async () => {},
    };
    const projection = EvaluationRunFoldProjection.create({ store });
    const folded = projection.handleEvaluationReported(
      evaluationReportedEventSchema.parse(event),
      projection.init(),
    );
    await EvaluationRunClickHouseWriteRepository.create({
      resolveClient: async () => clickHouse as never,
    }).upsert({
      data: { ...folded, createdAt: NOW, updatedAt: NOW, LastEventOccurredAt: NOW },
      tenantId,
    });
    const result = await clickHouse.query({
      query:
        "SELECT toUnixTimestamp64Milli(ScheduledAt) AS at FROM evaluation_runs " +
        "WHERE TenantId = {tenantId:String} AND EvaluationId = {evaluationId:String}",
      query_params: { tenantId, evaluationId },
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ at: string }>();
    return (NOW - Number(row?.at)) / HOUR_MS;
  }

  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
  }, 180_000);

  afterAll(async () => {
    if (clickHouse) await deleteSeededTenantRows({ client: clickHouse, tenantId });
  });

  /** @scenario "A batch item's result is stored on its window's day" */
  it("stores a trace-level result on the trace's day", async () => {
    expect(await storedHoursAgo({ spanEndedAt: NOW - 30 * HOUR_MS })).toBe(30);
  });

  /** @scenario "A batch item's result is stored on its window's day" */
  it("stores a batch result on its window's day", async () => {
    const batch = { periodStartMs: NOW - 40 * HOUR_MS, periodEndMs: NOW - 16 * HOUR_MS };
    expect(await storedHoursAgo({ batch })).toBeCloseTo(16 + 1 / HOUR_MS, 8);
  });
});
