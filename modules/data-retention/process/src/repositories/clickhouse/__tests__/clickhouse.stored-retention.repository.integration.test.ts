/**
 * @vitest-environment node
 * One read of stored stamps split over a table's partitions, and one stopped at its time limit.
 * Runs on a scratch database.
 * @see modules/data-retention/specs/stored-retention-count.feature
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createScratchClickHouse,
  scratchClickHouseUrl,
  type ScratchClickHouse,
} from "../../../__tests__/support/clickhouse-scratch.fixture.ts";
import { mergedStampRows } from "../../../rules/stored-retention-count.rules.ts";
import {
  StoredRetentionReadOverLimitError,
  type StoredRetentionStampRow,
} from "../../stored-retention.repository.ts";
import { ClickHouseStoredRetentionRepository } from "../clickhouse.stored-retention.repository.ts";

const DAY_MS = 86_400_000;
const NOW = Date.now();
const PROJECT = "project-1";

describe.skipIf(!scratchClickHouseUrl)("reading stored stamps over ClickHouse", () => {
  let clickhouse: ScratchClickHouse;
  let stored: ClickHouseStoredRetentionRepository;

  beforeAll(async () => {
    clickhouse = await createScratchClickHouse({
      url: scratchClickHouseUrl ?? "",
      prefix: "test_stored_retention_read",
    });
    stored = ClickHouseStoredRetentionRepository.create({ clickhouse: clickhouse.queryClient });
  }, 120_000);

  afterAll(async () => {
    await clickhouse?.drop();
  });

  it("counts the same rows a partition at a time", async () => {
    await clickhouse.scoped.command({
      query:
        "CREATE TABLE trace_summaries (TenantId String, OccurredAt DateTime64(3, 'UTC'), _retention_days UInt16) " +
        "ENGINE = MergeTree PARTITION BY toYearWeek(OccurredAt) ORDER BY TenantId",
    });
    const trace = (ageDays: number, days: number) => ({
      TenantId: PROJECT,
      OccurredAt: new Date(NOW - ageDays * DAY_MS).toISOString(),
      _retention_days: days,
    });
    await clickhouse.scoped.insert({
      table: "trace_summaries",
      format: "JSONEachRow",
      clickhouse_settings: { date_time_input_format: "best_effort" },
      values: [trace(300, 308), trace(20, 308), trace(5, 371), trace(40, 30), trace(330, 0)],
    });
    const target = {};
    const table = {
      table: "trace_summaries",
      time: "OccurredAt",
      hasDeleteRule: false,
      graceDays: 0,
    };
    const partitionIds = await stored.findPartitions({ target, table: table.table });
    expect(partitionIds.length).toBeGreaterThan(3);

    const input = { target, table, projectIds: [PROJECT], nowMs: NOW, withDays: true };
    const parts = await Promise.all(
      partitionIds.map((partitionId) => stored.countStamps({ ...input, partitionId })),
    );
    const byStamp = (rows: readonly StoredRetentionStampRow[]) =>
      rows
        .map((row) => ({ ...row, storedDays: row.storedDays?.toSorted() }))
        .toSorted((left, right) => left.retentionDays - right.retentionDays);
    expect(byStamp(mergedStampRows(parts.flat()))).toEqual(
      byStamp(await stored.countStamps(input)),
    );
  });

  it("refuses a read that stops at its time limit as one of too many rows", async () => {
    await clickhouse.scoped.command({
      query:
        "CREATE TABLE made_up_large (TenantId String, _retention_days UInt16) ENGINE = MergeTree ORDER BY tuple()",
    });
    await clickhouse.scoped.command({
      query:
        "INSERT INTO made_up_large SELECT concat('project-', toString(number % 1000)), number % 60000 FROM numbers(3000000)",
    });
    await expect(
      stored.countStamps({
        target: {},
        table: { table: "made_up_large", time: null, hasDeleteRule: false, graceDays: 0 },
        projectIds: Array.from({ length: 1000 }, (_, index) => `project-${index}`),
        nowMs: NOW,
        maxSeconds: 0.001,
      }),
    ).rejects.toBeInstanceOf(StoredRetentionReadOverLimitError);
  });
});
