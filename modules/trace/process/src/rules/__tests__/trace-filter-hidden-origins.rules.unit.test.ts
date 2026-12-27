/**
 * The Explorer's default exclusion of Langy's own turns, and how it folds into
 * a compiled filter.
 * @see specs/traces-v2/origin-badge-filter.feature
 */

import { explorerHiddenOrigins, LANGY_TRACE_ORIGIN } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { traceQueryTranslation } from "../../services/__tests__/fixtures/trace-query-services.fixtures.ts";
import {
  andFilterConditions,
  findHiddenOriginConditions,
  HIDDEN_ORIGINS_FROM_PARAM,
  HIDDEN_ORIGINS_PARAM,
  HIDDEN_ORIGINS_TO_PARAM,
  HIDDEN_ORIGINS_TRACE_IDS_PARAM,
  HIDDEN_ORIGINS_WINDOW_MARGIN_MS,
} from "../trace-filter-hidden-origins.rules.ts";

const timeRange = { from: 1_700_000_000_000, to: 1_700_086_400_000 };

describe("explorerHiddenOrigins", () => {
  describe("given a query with no origin term", () => {
    /** @scenario "The list leaves out Langy's turns by default" */
    it.each(["", "   ", "checkout", "status:error AND model:gpt-5-mini"])(
      "hides Langy's origin for %j",
      (query) => {
        expect(explorerHiddenOrigins(query)).toEqual([LANGY_TRACE_ORIGIN]);
      },
    );

    it("hides it when the query is absent", () => {
      expect(explorerHiddenOrigins(null)).toEqual([LANGY_TRACE_ORIGIN]);
      expect(explorerHiddenOrigins(undefined)).toEqual([LANGY_TRACE_ORIGIN]);
    });
  });

  describe("given a query that names the origin field", () => {
    /** @scenario "Naming an origin turns the default off" */
    it.each([
      "origin:langy",
      "origin:application",
      "NOT origin:langy",
      "-origin:sample",
      "(origin:sample OR origin:application)",
      "status:error AND (origin:langy OR model:gpt-5-mini)",
    ])("hides nothing for %j", (query) => {
      expect(explorerHiddenOrigins(query)).toEqual([]);
    });

    it("does not mistake a free-text word or an attribute for the field", () => {
      expect(explorerHiddenOrigins("origin")).toEqual([LANGY_TRACE_ORIGIN]);
      expect(explorerHiddenOrigins('"origin:langy"')).toEqual([LANGY_TRACE_ORIGIN]);
      expect(explorerHiddenOrigins("trace.attribute.origin:langy")).toEqual([LANGY_TRACE_ORIGIN]);
    });
  });

  describe("given a query the parser rejects", () => {
    it("keeps the default, the translator reports the syntax", () => {
      expect(explorerHiddenOrigins("status:(")).toEqual([LANGY_TRACE_ORIGIN]);
    });
  });

  describe("given the person's own personal project", () => {
    /** @scenario "A personal project shows Langy's turns" */
    it.each(["", "checkout", "status:error"])("hides nothing for %j", (query) => {
      expect(explorerHiddenOrigins(query, { personalProject: true })).toEqual([]);
    });
  });

  describe("given a project that is not personal", () => {
    it("keeps Langy's turns out", () => {
      expect(explorerHiddenOrigins("", { personalProject: false })).toEqual([LANGY_TRACE_ORIGIN]);
    });
  });
});

