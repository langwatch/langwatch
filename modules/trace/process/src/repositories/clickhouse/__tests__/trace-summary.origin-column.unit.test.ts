/**
 * The trace summary projection writes each trace's origin to its own column, from the same rule
 * every reader applies, and goose 00137's DEFAULT computes the same value for older writers.
 * @see modules/trace/specs/trace-summaries-origin-column.feature
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { AuthorizedClickHouse } from "@langwatch/clickhouse-client";
import {
  clickHouseClientDouble,
  clickHouseQueryClientDouble,
} from "@langwatch/test-harness/client-doubles/clickhouse";
import {
  TRACE_ORIGIN_CLICKHOUSE_EXPRESSION,
  type TraceSummaryData,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { createFoldState } from "../../../eventing/__tests__/trace-subscriber.fixtures.ts";
import { TraceSummaryClickHouseRepository } from "../trace-summary.repository.ts";

const MIGRATION = fileURLToPath(
  new URL(
    "../../../../../../../packages/clickhouse-migrations/migrations/00137_trace_summaries_origin_column.sql",
    import.meta.url,
  ),
);

function stateWith(attributes: Record<string, string>): TraceSummaryData {
  return createFoldState({
    traceId: `trace-${attributes["langwatch.origin"] ?? "unstamped"}`,
    attributes,
    annotationIds: [],
    models: [],
    createdAt: 1_760_000_000_000,
    updatedAt: 1_760_000_000_000,
    LastEventOccurredAt: 1_760_000_000_000,
  });
}

describe("the trace summary projection's write", () => {
  describe("given traces stamped langy, application, empty and not at all", () => {
    /** @scenario "The trace summary projection writes each trace's origin" */
    it("writes Origin langy, application, application and application", async () => {
      const insert = vi.fn().mockResolvedValue(undefined);
      const repository = TraceSummaryClickHouseRepository.create({
        resolveClient: async () => clickHouseClientDouble({ insert }),
        clickhouse: new AuthorizedClickHouse({
          resolveClient: async () => clickHouseQueryClientDouble(),
        }),
      });

      await repository.upsertBatch(
        [
          stateWith({ "langwatch.origin": "langy" }),
          stateWith({ "langwatch.origin": "application" }),
          stateWith({ "langwatch.origin": "" }),
          stateWith({ "service.name": "chat" }),
        ].map((data) => ({ data, tenantId: "tenant-1", retentionDays: 30 })),
      );

      const rows = insert.mock.calls[0]?.[0]?.values as { Origin?: string }[];
      expect(rows.map((row) => row.Origin)).toEqual([
        "langy",
        "application",
        "application",
        "application",
      ]);
    });
  });
});

describe("goose migration 00137", () => {
  /** @scenario "The Origin column computes the same value as the contract's expression" */
  it("defaults the Origin column to the contract's trace origin expression", () => {
    const sql = readFileSync(MIGRATION, "utf-8");

    expect(sql).toContain(`DEFAULT ${TRACE_ORIGIN_CLICKHOUSE_EXPRESSION}`);
  });
});
