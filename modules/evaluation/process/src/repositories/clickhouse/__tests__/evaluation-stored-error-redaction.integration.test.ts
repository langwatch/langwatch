/** @vitest-environment node */
/** Spec: modules/evaluation/specs/evaluation-service.feature */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import type { StoredErrorRedactionReport } from "@langwatch/evaluation-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import { EvaluationStoredErrorRedactionService } from "../../../services/evaluation-stored-error-redaction.service.ts";
import { ClickHouseEvaluationStoredErrorRepository } from "../clickhouse.evaluation-stored-error.repository.ts";

const TENANT = `${randomUUID()}-stored-error-redaction`;
const LEAKED = `Error code: 401 - Incorrect API key provided: sk-proj-${"abcdEFGH1234wxyz"}.`;
const T0 = Date.now() - 60 * 60 * 1000;

const time = (offsetMs: number): string =>
  new Date(T0 + offsetMs).toISOString().replace("T", " ").replace("Z", "");

function run(evaluationId: string, overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    ProjectionId: evaluationId,
    TenantId: TENANT,
    EvaluationId: evaluationId,
    Version: "2025-01-14",
    EvaluatorId: "evaluator_1",
    EvaluatorType: "langevals/llm_boolean",
    Status: "error",
    LastProcessedEventId: "event_1",
    ScheduledAt: time(0),
    CreatedAt: time(0),
    UpdatedAt: time(0),
    LastEventOccurredAt: time(0),
    _retention_days: 90,
    ...overrides,
  };
}

let ch: ClickHouseClient;

async function latest(evaluationId: string) {
  const result = await ch.query({
    query: `
      SELECT Error, ErrorDetails, LastAttemptError, Details, _retention_days AS retention,
        toUnixTimestamp64Milli(CreatedAt) AS createdAt
      FROM evaluation_runs FINAL
      WHERE TenantId = {tenantId:String} AND EvaluationId = {evaluationId:String}
    `,
    query_params: { tenantId: TENANT, evaluationId },
    format: "JSONEachRow",
  });
  const rows = (await result.json()) as Record<string, unknown>[];
  return rows[0];
}

async function versionCount(): Promise<number> {
  const result = await ch.query({
    query: "SELECT count() AS n FROM evaluation_runs WHERE TenantId = {tenantId:String}",
    query_params: { tenantId: TENANT },
    format: "JSONEachRow",
  });
  const [row] = (await result.json()) as { n: string }[];
  return Number(row!.n);
}

function sweep(dryRun: boolean, saved: StoredErrorRedactionReport[]) {
  return EvaluationStoredErrorRedactionService.create({
    storedErrors: ClickHouseEvaluationStoredErrorRepository.create(
      vendorQueryClient({ vendor: ch, indexes: [] }),
    ),
  }).redact({
    dryRun,
    signal: new AbortController().signal,
    resumeFrom: null,
    save: async (report) => void saved.push(report),
  });
}

describe("given stored evaluation runs whose errors quote a provider key", () => {
  beforeAll(async () => {
    ch = await startMigratedClickHouse();
    await ch.insert({
      table: "evaluation_runs",
      format: "JSONEachRow",
      values: [
        run("eval_leaked", { Error: LEAKED, LastAttemptError: LEAKED }),
        run("eval_leaked", { Error: LEAKED, LastAttemptError: LEAKED, UpdatedAt: time(5000) }),
        run("eval_timeout", { Error: "The judge timed out" }),
        run("eval_judged", { Status: "processed", Details: "token count: 1234, all fine" }),
      ],
      clickhouse_settings: { async_insert: 0 },
    });
  }, 300_000);

  afterAll(async () => {
    if (ch) await deleteSeededTenantRows({ client: ch, tenantId: TENANT });
  });

  /** @scenario "Stored evaluator errors written before the fix are redacted by a background step" */
  it("rewrites only the leaked run, keeps its other columns, and changes nothing on a second run", async () => {
    const dryRunSaves: StoredErrorRedactionReport[] = [];
    await sweep(true, dryRunSaves);
    expect(dryRunSaves).toEqual([]);
    expect((await latest("eval_leaked"))!.Error).toBe(LEAKED);

    await sweep(false, []);

    const leaked = await latest("eval_leaked");
    expect(leaked!.Error).toBe("Error code: 401 - Incorrect API key provided: [redacted]");
    expect(leaked!.LastAttemptError).toBe(leaked!.Error);
    expect(leaked!.retention).toBe(90);
    expect(Number(leaked!.createdAt)).toBe(T0);
    expect((await latest("eval_timeout"))!.Error).toBe("The judge timed out");
    expect((await latest("eval_judged"))!.Details).toBe("token count: 1234, all fine");

    const versions = await versionCount();
    await sweep(false, []);
    expect(await versionCount()).toBe(versions);
  });
});
