/**
 * Trace views leave out audit runs, a stronger model re-judging a sample, against production
 * schema: the trace list's evaluation summaries read every run but those whose Origin is audit.
 * Spec: modules/evaluation/specs/evaluation-result-columns.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import { MemoryTraceEvaluationRunsRepository } from "../../memory/memory.trace-evaluation-runs.repository.ts";
import { ClickHouseTraceEvaluationRunsRepository } from "../trace-evaluation-runs.repository.ts";
import { authorizedClickHouseFor } from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseConfigured = testClickHouseConfigured();

const run = nanoid();
const tenantId = `test-eval-origin-${run}`;
const traceId = `trace-${run}`;
const at = Date.now() - 60 * 60 * 1000;

let ch: ClickHouseClient;
let repo: ClickHouseTraceEvaluationRunsRepository;

function evaluationRun({ evaluationId, origin }: { evaluationId: string; origin: string | null }) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenantId,
    EvaluationId: evaluationId,
    Version: "v1",
    EvaluatorId: "monitor-1",
    EvaluatorType: "langevals/llm_boolean",
    EvaluatorName: "Task resolved",
    TraceId: traceId,
    IsGuardrail: 0,
    Status: "processed",
    Score: 1,
    Passed: 1,
    Label: null,
    Details: null,
    Error: null,
    ErrorDetails: null,
    LastProcessedEventId: `evt-${nanoid()}`,
    ScheduledAt: new Date(at),
    CreatedAt: new Date(at),
    UpdatedAt: new Date(at),
    LastEventOccurredAt: new Date(at),
    Origin: origin,
  };
}

beforeAll(async () => {
  if (!clickHouseConfigured) return;
  ch = await startMigratedTraceClickHouse();
  repo = ClickHouseTraceEvaluationRunsRepository.create({
    resolveClient: async () => ch,
    clickhouse: authorizedClickHouseFor(ch),
  });
  await ch.insert({
    table: "evaluation_runs",
    values: [
      evaluationRun({ evaluationId: "eval-online", origin: "online" }),
      evaluationRun({ evaluationId: "eval-audit", origin: "audit" }),
      evaluationRun({ evaluationId: "eval-no-origin", origin: null }),
      evaluationRun({ evaluationId: "eval-evaluate", origin: "evaluate" }),
    ],
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
}, 120_000);

afterAll(async () => {
  if (!ch) return;
  await ch.exec({
    query: "ALTER TABLE evaluation_runs DELETE WHERE TenantId = {tenantId:String}",
    query_params: { tenantId },
  });
});

describe.skipIf(!clickHouseConfigured)("evaluation summaries of a trace with an audit run", () => {
  describe("when the trace list reads the trace's evaluation summaries", () => {
    /** @scenario Trace views leave out audit runs */
    it("shows the online run and the run with no origin, never the audit run", async () => {
      const summaries = await repo.findSummariesByTraceIds({
        authorization: ownProof({ projectId: tenantId }),
        traceIds: [traceId],
        since: at - 60_000,
      });

      const shown = summaries.map((summary) => summary.evaluationId);
      expect(shown).toEqual(expect.arrayContaining(["eval-no-origin", "eval-online"]));
      expect(shown).not.toContain("eval-audit");
    });

    /** @scenario Trace views show a plain evaluate call's run */
    it("shows the run of a plain evaluate call", async () => {
      const summaries = await repo.findSummariesByTraceIds({
        authorization: ownProof({ projectId: tenantId }),
        traceIds: [traceId],
        since: at - 60_000,
      });

      expect(summaries.map((summary) => summary.evaluationId).toSorted()).toEqual([
        "eval-evaluate",
        "eval-no-origin",
        "eval-online",
      ]);
    });

    /** @scenario Trace views leave out audit runs */
    it("leaves the audit run out of the memory twin too", async () => {
      const base = {
        tenantId,
        evaluatorId: "monitor-1",
        evaluatorType: "langevals/llm_boolean",
        evaluatorName: null,
        traceId,
        isGuardrail: false,
        status: "processed" as const,
        score: 1,
        passed: true,
        label: null,
        details: null,
        inputs: null,
        error: null,
        errorDetails: null,
        createdAt: at,
        updatedAt: at,
        LastEventOccurredAt: at,
        archivedAt: null,
        scheduledAt: at,
        startedAt: at,
        completedAt: at,
        costId: null,
      };
      const memory = MemoryTraceEvaluationRunsRepository.create({
        runs: [
          { ...base, evaluationId: "eval-online", origin: "online" },
          { ...base, evaluationId: "eval-audit", origin: "audit" },
        ],
      });

      const summaries = await memory.findSummariesByTraceIds({
        authorization: ownProof({ projectId: tenantId }),
        traceIds: [traceId],
        since: at - 60_000,
      });

      expect(summaries.map((summary) => summary.evaluationId)).toEqual(["eval-online"]);
    });
  });
});
