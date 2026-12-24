/** @vitest-environment node */
/** Spec: specs/evaluations/trace-evaluations-read.feature */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import { EvaluationRunClickHouseReadRepository } from "../evaluation-run-read.repository.ts";
import { authorizedClickHouseFor } from "./support/authorized-clickhouse.support.ts";
import { createTraceRemovalsTable } from "./support/trace-removals-table.fixture.ts";

const TENANT = "tenant_dedup";
const TRACE_ID = "trace_dedup_1";

/**
 * The columns the trace-evaluation reads touch, with the shipped types. The
 * engine and sort key matter: the dedup predicate exists because a run is
 * rewritten in place as it progresses.
 */
const CREATE_TABLE = `
  CREATE TABLE evaluation_runs (
    ProjectionId String, TenantId String, EvaluationId String, Version String,
    EvaluatorId String, EvaluatorType LowCardinality(String),
    EvaluatorName Nullable(String), TraceId Nullable(String),
    IsGuardrail UInt8 DEFAULT 0, Status LowCardinality(String),
    Score Nullable(Float64), Passed Nullable(UInt8), Label Nullable(String),
    Details Nullable(String), Inputs Nullable(String), Error Nullable(String),
    ErrorDetails Nullable(String),
    CreatedAt DateTime64(3) DEFAULT now64(3), UpdatedAt DateTime64(3) DEFAULT now64(3),
    ArchivedAt Nullable(DateTime64(3)),
    ScheduledAt DateTime64(3) DEFAULT now64(3), StartedAt Nullable(DateTime64(3)),
    CompletedAt Nullable(DateTime64(3)), CostId Nullable(String),
    Attempts UInt16 DEFAULT 0, LastAttemptAt Nullable(DateTime64(3)),
    LastAttemptError Nullable(String), NextAttemptAt Nullable(DateTime64(3)),
    LastProcessedEventId String, LastEventOccurredAt Nullable(DateTime64(3)),
    IdLayout LowCardinality(Nullable(String)) DEFAULT NULL,
    EvaluatorVersion Nullable(UInt32) DEFAULT NULL,
    Origin LowCardinality(Nullable(String)) DEFAULT NULL,
    Engine LowCardinality(Nullable(String)) DEFAULT NULL,
    JudgedOn LowCardinality(Nullable(String)) DEFAULT NULL,
    Reason Nullable(String) DEFAULT NULL,
    ConversationId Nullable(String) DEFAULT NULL,
    CostUsd Nullable(Float64) DEFAULT NULL,
    JudgeInputTokens Nullable(UInt64) DEFAULT NULL,
    JudgeCacheReadTokens Nullable(UInt64) DEFAULT NULL
  ) ENGINE = ReplacingMergeTree(UpdatedAt)
  PARTITION BY toYearWeek(ScheduledAt)
  ORDER BY (TenantId, EvaluationId)
`;

/**
 * An hour ago, as ClickHouse's DateTime64 text: the by-trace read only looks
 * back seven days, so a fixed date would age out of it.
 */
const SCHEDULED_AT_MS = Date.now() - 60 * 60 * 1000;

function clickHouseTime(offsetMs: number): string {
  return new Date(SCHEDULED_AT_MS + offsetMs).toISOString().replace("T", " ").replace("Z", "");
}

function row(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    ProjectionId: "projection_1",
    TenantId: TENANT,
    EvaluationId: "eval_dedup_1",
    Version: "1",
    EvaluatorId: "evaluator_1",
    EvaluatorType: "custom",
    EvaluatorName: "span evaluation",
    TraceId: TRACE_ID,
    IsGuardrail: 0,
    Status: "scheduled",
    LastProcessedEventId: "event_1",
    ScheduledAt: clickHouseTime(0),
    CreatedAt: clickHouseTime(0),
    UpdatedAt: clickHouseTime(0),
    ...overrides,
  };
}

let client: ClickHouseClient;

describe("given an evaluation whose row was rewritten as it progressed", () => {
  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "evaluation-run-read-dedup",
      names: ["shared"],
      environment: process.env,
    });
    client = createClient({ url: endpoint!.url });
    // The endpoint is reused across runs, so start from an empty table.
    await client.command({ query: "DROP TABLE IF EXISTS evaluation_runs SYNC" });
    await client.command({ query: CREATE_TABLE });
    await createTraceRemovalsTable(client);
    await client.insert({
      table: "evaluation_runs",
      format: "JSONEachRow",
      values: [
        row({}),
        row({
          Status: "processed",
          Score: 1,
          Passed: 1,
          StartedAt: clickHouseTime(1000),
          CompletedAt: clickHouseTime(2000),
          UpdatedAt: clickHouseTime(2500),
        }),
      ],
    });
  }, 120_000);

  afterAll(async () => {
    await client?.close();
  });

  describe("when the trace behind it is read", () => {
    /** @scenario "A rewritten evaluation is not hidden by the read's own column aliases" */
    it("returns it through the by-trace read as well", async () => {
      const repository = EvaluationRunClickHouseReadRepository.create({
        clickhouse: authorizedClickHouseFor(client),
      });

      const result = await repository.findByTraceId({
        authorization: ownProof({ projectId: TENANT }),
        traceId: TRACE_ID,
      });

      expect(result.map((run) => run.status)).toEqual(["processed"]);
    });
  });
});
