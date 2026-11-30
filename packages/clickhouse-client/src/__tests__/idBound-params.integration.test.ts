/** @vitest-environment node */

/**
 * An `{{idBound}}` window binds `Int64` parameters, which ClickHouse refuses (code 457) unless
 * each is a whole number. Spec: specs/clickhouse/id-index-reads.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startTestClickHouseEndpoints } from "../clickhouse-test-endpoints.ts";
import { idBoundOf } from "../idBound.ts";
import { defineIdIndex } from "../idIndexFlags.ts";
import { windowFragment } from "../windowedRead.ts";

const SUMMARIES = defineIdIndex({
  source: "trace_summaries",
  key: ["TraceId"],
  time: "OccurredAt",
});
const SQL =
  "SELECT count() AS n FROM (SELECT now64(3) AS OccurredAt, 'trace-1' AS TraceId) " +
  "WHERE TraceId = {traceId:String} {{idBound:trace_summaries.TraceId:traceId}}";

let probe: ClickHouseClient;

/** Sends the marker's rendering for `window` and answers how many rows the bound admitted. */
async function readWith(window: { fromMs: number; toMs: number }): Promise<number> {
  const bound = idBoundOf({
    sql: SQL,
    params: { traceId: "trace-1" },
    registry: { declarationOf: () => SUMMARIES, declarations: () => [SUMMARIES] },
  });
  if (bound === null) throw new Error("The statement carries an idBound marker.");
  const statement = bound.render(windowFragment(window));
  const result = await probe.query({
    query: statement.sql,
    query_params: statement.params,
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ n: string | number }>();
  return Number(row?.n ?? 0);
}

describe("an id-bound read whose window does not fall on whole milliseconds", () => {
  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "id-bound-params",
      names: ["shared"],
      environment: process.env,
    });
    if (endpoint === undefined) throw new Error("No ClickHouse endpoint was provisioned");
    probe = createClient({ url: endpoint.url });
  }, 300_000);

  afterAll(async () => {
    await probe?.close();
  }, 60_000);

  /** @scenario "a time bound that is not a whole millisecond still reads" */
  it("widens the window to whole milliseconds and ClickHouse answers the read", async () => {
    const now = nowInstant().epochMilliseconds;

    const admitted = await readWith({ fromMs: now - 60_000.5, toMs: now + 60_000.25 });

    expect(admitted).toBe(1);
  });

  it("binds a window with a non-finite edge as the widest valid range", async () => {
    const admitted = await readWith({ fromMs: Number.NaN, toMs: Number.POSITIVE_INFINITY });

    expect(admitted).toBe(1);
  });
});
