/** @vitest-environment node */
/** Spec: modules/scenario/specs/scenario-error-redaction.feature */
import { randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { startMigratedTestClickHouses } from "@langwatch/clickhouse-migrations/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseSimulationStoredErrorRepository } from "../clickhouse.simulation-stored-error.repository.ts";

const LARGE_TENANT = `${randomUUID()}-stored-error-pages-large`;
const SMALL_TENANT = `${randomUUID()}-stored-error-pages-small`;
const ROWS_PER_LARGE_WEEK = 60_000;
const WEEKS = 3;
const LIMIT = 200;

let ch: ClickHouseClient;

/** Rows whose error matches the key-shaped prefilter, the same keys in each of `WEEKS` weeks. */
async function seed({ tenantId, rows }: { tenantId: string; rows: number }): Promise<void> {
  for (let weeksAgo = 1; weeksAgo <= WEEKS; weeksAgo++) {
    await ch.command({
      query: `
        INSERT INTO simulation_runs
          (ProjectionId, TenantId, ScenarioRunId, ScenarioId, BatchRunId, ScenarioSetId, Version, Status,
           Error, StartedAt, CreatedAt, UpdatedAt)
        SELECT leftPad(toString(number), 6, '0'), {tenantId:String}, leftPad(toString(number), 6, '0'), 's', 'b', 'set', 'v', 'ERROR', 'too many tokens in the request',
          now64(3) - toIntervalWeek({weeksAgo:UInt8}), now64(3), now64(3)
        FROM numbers({rows:UInt32})
      `,
      query_params: { tenantId, rows, weeksAgo },
      clickhouse_settings: { async_insert: 0, max_threads: 1 },
    });
  }
}

/** The repository, and the rows ClickHouse read for every statement it sent. */
function measured() {
  const comment = randomUUID();
  const client = vendorQueryClient({ vendor: ch, indexes: [] });
  const repository = ClickHouseSimulationStoredErrorRepository.create({
    client: {
      query: (request) =>
        client.query({ ...request, settings: { ...request.settings, log_comment: comment } }),
      command: (request) => client.command(request),
      mutate: (request) => client.mutate(request),
      insert: (request) => client.insert(request),
    },
  });
  const rowsRead = async (): Promise<number> => {
    await ch.command({ query: "SYSTEM FLUSH LOGS" });
    const result = await ch.query({
      query: `
        SELECT toUInt32(sum(read_rows)) AS n FROM system.query_log
        WHERE type = 'QueryFinish' AND log_comment = {comment:String} AND event_date >= today() - 1
      `,
      query_params: { comment },
      format: "JSONEachRow",
    });
    return ((await result.json()) as { n: number }[])[0]!.n;
  };
  return { repository, rowsRead };
}

describe("given a project with scenario runs in several weeks", () => {
  beforeAll(async () => {
    const [endpoint] = await startMigratedTestClickHouses({
      suite: "scenario-stored-error-pages",
      names: ["schema"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
    ch = createClient({ url: endpoint.url });
    await seed({ tenantId: LARGE_TENANT, rows: ROWS_PER_LARGE_WEEK });
    await seed({ tenantId: SMALL_TENANT, rows: 450 });
  }, 300_000);

  afterAll(async () => {
    if (!ch) return;
    await ch.command({
      query: "DELETE FROM simulation_runs WHERE TenantId IN {tenantIds:Array(String)}",
      query_params: { tenantIds: [LARGE_TENANT, SMALL_TENANT] },
    });
    await ch.close();
  });

  /** @scenario "A page of the stored-error cleanup reads one week from where the last page stopped" */
  it("reads less than the rest of one week for a page in its middle", async () => {
    const { repository: lister } = measured();
    const [week] = await lister.findWeeks({ tenantId: LARGE_TENANT, afterWeek: 0 });
    const { repository, rowsRead } = measured();

    const page = await repository.findRowsWithSecretShapedErrors({
      tenantId: LARGE_TENANT,
      week: week!,
      afterKey: "020000",
      limit: LIMIT,
    });

    expect(page.rows).toHaveLength(LIMIT);
    expect(page.nextKey).toBe(page.rows.at(-1)!.key);
    expect(await rowsRead()).toBeLessThan(ROWS_PER_LARGE_WEEK / 2 + 10_000);
  });

  it("walks every key of every week once, in the table's order", async () => {
    const { repository } = measured();
    const weeks = await repository.findWeeks({ tenantId: SMALL_TENANT, afterWeek: 0 });
    const walked: string[] = [];
    for (const week of weeks) {
      let afterKey: string | null = "";
      while (afterKey !== null) {
        const page = await repository.findRowsWithSecretShapedErrors({
          tenantId: SMALL_TENANT,
          week,
          afterKey,
          limit: LIMIT,
        });
        walked.push(...page.rows.map((row) => `${week}/${row.key}`));
        afterKey = page.nextKey;
      }
    }

    expect(weeks).toHaveLength(WEEKS);
    expect(walked).toHaveLength(WEEKS * 450);
    expect(new Set(walked).size).toBe(WEEKS * 450);
    expect(walked).toEqual(walked.toSorted());
  });
});
