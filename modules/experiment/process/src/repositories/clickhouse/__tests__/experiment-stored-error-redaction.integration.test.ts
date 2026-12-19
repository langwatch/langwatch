/** @vitest-environment node */
/** Spec: modules/experiment/specs/experiment-error-redaction.feature */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import type { StoredErrorRedactionReport } from "@langwatch/evaluation-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteMigratedTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/migrated-clickhouse.harness.ts";
import { ExperimentStoredErrorRedactionService } from "../../../services/experiment-stored-error-redaction.service.ts";
import { ClickHouseExperimentStoredErrorRepository } from "../clickhouse.experiment-stored-error.repository.ts";

const TENANT = `${randomUUID()}-stored-error-redaction`;
const LEAKED = `AuthenticationError: invalid x-api-key sk-ant-api03-${"abcdEFGH1234"}wxyz`;
const REDACTED = "AuthenticationError: invalid x-api-key [redacted]";
const T0 = Date.now() - 60 * 60 * 1000;

const time = (offsetMs: number): string =>
  new Date(T0 + offsetMs).toISOString().replace("T", " ").replace("Z", "");

function item(projectionId: string, overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    ProjectionId: projectionId,
    TenantId: TENANT,
    RunId: "run_1",
    ExperimentId: "experiment_1",
    RowIndex: 0,
    TargetId: "target_1",
    ResultType: "evaluator",
    EvaluatorId: "evaluator_1",
    EvaluationStatus: "error",
    CreatedAt: time(0),
    OccurredAt: time(0),
    _retention_days: 90,
    ...overrides,
  };
}

let ch: ClickHouseClient;

async function latest(projectionId: string) {
  const result = await ch.query({
    query: `
      SELECT TargetError, EvaluationDetails, _retention_days AS retention
      FROM experiment_run_items FINAL
      WHERE TenantId = {tenantId:String} AND RunId = 'run_1' AND ProjectionId = {projectionId:String}
    `,
    query_params: { tenantId: TENANT, projectionId },
    format: "JSONEachRow",
  });
  const rows = (await result.json()) as Record<string, unknown>[];
  return rows[0];
}

async function versionCount(): Promise<number> {
  const result = await ch.query({
    query: "SELECT count() AS n FROM experiment_run_items WHERE TenantId = {tenantId:String}",
    query_params: { tenantId: TENANT },
    format: "JSONEachRow",
  });
  const [row] = (await result.json()) as { n: string }[];
  return Number(row!.n);
}

function sweep(dryRun: boolean, saved: StoredErrorRedactionReport[]) {
  return ExperimentStoredErrorRedactionService.create({
    storedErrors: ClickHouseExperimentStoredErrorRepository.create(
      vendorQueryClient({ vendor: ch, indexes: [] }),
    ),
  }).redact({
    dryRun,
    signal: new AbortController().signal,
    resumeFrom: null,
    save: async (report) => void saved.push(report),
  });
}

describe("given stored experiment results whose errors quote a provider key", () => {
  beforeAll(async () => {
    ({ client: ch } = await startMigratedClickHouse());
    await ch.insert({
      table: "experiment_run_items",
      format: "JSONEachRow",
      values: [
        item("target_leaked", { ResultType: "target", EvaluationStatus: "", TargetError: LEAKED }),
        item("judge_leaked", { EvaluationDetails: LEAKED }),
        item("judge_passed", {
          EvaluationStatus: "processed",
          EvaluationDetails: "token count: 1234, all fine",
        }),
      ],
      clickhouse_settings: { async_insert: 0 },
    });
  }, 300_000);

  afterAll(async () => {
    if (ch) {
      await deleteMigratedTenantRows({
        client: ch,
        tenantId: TENANT,
        tables: ["experiment_run_items"],
      });
    }
  });

  /** @scenario "Batch evaluation errors stored before the fix are redacted by a background step" */
  it("rewrites only the leaked results, keeps their retention, and changes nothing on a second run", async () => {
    const dryRunSaves: StoredErrorRedactionReport[] = [];
    await sweep(true, dryRunSaves);
    expect(dryRunSaves).toEqual([]);
    expect((await latest("target_leaked"))!.TargetError).toBe(LEAKED);

    await sweep(false, []);

    expect((await latest("target_leaked"))!.TargetError).toBe(REDACTED);
    expect((await latest("judge_leaked"))!.EvaluationDetails).toBe(REDACTED);
    expect((await latest("judge_leaked"))!.retention).toBe(90);
    expect((await latest("judge_passed"))!.EvaluationDetails).toBe("token count: 1234, all fine");

    const versions = await versionCount();
    await sweep(false, []);
    expect(await versionCount()).toBe(versions);
  });
});
