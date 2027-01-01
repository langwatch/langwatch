/** @vitest-environment node */
/** Spec: modules/experiment/specs/experiment-error-redaction.feature */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startMigratedClickHouse } from "../../../__tests__/migrated-clickhouse.harness.ts";
import { ClickHouseExperimentStoredErrorRepository } from "../clickhouse.experiment-stored-error.repository.ts";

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
        INSERT INTO experiment_run_items
          (ProjectionId, TenantId, RunId, ExperimentId, RowIndex, TargetId, ResultType,
           TargetError, TraceId, EvaluationStatus, CreatedAt, OccurredAt)
        SELECT leftPad(toString(number), 6, '0'), {tenantId:String},
          concat('run_', leftPad(toString(intDiv(number, least(1000, intDiv({rows:UInt32}, 4)))), 3, '0')), 'x', number, 't', 'target',
          'too many tokens in the request', 'trace', '', now64(3), now64(3) - toIntervalWeek({weeksAgo:UInt8})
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
  const repository = ClickHouseExperimentStoredErrorRepository.create({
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

describe("given a project with experiment results in several weeks", () => {
  beforeAll(async () => {
    ({ client: ch } = await startMigratedClickHouse());
    await seed({ tenantId: LARGE_TENANT, rows: ROWS_PER_LARGE_WEEK });
    await seed({ tenantId: SMALL_TENANT, rows: 450 });
  }, 300_000);

  afterAll(async () => {
    if (!ch) return;
    await ch.command({
      query: "DELETE FROM experiment_run_items WHERE TenantId IN {tenantIds:Array(String)}",
      query_params: { tenantIds: [LARGE_TENANT, SMALL_TENANT] },
    });
  });

  /** @scenario "A page of the stored-error cleanup reads one week from where the last page stopped" */
  it("reads less than the rest of one week for a page in its middle", async () => {
    const { repository: lister } = measured();
    const [week] = await lister.findWeeks({ tenantId: LARGE_TENANT, afterWeek: 0 });
    const { repository, rowsRead } = measured();

    const page = await repository.findRowsWithSecretShapedErrors({
      tenantId: LARGE_TENANT,
      week: week!,
      afterKey: "run_020\n020000",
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
