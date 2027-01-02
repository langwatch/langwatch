/** @vitest-environment node */

/**
 * The reason read for a mutation when its servers list different ones, on a real ClickHouse.
 * Spec: packages/clickhouse-client/specs/tracked-mutations.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startTestClickHouseEndpoints } from "../clickhouse-test-endpoints.ts";
import { CANCELLED_PART_SQL, FAIL_REASON_SQL } from "../mutationStatement.ts";

const CANCELLED = "Code: 236. DB::Exception: Cancelled mutating parts. (ABORTED)";
const NO_COLUMN = "Code: 10. DB::Exception: Not found column. (NOT_FOUND_COLUMN_IN_BLOCK)";
const TIMEOUT = "Code: 159. DB::Exception: Timeout exceeded. (TIMEOUT_EXCEEDED)";
const MEMORY = "Code: 241. DB::Exception: Memory limit exceeded. (MEMORY_LIMIT_EXCEEDED)";

let client: ClickHouseClient;

beforeAll(async () => {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "mutation-fail-reason",
    names: ["shared"],
    environment: process.env,
  });
  if (endpoint === undefined) throw new Error("No ClickHouse endpoint was provisioned");
  client = createClient({ url: endpoint.url });
}, 120_000);

afterAll(async () => {
  await client?.close();
});

/** The reason read over servers that each list one of these. */
async function reasonOver(
  reasons: readonly string[],
  { sql = FAIL_REASON_SQL }: { sql?: string } = {},
): Promise<string | undefined> {
  const result = await client.query({
    query: `SELECT max(${sql}) AS reason
      FROM (SELECT arrayJoin({reasons:Array(String)}) AS latest_fail_reason)`,
    query_params: { reasons },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ reason: string }>();
  return row?.reason;
}

describe("given two servers that each list a reason for one mutation", () => {
  /** @scenario A part the server cancelled is not a reason a mutation cannot finish */
  it.each([
    { other: NO_COLUMN, read: NO_COLUMN },
    { other: TIMEOUT, read: TIMEOUT },
    { other: MEMORY, read: MEMORY },
    { other: CANCELLED, read: "" },
    { other: "", read: "" },
  ])("reads '$read' beside a cancelled part when the other lists '$other'", async (servers) => {
    expect(await reasonOver([CANCELLED, servers.other])).toBe(servers.read);
    expect(await reasonOver([servers.other, CANCELLED])).toBe(servers.read);
  });
});

describe("given a mutation that lists one reason", () => {
  /** @scenario A cancelled part's own text can be read beside the fail reason */
  it.each([
    { listed: CANCELLED, read: CANCELLED },
    { listed: MEMORY, read: "" },
    { listed: "", read: "" },
  ])("reads '$read' as the cancelled part when it lists '$listed'", async ({ listed, read }) => {
    expect(await reasonOver([listed], { sql: CANCELLED_PART_SQL })).toBe(read);
  });
});
