/**
 * @vitest-environment node
 * A repaired table gets its delete rule back in the written order and keeps its raised rows.
 * @see modules/data-retention/specs/stored-retention-repair.feature
 * @see dev/docs/runbooks/put-delete-rules-back.md
 */
import type { ResolvedRetention } from "@langwatch/data-retention-contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createScratchClickHouse,
  type ScratchClickHouse,
  scratchClickHouseUrl,
} from "../../__tests__/support/clickhouse-scratch.fixture.ts";
import { ClickHouseStoredRetentionRepairRepository } from "../../repositories/clickhouse/clickhouse.stored-retention-repair.repository.ts";
import { StoredRetentionRepairService } from "../stored-retention-repair.service.ts";

const DAY_MS = 86_400_000;
const GIB = 1024 ** 3;
const LONG = "project-long";
const SHORT = "project-short";
const daysFor = (days: number): ResolvedRetention => ({
  traces: days,
  scenarios: days,
  experiments: days,
});
const SETTINGS = new Map([
  [LONG, daysFor(371)],
  [SHORT, daysFor(49)],
]);
const CONDITION = "_retention_days > 0";
const RULE = `if(${CONDITION}, toDateTime(OccurredAt) + toIntervalDay(_retention_days), toDateTime('2106-01-01'))`;
const IN_ORDER = "trace_summaries";
const PLAIN = "trace_analytics";

describe.skipIf(!scratchClickHouseUrl)("putting a delete rule back after the repair", () => {
  let clickhouse: ScratchClickHouse;
  const command = (query: string) => clickhouse.scoped.command({ query });
  const read = async (query: string) => {
    const result = await clickhouse.scoped.query({ query, format: "JSONCompactEachRow" });
    return result.json();
  };
  const rowsOf = (table: string) =>
    read(`SELECT TraceId, _retention_days FROM ${table} ORDER BY TraceId`);

  beforeAll(async () => {
    clickhouse = await createScratchClickHouse({
      url: scratchClickHouseUrl ?? "",
      prefix: "test_retention_rule_back",
    });
    for (const table of [IN_ORDER, PLAIN]) {
      await command(
        `CREATE TABLE ${table} (TenantId String, TraceId String, OccurredAt DateTime64(3, 'UTC'), ` +
          "_retention_days UInt16) ENGINE = MergeTree ORDER BY (TenantId, TraceId) " +
          `TTL ${RULE} DELETE SETTINGS merge_with_ttl_timeout = 0`,
      );
      await command(`SYSTEM STOP TTL MERGES ${table}`);
      await clickhouse.scoped.insert({
        table,
        format: "JSONEachRow",
        clickhouse_settings: { date_time_input_format: "best_effort" },
        // Every row is past the date its 49 days give.
        values: [
          [LONG, "raised-1", 60],
          [LONG, "raised-2", 80],
          [SHORT, "overdue", 100],
        ].map(([TenantId, TraceId, ageDays]) => ({
          TenantId,
          TraceId,
          OccurredAt: new Date(Date.now() - Number(ageDays) * DAY_MS).toISOString(),
          _retention_days: 49,
        })),
      });
      await command(`ALTER TABLE ${table} REMOVE TTL`);
      await command(`SYSTEM START TTL MERGES ${table}`);
    }
  }, 120_000);

  afterAll(async () => {
    await clickhouse?.drop();
  });

  /** @scenario "Raised rows are still there after the rule is back" */
  it("keeps the raised rows in the written order, and loses them with a plain MODIFY TTL", async () => {
    const stored = ClickHouseStoredRetentionRepairRepository.create({
      clickhouse: clickhouse.queryClient,
    });
    // The test machine's own disk may be fuller than the repair accepts.
    stored.findDisks = async () => [{ name: "roomy", freeBytes: 90 * GIB, totalBytes: 100 * GIB }];
    await StoredRetentionRepairService.create({
      stored,
      projects: { getResolvedForProjects: async () => SETTINGS },
      hold: { isSwitchedOn: async () => true },
    }).run({ apply: true, signal: new AbortController().signal });
    const repaired = [
      ["overdue", 49],
      ["raised-1", 371],
      ["raised-2", 371],
    ];
    expect(await rowsOf(IN_ORDER)).toEqual(repaired);
    expect(await rowsOf(PLAIN)).toEqual(repaired);

    await command(
      `ALTER TABLE ${PLAIN} MODIFY TTL ${RULE} DELETE SETTINGS materialize_ttl_after_modify = 0`,
    );
    await vi.waitFor(async () => expect(await rowsOf(PLAIN)).toEqual([]), {
      timeout: 60_000,
      interval: 500,
    });

    await command(`SYSTEM STOP TTL MERGES ${IN_ORDER}`);
    await command(`ALTER TABLE ${IN_ORDER} MODIFY SETTING materialize_ttl_recalculate_only = 1`);
    await command(
      `ALTER TABLE ${IN_ORDER} MODIFY TTL ${RULE} DELETE WHERE ${CONDITION} ` +
        "SETTINGS materialize_ttl_after_modify = 0",
    );
    await command(`ALTER TABLE ${IN_ORDER} MATERIALIZE TTL SETTINGS mutations_sync = 2`);
    expect(await rowsOf(IN_ORDER)).toEqual(repaired);
    expect(await partsWithEarlyDate()).toEqual([[0]]);
    await command(`ALTER TABLE ${IN_ORDER} RESET SETTING materialize_ttl_recalculate_only`);
    await command(`SYSTEM START TTL MERGES ${IN_ORDER}`);

    // The overdue row going shows that ClickHouse did delete by date.
    await vi.waitFor(async () => expect(await rowsOf(IN_ORDER)).toEqual(repaired.slice(1)), {
      timeout: 60_000,
      interval: 500,
    });
  }, 180_000);

  const partsWithEarlyDate = () =>
    read(`
      SELECT toUInt32(count()) FROM (
        SELECT _part AS part, toDateTime(max(${RULE})) AS latest
        FROM ${IN_ORDER} WHERE ${CONDITION} GROUP BY part
      ) AS r
      INNER JOIN (
        SELECT name, arrayMax(arrayPushBack(\`rows_where_ttl_info.max\`, toDateTime(0))) AS stored
        FROM system.parts
        WHERE active AND database = currentDatabase() AND table = '${IN_ORDER}'
      ) AS p ON p.name = r.part
      WHERE p.stored < r.latest
    `);
});
