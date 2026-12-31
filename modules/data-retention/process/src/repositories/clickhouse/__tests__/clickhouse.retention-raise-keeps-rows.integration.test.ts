/**
 * @vitest-environment node
 * @see modules/data-retention/specs/retention-rewrite-hold.feature
 * A raise over parts that mix live rows with rows past their date, the delete rule being on.
 */
import { RETENTION_TABLE_CATEGORY_MAP } from "@langwatch/data-retention-contract/retention-tables";
import { generate } from "@langwatch/ksuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createScratchClickHouse,
  type ScratchClickHouse,
  scratchClickHouseUrl,
} from "../../../__tests__/support/clickhouse-scratch.fixture.ts";
import { ClickHouseRetroactiveRetentionRepository } from "../clickhouse.retroactive-retention.repository.ts";

const raised = `project-${generate("test").toString()}`;
const neighbour = `project-${generate("test").toString()}`;
const TABLE = "stored_spans";
const OLD_DAYS = 49;
const NEW_DAYS = 371;
const LIVE_AGES = [0, 10, 48];
const OVERDUE_AGES = [51, 200];

let scratch: ScratchClickHouse;

async function rows<Row>(query: string): Promise<Row[]> {
  return (await scratch.scoped.query({ query, format: "JSONEachRow" })).json<Row>();
}

describe.skipIf(!scratchClickHouseUrl)("A raise on a table that deletes rows by date", () => {
  beforeAll(async () => {
    if (!scratchClickHouseUrl) throw new Error("no ClickHouse server configured");
    scratch = await createScratchClickHouse({
      url: scratchClickHouseUrl,
      prefix: "test_retention_raise",
    });
    for (const table of new Set(["event_log", ...Object.keys(RETENTION_TABLE_CATEGORY_MAP)])) {
      await scratch.scoped.command({
        query:
          `CREATE TABLE ${table} (TenantId String, AggregateType LowCardinality(String), ` +
          "AggregateId String DEFAULT '', EventType LowCardinality(String), " +
          "At DateTime, AgeDays UInt32, _retention_days UInt16) " +
          "ENGINE = MergeTree PARTITION BY tuple() ORDER BY (TenantId, AgeDays) " +
          "TTL IF(_retention_days > 0, At + toIntervalDay(_retention_days), " +
          "toDateTime('2106-01-01')) DELETE",
      });
    }
    // Overdue rows stay until the raise reaches them, as they do between two passes of the rule.
    await scratch.scoped.command({ query: `SYSTEM STOP TTL MERGES ${TABLE}` });
    const now = Math.floor(Date.now() / 1000);
    await scratch.scoped.insert({
      table: TABLE,
      format: "JSONEachRow",
      values: [raised, neighbour].flatMap((TenantId) =>
        [...LIVE_AGES, ...OVERDUE_AGES].map((AgeDays) => ({
          TenantId,
          AgeDays,
          At: now - AgeDays * 86_400,
          _retention_days: OLD_DAYS,
        })),
      ),
    });
  });

  afterAll(async () => {
    await scratch?.drop();
  });

  /** @scenario "A raise keeps every row that is not past its old date" */
  it("keeps every live row of both projects of the part, the raised one's on the new period", async () => {
    const parts = await rows<{ rows: string }>(
      `SELECT rows FROM system.parts WHERE database = currentDatabase() AND table = '${TABLE}' AND active`,
    );
    expect(parts.map((part) => Number(part.rows))).toEqual([
      2 * (LIVE_AGES.length + OVERDUE_AGES.length),
    ]);

    await ClickHouseRetroactiveRetentionRepository.create({
      clickhouse: scratch.queryClient,
    }).raiseRetention({ projectId: raised, category: "traces", newRetentionDays: NEW_DAYS });

    const live = await rows<{ TenantId: string; age: number; days: number }>(
      "SELECT TenantId, toUInt32(AgeDays) AS age, toUInt32(_retention_days) AS days " +
        `FROM ${TABLE} WHERE AgeDays < ${OLD_DAYS} ORDER BY TenantId, age`,
    );
    const kept = (projectId: string) => live.filter((row) => row.TenantId === projectId);
    expect(kept(raised).map(({ age, days }) => ({ age, days }))).toEqual(
      LIVE_AGES.map((age) => ({ age, days: NEW_DAYS })),
    );
    expect(kept(neighbour).map(({ age, days }) => ({ age, days }))).toEqual(
      LIVE_AGES.map((age) => ({ age, days: OLD_DAYS })),
    );
  });
});
