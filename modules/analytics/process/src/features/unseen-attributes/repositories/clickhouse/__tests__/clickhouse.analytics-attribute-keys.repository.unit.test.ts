/** @see modules/analytics/specs/lwql-unseen-attributes.feature */
import type { QueryRequest } from "@langwatch/clickhouse-client";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { pickLwqlViewByName } from "../../../../../rules/lwql-view-catalog.rules.ts";
import { CHECKABLE_ATTRIBUTE_MAPS } from "../../../rules/langwatch-ql-attribute-reads.rules.ts";
import {
  ATTRIBUTE_MAP_SOURCES,
  ClickHouseAnalyticsAttributeKeysRepository,
} from "../clickhouse.analytics-attribute-keys.repository.ts";

const SINCE = Temporal.Instant.from("2026-09-24T12:00:00Z");
const UNTIL = Temporal.Instant.from("2026-10-01T12:00:00Z");

function createRepository(answer: () => unknown[]) {
  const queries: QueryRequest[] = [];
  const clickhouse = clickHouseQueryClientDouble({
    async query(request: QueryRequest): Promise<{ rows: unknown[] }> {
      queries.push(request);
      return { rows: answer() };
    },
  });
  const repository = ClickHouseAnalyticsAttributeKeysRepository.create(clickhouse);
  return {
    queries,
    read: () =>
      repository.findCarriedKeys({
        projectId: "project-1",
        maps: [
          { map: "trace", keys: ["it's", "b"] },
          { map: "span", keys: ["c"] },
        ],
        since: SINCE,
        until: UNTIL,
      }),
  };
}

describe("ClickHouseAnalyticsAttributeKeysRepository", () => {
  it.each(CHECKABLE_ATTRIBUTE_MAPS)(
    "reads the $map map from the table and column the $view view serves it from",
    ({ map, view, column }) => {
      const definition = pickLwqlViewByName(view);
      const source = ATTRIBUTE_MAP_SOURCES[map];

      expect(definition?.sourceTable).toBe(source.table);
      expect(definition?.timeColumn).toBe(source.timeColumn);
      expect(definition?.columns.find((each) => each.name === column)?.sourceColumns).toEqual([
        source.column,
      ]);
    },
  );

  it("asks for every key in one bounded statement, keys bound as parameters", async () => {
    const { queries, read } = createRepository(() => []);

    await read();

    expect(queries).toHaveLength(1);
    const [query] = queries;
    expect(query?.sql).toContain("max(has(Attributes.keys, {traceKey1:String}))");
    expect(query?.sql).toContain("max(has(SpanAttributes.keys, {spanKey0:String}))");
    expect(query?.sql.match(/TenantId = \{tenantId:String\}/g)).toHaveLength(2);
    for (const column of ["OccurredAt", "StartTime"]) {
      expect(query?.sql).toContain(`${column} >= fromUnixTimestamp64Milli({sinceMs:Int64})`);
      expect(query?.sql).toContain(`${column} < fromUnixTimestamp64Milli({untilMs:Int64})`);
    }
    expect(query?.params).toEqual({
      tenantId: "project-1",
      sinceMs: SINCE.epochMilliseconds,
      untilMs: UNTIL.epochMilliseconds,
      traceKey0: "it's",
      traceKey1: "b",
      spanKey0: "c",
    });
    expect(query?.settings).toMatchObject({
      max_execution_time: 10,
      timeout_overflow_mode: "throw",
      max_rows_to_read: 50_000_000,
      read_overflow_mode: "throw",
    });
  });

  it("answers the carried keys, and no entry for a map with no row", async () => {
    const { read } = createRepository(() => [
      { map: "span", rowCount: "0", carried: [0] },
      { map: "trace", rowCount: "12", carried: [0, 1] },
    ]);

    await expect(read()).resolves.toEqual([{ map: "trace", keys: ["b"] }]);
  });

  describe("when the read passes a cap", () => {
    /** @scenario "A read past its cap has no unseen key" */
    it.each(["158", "159", "241"])("answers nothing for server error %s", async (code) => {
      const { read } = createRepository(() => {
        throw Object.assign(new Error("over the cap"), { code });
      });

      await expect(read()).resolves.toEqual([]);
    });
  });

  it("raises any other failure", async () => {
    const { read } = createRepository(() => {
      throw new Error("something else");
    });

    await expect(read()).rejects.toThrow("something else");
  });
});