describe("findHiddenOriginConditions", () => {
  describe("given nothing to hide", () => {
    it("adds no condition, and a filter alone is left as it is", () => {
      expect(findHiddenOriginConditions({ hiddenOrigins: [], timeRange })).toEqual([]);
      const filterWhere = { sql: "1 = 1", params: { a: 1 } };
      expect(andFilterConditions([filterWhere])).toBe(filterWhere);
      expect(andFilterConditions([])).toEqual({ sql: "1 = 1", params: {} });
    });
  });

  describe("given origins to hide and no filter", () => {
    it("looks the hidden traces up by their analytics row's origin, never the attributes", () => {
      const where = andFilterConditions(
        findHiddenOriginConditions({ hiddenOrigins: [LANGY_TRACE_ORIGIN], timeRange }),
      );

      expect(where.sql).not.toContain("Attributes");
      expect(where.sql).toContain(
        "sipHash128(TenantId, TraceId) NOT IN (SELECT sipHash128(TenantId, TraceId) FROM trace_analytics",
      );
      expect(where.sql).toContain(`{{tenantSet}}`);
      expect(where.sql).toContain(
        `GROUP BY sipHash128(TenantId, TraceId) HAVING argMax(if(Origin = '', 'application', Origin) IN ({${HIDDEN_ORIGINS_PARAM}:Array(String)}), UpdatedAt) = 1`,
      );
      expect(where.sql).toContain(
        `if(Origin = '', 'application', Origin) IN ({${HIDDEN_ORIGINS_PARAM}:Array(String)})`,
      );
      expect(where.params).toEqual({
        [HIDDEN_ORIGINS_PARAM]: [LANGY_TRACE_ORIGIN],
        [HIDDEN_ORIGINS_FROM_PARAM]: timeRange.from - HIDDEN_ORIGINS_WINDOW_MARGIN_MS,
        [HIDDEN_ORIGINS_TO_PARAM]: timeRange.to + HIDDEN_ORIGINS_WINDOW_MARGIN_MS,
      });
    });

    it("bounds the lookup by when the traces occurred, with a margin each side", () => {
      const [condition] = findHiddenOriginConditions({
        hiddenOrigins: [LANGY_TRACE_ORIGIN],
        timeRange,
        dateField: "occurred",
      });

      expect(condition?.sql).toContain(
        `OccurredAt >= fromUnixTimestamp64Milli({${HIDDEN_ORIGINS_FROM_PARAM}:Int64})`,
      );
      expect(condition?.sql).toContain(
        `OccurredAt <= fromUnixTimestamp64Milli({${HIDDEN_ORIGINS_TO_PARAM}:Int64})`,
      );
    });
  });

  describe("given a search by when traces were last updated", () => {
    it("keeps Langy's turns that occurred before the window in the lookup", () => {
      const [condition] = findHiddenOriginConditions({
        hiddenOrigins: [LANGY_TRACE_ORIGIN],
        timeRange,
        dateField: "updated",
      });

      expect(condition?.sql).not.toContain(`{${HIDDEN_ORIGINS_FROM_PARAM}:Int64}`);
      expect(condition?.sql).toContain(
        `OccurredAt <= fromUnixTimestamp64Milli({${HIDDEN_ORIGINS_TO_PARAM}:Int64})`,
      );
      expect(condition?.params).toEqual({
        [HIDDEN_ORIGINS_PARAM]: [LANGY_TRACE_ORIGIN],
        [HIDDEN_ORIGINS_TO_PARAM]: timeRange.to + HIDDEN_ORIGINS_WINDOW_MARGIN_MS,
      });
    });
  });

  describe("given a read that names its trace ids", () => {
    const conditionFor = (traceIds: readonly string[]) =>
      findHiddenOriginConditions({ hiddenOrigins: [LANGY_TRACE_ORIGIN], timeRange, traceIds })[0];

    /** @scenario "A search that names its traces checks only those for a hidden origin" */
    it("bounds both inner reads by those ids, beside the tenant and the window", () => {
      const condition = conditionFor(["trace-1", "trace-2"]);
      const innerReads = condition?.sql.split("FROM trace_analytics WHERE ").slice(1) ?? [];

      expect(innerReads).toHaveLength(2);
      for (const innerRead of innerReads) {
        expect(innerRead.startsWith("{{tenantSet}} AND OccurredAt >= ")).toBe(true);
        expect(innerRead).toContain(
          `AND TraceId IN ({${HIDDEN_ORIGINS_TRACE_IDS_PARAM}:Array(String)}) AND `,
        );
      }
      expect(condition?.params[HIDDEN_ORIGINS_TRACE_IDS_PARAM]).toEqual(["trace-1", "trace-2"]);
    });

    it("looks the whole window up when the list of ids is empty", () => {
      const condition = conditionFor([]);

      expect(condition?.sql).not.toContain(HIDDEN_ORIGINS_TRACE_IDS_PARAM);
      expect(condition?.params).not.toHaveProperty(HIDDEN_ORIGINS_TRACE_IDS_PARAM);
    });
  });

  describe("given origins to hide and a compiled filter", () => {
    /** @scenario "The list leaves out Langy's turns by default" */
    it("keeps the filter whole and ANDs the exclusion after it", () => {
      const compiled = traceQueryTranslation.translateFilter({
        queryText: "status:error OR model:gpt-5-mini",
        timeRange,
      });
      expect(compiled).not.toBeNull();

      const where = andFilterConditions([
        ...(compiled ? [compiled] : []),
        ...findHiddenOriginConditions({ hiddenOrigins: [LANGY_TRACE_ORIGIN], timeRange }),
      ]);

      expect(where.sql.startsWith(`(${compiled?.sql}) AND `)).toBe(true);
      expect(where.sql).toContain(`IN ({${HIDDEN_ORIGINS_PARAM}:Array(String)})`);
      expect(where.params).toEqual({
        ...compiled?.params,
        [HIDDEN_ORIGINS_PARAM]: [LANGY_TRACE_ORIGIN],
        [HIDDEN_ORIGINS_FROM_PARAM]: timeRange.from - HIDDEN_ORIGINS_WINDOW_MARGIN_MS,
        [HIDDEN_ORIGINS_TO_PARAM]: timeRange.to + HIDDEN_ORIGINS_WINDOW_MARGIN_MS,
      });
    });

    it("does not let the filter's params carry the hidden list", () => {
      const hiddenOrigins = [LANGY_TRACE_ORIGIN];
      const [condition] = findHiddenOriginConditions({ hiddenOrigins, timeRange });

      expect(condition?.params[HIDDEN_ORIGINS_PARAM]).not.toBe(hiddenOrigins);
    });
  });
});
