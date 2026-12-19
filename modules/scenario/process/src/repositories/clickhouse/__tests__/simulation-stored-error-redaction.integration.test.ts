/** @vitest-environment node */
/** Spec: modules/scenario/specs/scenario-error-redaction.feature */
import { randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { DEFAULT_CLICKHOUSE_SETTINGS } from "@langwatch/clickhouse-client";
import {
  migrateTestClickHouseOnce,
  startTestClickHouseEndpoints,
  vendorQueryClient,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";
import type { StoredErrorRedactionReport } from "@langwatch/evaluation-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SimulationStoredErrorRedactionService } from "../../../services/simulation-stored-error-redaction.service.ts";
import { ClickHouseSimulationStoredErrorRepository } from "../clickhouse.simulation-stored-error.repository.ts";

const TENANT = `${randomUUID()}-stored-error-redaction`;
const LEAKED = `Error code: 401 - Incorrect API key provided: sk-proj-${"abcdEFGH1234wxyz"}.`;
const REDACTED = "Error code: 401 - Incorrect API key provided: [redacted]";
const T0 = Date.now() - 60 * 60 * 1000;

const time = (offsetMs: number): string =>
  new Date(T0 + offsetMs).toISOString().replace("T", " ").replace("Z", "");

function run(scenarioRunId: string, overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    ProjectionId: scenarioRunId,
    TenantId: TENANT,
    ScenarioRunId: scenarioRunId,
    ScenarioId: "scenario_1",
    BatchRunId: "batch_1",
    ScenarioSetId: "set_1",
    Version: "v1",
    Status: "ERROR",
    StartedAt: time(0),
    CreatedAt: time(0),
    UpdatedAt: time(0),
    _retention_days: 90,
    ...overrides,
  };
}

let ch: ClickHouseClient;

/** A ClickHouse endpoint on the shipped migrations, without the cluster engines. */
async function startMigratedClickHouse(): Promise<ClickHouseClient> {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "scenario-stored-error-redaction",
    names: ["schema"],
    environment: process.env,
  });
  if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
  await migrateTestClickHouseOnce({
    url: endpoint.url,
    migrate: async () => {
      const previousCluster = process.env.CLICKHOUSE_CLUSTER;
      delete process.env.CLICKHOUSE_CLUSTER;
      try {
        await ClickHouseMigrateTask.createFromConfig({
          config: { buildTime: false, sharedUrl: endpoint.url, privateEndpoints: [] },
        }).execute();
      } finally {
        if (previousCluster !== undefined) process.env.CLICKHOUSE_CLUSTER = previousCluster;
      }
    },
  });
  return createClient({
    url: endpoint.url,
    clickhouse_settings: { ...DEFAULT_CLICKHOUSE_SETTINGS, date_time_input_format: "best_effort" },
  });
}

async function latest(scenarioRunId: string) {
  const result = await ch.query({
    query: `
      SELECT Error, \`Evaluations.Details\` AS details, _retention_days AS retention
      FROM simulation_runs FINAL
      WHERE TenantId = {tenantId:String} AND ScenarioRunId = {scenarioRunId:String}
    `,
    query_params: { tenantId: TENANT, scenarioRunId },
    format: "JSONEachRow",
  });
  const rows = (await result.json()) as Record<string, unknown>[];
  return rows[0];
}

async function versionCount(): Promise<number> {
  const result = await ch.query({
    query: "SELECT count() AS n FROM simulation_runs WHERE TenantId = {tenantId:String}",
    query_params: { tenantId: TENANT },
    format: "JSONEachRow",
  });
  const [row] = (await result.json()) as { n: string }[];
  return Number(row!.n);
}

function sweep(dryRun: boolean, saved: StoredErrorRedactionReport[]) {
  return SimulationStoredErrorRedactionService.create({
    storedErrors: ClickHouseSimulationStoredErrorRepository.create(
      vendorQueryClient({ vendor: ch, indexes: [] }),
    ),
  }).redact({
    dryRun,
    signal: new AbortController().signal,
    resumeFrom: null,
    save: async (report) => void saved.push(report),
  });
}

describe("given stored scenario runs whose errors quote a provider key", () => {
  beforeAll(async () => {
    ch = await startMigratedClickHouse();
    await ch.insert({
      table: "simulation_runs",
      format: "JSONEachRow",
      values: [
        run("run_failed", { Error: LEAKED }),
        run("run_judged", {
          Status: "FAILED",
          "Evaluations.EvaluatorId": ["evaluator_1", "evaluator_2"],
          "Evaluations.Name": ["judge", "tone"],
          "Evaluations.Status": ["error", "passed"],
          "Evaluations.Required": [1, 0],
          "Evaluations.Passed": [null, 1],
          "Evaluations.Score": [null, null],
          "Evaluations.Label": ["", ""],
          "Evaluations.Details": [LEAKED, "token count: 1234, all fine"],
          "Evaluations.CostAmount": [null, null],
          "Evaluations.CostCurrency": ["", ""],
          "Evaluations.InputsJson": ["", ""],
        }),
      ],
      clickhouse_settings: { async_insert: 0 },
    });
  }, 300_000);

  afterAll(async () => {
    if (!ch) return;
    await ch.command({
      query: "ALTER TABLE simulation_runs DELETE WHERE TenantId = {tenantId:String}",
      query_params: { tenantId: TENANT },
    });
    await ch.close();
  });

  /** @scenario "Scenario errors stored before the fix are redacted by a background step" */
  it("rewrites the run error and the errored judge's details only, and nothing on a second run", async () => {
    const dryRunSaves: StoredErrorRedactionReport[] = [];
    await sweep(true, dryRunSaves);
    expect(dryRunSaves).toEqual([]);
    expect((await latest("run_failed"))!.Error).toBe(LEAKED);

    await sweep(false, []);

    expect((await latest("run_failed"))!.Error).toBe(REDACTED);
    expect((await latest("run_failed"))!.retention).toBe(90);
    expect((await latest("run_judged"))!.details).toEqual([
      REDACTED,
      "token count: 1234, all fine",
    ]);

    const versions = await versionCount();
    await sweep(false, []);
    expect(await versionCount()).toBe(versions);
  });
});
