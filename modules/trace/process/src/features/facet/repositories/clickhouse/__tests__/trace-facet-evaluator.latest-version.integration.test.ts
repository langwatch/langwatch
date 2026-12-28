/**
 * @vitest-environment node
 * The evaluator drilldown on a migrated ClickHouse counts each evaluation by its latest version.
 * Spec: modules/trace/specs/evaluator-drilldown-skipped.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../../../../__tests__/support/authorization-proofs.fixture.ts";
import { authorizedClickHouseFor } from "../../../../../repositories/clickhouse/__tests__/support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "../../../../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { TraceListClickHouseRepository } from "../../../../../repositories/clickhouse/trace-list.repository.ts";
import { EVALUATOR_FACET } from "../clickhouse.trace-facet-evaluator.repository.ts";

const configured = testClickHouseConfigured();
const tenantId = `test-eval-facet-latest-${nanoid()}`;
const twoWeeksTenantId = `test-eval-facet-weeks-${nanoid()}`;
const DAY_MS = 24 * 60 * 60 * 1000;
const scheduledAt = Date.now() - 60 * 60 * 1000;
const timeRange = { from: scheduledAt - 60_000, to: scheduledAt + 60_000 };

let ch: ClickHouseClient;

function evaluationVersion({
  status,
  passed,
  updatedAt,
  tenant = tenantId,
  scheduled = scheduledAt,
}: {
  status: "skipped" | "processed";
  passed: 0 | 1 | null;
  updatedAt: number;
  tenant?: string;
  scheduled?: number;
}) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenant,
    EvaluationId: "eval-1",
    Version: "v1",
    EvaluatorId: "monitor-1",
    EvaluatorType: "langevals/llm_boolean",
    EvaluatorName: "Task resolved",
    TraceId: "trace-1",
    IsGuardrail: 0,
    Status: status,
    Score: null,
    Passed: passed,
    Label: null,
    Details: null,
    Error: null,
    ErrorDetails: null,
    LastProcessedEventId: `evt-${nanoid()}`,
    ScheduledAt: new Date(scheduled),
    CreatedAt: new Date(scheduled),
    UpdatedAt: new Date(updatedAt),
    LastEventOccurredAt: new Date(updatedAt),
  };
}

beforeAll(async () => {
  if (!configured) return;
  ch = await startMigratedTraceClickHouse();
  await ch.insert({
    table: "evaluation_runs",
    values: [
      evaluationVersion({ status: "skipped", passed: null, updatedAt: scheduledAt }),
      evaluationVersion({ status: "processed", passed: 1, updatedAt: scheduledAt + 5_000 }),
      evaluationVersion({
        tenant: twoWeeksTenantId,
        scheduled: scheduledAt - 10 * DAY_MS,
        status: "skipped",
        passed: null,
        updatedAt: scheduledAt - 10 * DAY_MS,
      }),
      evaluationVersion({
        tenant: twoWeeksTenantId,
        status: "processed",
        passed: 1,
        updatedAt: scheduledAt + 5_000,
      }),
    ],
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
}, 120_000);

afterAll(async () => {
  if (!ch) return;
  await ch.exec({
    query: "ALTER TABLE evaluation_runs DELETE WHERE TenantId IN ({tenantIds:Array(String)})",
    query_params: { tenantIds: [tenantId, twoWeeksTenantId] },
  });
});

describe.skipIf(!configured)("the evaluator facet over two stored versions", () => {
  describe("when an evaluation was stored as skipped and later as passed", () => {
    /** @scenario "The drilldown counts each evaluation once, by its latest result" */
    it("counts only the passed version", async () => {
      const repo = TraceListClickHouseRepository.create({
        clickhouse: authorizedClickHouseFor(ch),
      });

      const result = await repo.findCategoricalFacetRaw({
        authorization: ownProof({ projectId: tenantId }),
        query: EVALUATOR_FACET.queryBuilder({ timeRange, limit: 10, offset: 0 }),
      });

      expect(result.values).toHaveLength(1);
      expect(result.values[0]).toMatchObject({
        value: "monitor-1",
        count: 1,
        aggregates: { passedCount: 1, skippedCount: 0, failedCount: 0 },
      });
    });
  });

  describe("when the older version is stored in an earlier week", () => {
    /** @scenario "An evaluation stored in two weeks is counted once" */
    it("counts only the latest version", async () => {
      const repo = TraceListClickHouseRepository.create({
        clickhouse: authorizedClickHouseFor(ch),
      });

      const result = await repo.findCategoricalFacetRaw({
        authorization: ownProof({ projectId: twoWeeksTenantId }),
        query: EVALUATOR_FACET.queryBuilder({
          timeRange: { from: scheduledAt - 14 * DAY_MS, to: timeRange.to },
          limit: 10,
          offset: 0,
        }),
      });

      expect(result.values).toHaveLength(1);
      expect(result.values[0]).toMatchObject({
        value: "monitor-1",
        count: 1,
        aggregates: { passedCount: 1, skippedCount: 0, failedCount: 0 },
      });
    });
  });
});
