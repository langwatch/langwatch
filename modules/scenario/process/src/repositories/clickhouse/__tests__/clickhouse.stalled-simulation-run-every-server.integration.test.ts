/** @vitest-environment node */
/** Spec: modules/scenario/specs/close-stalled-runs-step.feature */
import { randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { routedTestQueryClient } from "@langwatch/clickhouse-client/testing";
import { startMigratedTestClickHouses } from "@langwatch/clickhouse-migrations/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  BACKFILL_STALE_THRESHOLD_MS,
  type StalledRunsFound,
} from "../../stalled-simulation-run.repository.ts";
import { ClickHouseStalledSimulationRunRepository } from "../clickhouse.stalled-simulation-run.repository.ts";

const PLACEMENT = "placement_test";
const RUN = randomUUID();
const sharedTenant = `${RUN}-stalled-shared`;
const placedTenant = `${RUN}-stalled-placed`;
const NOW = Date.now();
const TWO_DAYS_AGO = new Date(NOW - 48 * 60 * 60_000).toISOString();

const databases: ClickHouseClient[] = [];
let sharedUrl: string;
let placementUrl: string;

async function storeStalledRuns({
  url,
  runs,
}: {
  url: string;
  runs: readonly { tenantId: string; scenarioRunId: string; finishedAt?: string }[];
}) {
  const client = createClient({
    url,
    clickhouse_settings: { date_time_input_format: "best_effort" },
  });
  databases.push(client);
  await client.insert({
    table: "simulation_runs",
    format: "JSONEachRow",
    values: runs.map(({ tenantId, scenarioRunId, finishedAt = null }) => ({
      ProjectionId: scenarioRunId,
      TenantId: tenantId,
      ScenarioRunId: scenarioRunId,
      ScenarioId: "scenario_1",
      BatchRunId: "batch_1",
      ScenarioSetId: "set_1",
      Version: "v1",
      Status: finishedAt === null ? "IN_PROGRESS" : "SUCCESS",
      StartedAt: TWO_DAYS_AGO,
      CreatedAt: TWO_DAYS_AGO,
      UpdatedAt: finishedAt ?? TWO_DAYS_AGO,
      FinishedAt: finishedAt,
    })),
    clickhouse_settings: { async_insert: 0 },
  });
}

/** The sweep of a process whose placement is at `placedAt`, as this suite's own runs. */
async function sweep({ placedAt }: { placedAt: string }): Promise<StalledRunsFound> {
  const { client, close } = routedTestQueryClient({
    sharedUrl,
    privateUrls: { [PLACEMENT]: placedAt },
    directory: {
      organizationForTenant: async (tenantId) =>
        tenantId === placedTenant ? "org-placed" : "org-shared",
      recordedPrivateDataplaneOf: async (organizationId) => ({
        clickhouseLabel: organizationId === "org-placed" ? PLACEMENT : null,
        s3Label: null,
      }),
    },
  });
  try {
    const { runs, everyServerRead } = await ClickHouseStalledSimulationRunRepository.create(
      client,
    ).findStalledRuns({ now: NOW, thresholdMs: BACKFILL_STALE_THRESHOLD_MS });
    return { runs: runs.filter(({ tenantId }) => tenantId.startsWith(RUN)), everyServerRead };
  } finally {
    await close();
  }
}

const idsOf = ({ runs }: StalledRunsFound) =>
  runs.map(({ tenantId, scenarioRunId }) => `${tenantId}/${scenarioRunId}`).toSorted();

describe("given stalled runs on the shared server and on a placement's database", () => {
  beforeAll(async () => {
    const [shared, placement] = await startMigratedTestClickHouses({
      suite: "scenario-stalled-every-server",
      names: ["shared", "placement"],
      environment: process.env,
    });
    if (!shared || !placement) throw new Error("The suite needs two ClickHouse databases");
    sharedUrl = shared.url;
    placementUrl = placement.url;
    await storeStalledRuns({
      url: sharedUrl,
      runs: [
        { tenantId: sharedTenant, scenarioRunId: "run_shared" },
        { tenantId: placedTenant, scenarioRunId: "run_on_both" },
        { tenantId: placedTenant, scenarioRunId: "run_finished_there" },
      ],
    });
    await storeStalledRuns({
      url: placementUrl,
      runs: [
        { tenantId: placedTenant, scenarioRunId: "run_placed" },
        {
          tenantId: placedTenant,
          scenarioRunId: "run_finished_there",
          finishedAt: new Date(NOW).toISOString(),
        },
        { tenantId: placedTenant, scenarioRunId: "run_on_both" },
      ],
    });
  }, 300_000);

  afterAll(async () => {
    for (const database of databases) {
      await database.command({
        query: "ALTER TABLE simulation_runs DELETE WHERE startsWith(TenantId, {run:String})",
        query_params: { run: RUN },
      });
      await database.close();
    }
  });

  /** @scenario "Stalled runs on a placement's database are found" */
  /** @scenario "The copy of a run that a move left behind is not closed" */
  it("finds the runs of both, and a run stored on both once", async () => {
    const found = await sweep({ placedAt: placementUrl });

    expect(found.everyServerRead).toBe(true);
    expect(idsOf(found)).toEqual([
      `${placedTenant}/run_on_both`,
      `${placedTenant}/run_placed`,
      `${sharedTenant}/run_shared`,
    ]);
  });

  /** @scenario "A ClickHouse server that does not answer does not hide the others' stalled runs" */
  it("finds the shared server's runs and says that one server was not read", async () => {
    const found = await sweep({ placedAt: "http://127.0.0.1:1/placement" });

    expect(found.everyServerRead).toBe(false);
    expect(idsOf(found)).toEqual([`${sharedTenant}/run_shared`]);
  });
});
