// A flush that the server refuses must reach the caller, so the queue repeats the write.
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFoldState } from "../../../eventing/__tests__/trace-subscriber.fixtures.ts";
import { TraceSummaryClickHouseRepository } from "../trace-summary.repository.ts";
import { authorizedClickHouseFor } from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const tenantId = `test-failed-flush-${nanoid()}`;
const view = `failed_flush_${nanoid().replaceAll(/[^a-zA-Z0-9]/g, "")}`;
const clickHouseConfigured = testClickHouseConfigured();

let ch: ClickHouseClient;
let repo: TraceSummaryClickHouseRepository;

beforeAll(async () => {
  if (!clickHouseConfigured) return;
  ch = await startMigratedTraceClickHouse();
  repo = TraceSummaryClickHouseRepository.create({
    resolveClient: async () => ch,
    clickhouse: authorizedClickHouseFor(ch),
  });
  await ch.command({
    query: `CREATE MATERIALIZED VIEW ${view} ENGINE = Null AS
      SELECT throwIf(TenantId = '${tenantId}', 'refused flush') AS refused FROM trace_summaries`,
  });
}, 120_000);

afterAll(async () => {
  if (!ch) return;
  await ch.command({ query: `DROP VIEW IF EXISTS ${view}` });
  await ch.command({
    query: "ALTER TABLE trace_summaries DELETE WHERE TenantId = {tenantId:String}",
    query_params: { tenantId },
  });
  await ch.close();
});

describe.skipIf(!clickHouseConfigured)("when the server refuses to flush a trace summary", () => {
  const state = createFoldState({ traceId: `trace-${nanoid()}`, spanCount: 2 });

  /** @scenario "A trace summary the server fails to flush is a failed write" */
  it("checks a single write is refused", async () => {
    await expect(repo.upsert(state, tenantId, 30)).rejects.toThrow("refused flush");
  });

  it("checks a batch write is refused", async () => {
    const entries = [{ data: state, tenantId, retentionDays: 30 }];
    await expect(repo.upsertBatch(entries)).rejects.toThrow("refused flush");
  });

  /** @scenario "A repeated trace summary write leaves one summary" */
  it("checks a write repeated after the refusal leaves one row", async () => {
    await ch.command({ query: `DROP VIEW ${view}` });

    await repo.upsert(state, tenantId, 30);
    await repo.upsert(state, tenantId, 30);

    const answer = await ch.query({
      query: `SELECT SpanCount FROM trace_summaries FINAL
        WHERE TenantId = {tenantId:String} AND TraceId = {traceId:String}`,
      query_params: { tenantId, traceId: state.traceId },
      format: "JSONEachRow",
    });
    expect(await answer.json()).toEqual([{ SpanCount: 2 }]);
  });
});
