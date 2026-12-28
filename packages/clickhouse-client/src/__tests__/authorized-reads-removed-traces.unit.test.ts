/**
 * ADR-217 §4: every trace-bearing marker hides removed traces for the fence's tenants, and only a
 * read of cost and token sums may keep them. Spec: modules/trace/specs/trace-removal.feature
 */
import {
  keepingArchivedTraces,
  TENANT_SCOPE_HIDES_REMOVED_TRACES,
  tenantScope,
  tenantScopeForLatestVersion,
  tenantScopeKeepingArchivedTraces,
  tenantScopeWithConditions,
  tenantSet,
  withoutDeletedTraces,
  withoutRemovedTraces,
} from "@langwatch/clickhouse-markers";
import { describe, expect, it } from "vitest";

import { expandFragment, expandStatement } from "../authorized-reads.ts";
import { StatementScopeError, type StatementScopeViolation } from "../statementScopeError.ts";
import { checkTenantScope } from "../tenantGuard.ts";

const OWN = "proj_own";
const MEMBER = "proj_member";
const FENCE = { own: [OWN], shared: [{ projectId: MEMBER, from: 1, until: null }] };
const REMOVALS_OF_FENCE = "TenantId IN ({tenantScope_removals:Array(String)})";
const ANTI_JOIN = withoutRemovedTraces(REMOVALS_OF_FENCE);
const DELETED_ANTI_JOIN = withoutDeletedTraces(REMOVALS_OF_FENCE);

const expand = (query: string) => expandStatement({ query, queryParams: {}, fence: FENCE });

describe("expanding a marker on a trace-bearing column", () => {
  for (const column of ["OccurredAt", "StartTime", "ScheduledAt"] as const) {
    it(`ANDs the removed-trace anti-join into the ${column} fence`, () => {
      const { query, queryParams } = expand(`SELECT TraceId FROM t WHERE ${tenantScope(column)}`);

      expect(query).toContain(` AND ${ANTI_JOIN})`);
      expect(queryParams.tenantScope_removals).toEqual([OWN, MEMBER]);
    });
  }

  it("ANDs it into the conditions marker and the latest-version election too", () => {
    const { query } = expand(
      `SELECT SpanId FROM stored_spans WHERE ${tenantScopeWithConditions("StartTime")}` +
        ` AND (TenantId, TraceId, SpanId, UpdatedAt) IN (SELECT TenantId, TraceId, SpanId,` +
        ` max(UpdatedAt) FROM stored_spans WHERE ${tenantScopeForLatestVersion("StartTime")}` +
        ` GROUP BY TenantId, TraceId, SpanId)`,
    );

    expect(query.split(ANTI_JOIN)).toHaveLength(3);
  });

  it("keeps a removed trace's evaluation out but one with no trace in, through ifNull", () => {
    expect(ANTI_JOIN).toContain("(TenantId, ifNull(TraceId, '')) NOT IN (SELECT TenantId, TraceId");
    expect(ANTI_JOIN).toContain(
      "HAVING argMax(State, (State = 'deleted', UpdatedAt)) != 'restored'",
    );
  });

  it("sends a statement the tenant guard accepts for the fence's tenant set", () => {
    const { query, queryParams } = expand(
      `SELECT TraceId FROM trace_summaries WHERE ${tenantScope("OccurredAt")}`,
    );

    expect(
      checkTenantScope({
        sql: query,
        params: queryParams,
        tenantId: OWN,
        tenantIds: [OWN, MEMBER],
      }),
    ).toBeNull();
  });
});

describe("expanding a marker on a column whose tables carry no trace id", () => {
  for (const column of ["Timestamp", "StartedAt", "BucketStart"] as const) {
    it(`leaves the ${column} fence without the anti-join`, () => {
      const { query, queryParams } = expand(`SELECT 1 FROM t WHERE ${tenantScope(column)}`);

      expect(TENANT_SCOPE_HIDES_REMOVED_TRACES[column]).toBe(false);
      expect(query).not.toContain("trace_removals");
      expect(queryParams.tenantScope_removals).toBeUndefined();
    });
  }

  it("leaves the set-only marker of a side-table subquery alone", () => {
    const { query } = expand(
      `SELECT TraceId FROM trace_summaries WHERE ${tenantScope("OccurredAt")}` +
        ` AND TraceId IN (SELECT TraceId FROM log_records WHERE ${tenantSet()})`,
    );

    expect(query.split("trace_removals")).toHaveLength(2);
  });
});

const KEEP = tenantScopeKeepingArchivedTraces("OccurredAt");

/** A cost chart's statement, shaped as the slim builder writes it, over `inner` as its source. */
const costChart = ({ output, inner }: { output: string; inner?: string }) =>
  `SELECT ${output} FROM (${inner ?? `SELECT TenantId, TraceId, TotalCost, UserId FROM trace_analytics WHERE ${KEEP}`}) ta` +
  ` WHERE ${tenantSet()} GROUP BY period`;

/** A whole-range total as the legacy builder writes it: each arm reads one CTE's one row. */
const totalsOf = (listed: string) =>
  `WITH now AS (SELECT ${listed} FROM trace_summaries WHERE ${KEEP})` +
  " SELECT 'current' AS period, coalesce((SELECT `0__cost` FROM now), 0) AS cost" +
  " UNION ALL SELECT 'previous' AS period, coalesce((SELECT `0__cost` FROM now), 0) AS cost";

/** The violation a statement is refused with. */
function refusalOf(query: string): StatementScopeViolation | undefined {
  try {
    expand(query);
    return undefined;
  } catch (error) {
    if (error instanceof StatementScopeError) return error.violation;
    throw error;
  }
}

describe("expanding the marker that keeps archived traces", () => {
  it("leaves out the traces deleted forever and no archived one", () => {
    const { query, queryParams } = expand(
      costChart({ output: "'current' AS period, coalesce(sum(ta.TotalCost), 0) AS cost" }),
    );

    expect(query).toContain(` AND ${DELETED_ANTI_JOIN})`);
    expect(query).not.toContain(ANTI_JOIN);
    expect(DELETED_ANTI_JOIN).toContain("State = 'deleted'");
    expect(query).not.toContain("tenantScopeKeepingArchivedTraces");
    expect(queryParams.tenantScope_removals).toEqual([OWN, MEMBER]);
    expect(
      checkTenantScope({
        sql: query,
        params: queryParams,
        tenantId: OWN,
        tenantIds: [OWN, MEMBER],
      }),
    ).toBeNull();
  });

  it("is a plain marker under a braids fence, so a span read cannot take it", () => {
    const braided: Parameters<typeof expandStatement>[0]["fence"] = {
      own: [OWN],
      shared: [],
      braids: { reader: OWN, clauses: [{ kind: "traceWindow", digest: "", windows: [] }] },
    };
    const query = costChart({ output: "coalesce(sum(ta.TotalCost), 0) AS cost" });

    expect(() => expandStatement({ query, queryParams: {}, fence: braided })).toThrow(
      expect.objectContaining({ violation: { kind: "plain-marker-under-braids" } }),
    );
  });
});

describe("swapping a statement's markers to keep archived traces", () => {
  it("swaps each trace-bearing tenantScope marker and leaves every other marker alone", () => {
    const statement =
      `${tenantScope("OccurredAt")} ${tenantScope("StartTime")} ${tenantScope("BucketStart")}` +
      ` ${tenantSet()} ${tenantScopeWithConditions("StartTime")}`;

    expect(keepingArchivedTraces(statement)).toBe(
      `${KEEP} ${tenantScopeKeepingArchivedTraces("StartTime")} ${tenantScope("BucketStart")}` +
        ` ${tenantSet()} ${tenantScopeWithConditions("StartTime")}`,
    );
  });
});

describe("a statement carrying the marker that keeps archived traces", () => {
  describe("when its outer select outputs cost and token sums by the chart's dimensions", () => {
    /** @scenario "A cost chart grouped by user still counts an archived trace's cost" */
    it("sends it", () => {
      const output =
        "CASE WHEN ta.LatestOccurredAt >= {currentStart:DateTime64(3)} THEN 'current' END AS period," +
        " toStartOfInterval(ta.LatestOccurredAt, INTERVAL 1 HOUR, 'UTC') AS date," +
        " if(ta.UserId IS NULL, 'unknown', toString(ta.UserId)) AS group_key," +
        " coalesce(sum(ta.TotalCost), 0) AS 0__performance_total_cost__sum," +
        " coalesce(sum(coalesce(ta.PromptTokens, 0) + coalesce(ta.CompletionTokens, 0)), 0) AS tokens";

      expect(refusalOf(costChart({ output }))).toBeUndefined();
    });

    it("sends one grouped by an attribute the charts group by", () => {
      const output =
        "if(empty(ta.Attributes['langwatch.user_id']), 'unknown', ta.Attributes['langwatch.user_id'])" +
        " AS group_key, sum(ta.TotalCost) AS cost";

      expect(refusalOf(costChart({ output }))).toBeUndefined();
    });

    it("sends one whose arms read the sums of the statement's own WITH", () => {
      expect(refusalOf(totalsOf("sum(TotalCost) AS `0__cost`"))).toBeUndefined();
    });
  });

  describe("when its outer select lists or names traces", () => {
    const refusals: Record<string, { output: string; inner?: string; violation: object }> = {
      "a trace id": {
        output: "ta.TraceId, sum(ta.TotalCost) AS cost",
        violation: { reason: "unlisted-name", name: "TraceId" },
      },
      "a trace's content": {
        output: "ta.ComputedInput, sum(ta.TotalCost) AS cost",
        violation: { reason: "unlisted-name", name: "ComputedInput" },
      },
      "a count of traces": {
        output: "count() AS traces, sum(ta.TotalCost) AS cost",
        violation: { reason: "unlisted-call", name: "count" },
      },
      "a distinct trace count": {
        output: "uniq(ta.TraceId) AS traces",
        violation: { reason: "unlisted-call", name: "uniq" },
      },
      "rows with no sum": {
        output: "ta.UserId AS group_key",
        violation: { reason: "no-sum", name: "" },
      },
      "every column": {
        output: "*",
        violation: { reason: "unlisted-name", name: "*" },
      },
      "a trace id in quotes": {
        output: '"TraceId", sum(ta.TotalCost) AS cost',
        violation: { reason: "unlisted-name", name: "TraceId" },
      },
      "an attribute no chart groups by": {
        output: "ta.Attributes['gen_ai.prompt'] AS group_key, sum(ta.TotalCost) AS cost",
        violation: { reason: "unlisted-name", name: "Attributes" },
      },
      "a subquery of its own": {
        output: "(SELECT any(TraceId) FROM trace_analytics) AS group_key, sum(TotalCost) AS cost",
        violation: { reason: "unlisted-name", name: "SELECT" },
      },
      "a member of a tuple": {
        output: "pair.1 AS group_key, sum(TotalCost) AS cost",
        inner: `SELECT (TraceId, UserId) AS pair, TotalCost FROM trace_analytics WHERE ${KEEP}`,
        violation: { reason: "unlisted-name", name: "pair" },
      },
      "a trace id renamed to a dimension": {
        output: "group_key, sum(TotalCost) AS cost",
        inner: `SELECT TraceId AS group_key, TotalCost FROM trace_analytics WHERE ${KEEP}`,
        violation: { reason: "renamed-column", name: "group_key" },
      },
      "a trace's content renamed to a dimension": {
        output: "group_key, sum(TotalCost) AS cost",
        inner: `SELECT "ComputedInput" AS group_key, TotalCost FROM trace_summaries WHERE ${KEEP}`,
        violation: { reason: "renamed-column", name: "group_key" },
      },
      "span content read from a map and renamed to a dimension": {
        output: "group_key, sum(TotalCost) AS cost",
        inner: `SELECT SpanAttributes['gen_ai.prompt'] AS group_key, TotalCost FROM stored_spans WHERE ${KEEP}`,
        violation: { reason: "renamed-column", name: "group_key" },
      },
      "a map key a parameter names, renamed to a dimension": {
        output: "group_key, sum(TotalCost) AS cost",
        inner: `SELECT Attributes[{key:String}] AS group_key, TotalCost FROM trace_summaries WHERE ${KEEP}`,
        violation: { reason: "renamed-column", name: "group_key" },
      },
      "a trace id renamed twice": {
        output: "group_key, sum(TotalCost) AS cost",
        inner: `SELECT one AS group_key, TotalCost FROM (SELECT TraceId AS one, TotalCost FROM trace_analytics WHERE ${KEEP})`,
        violation: { reason: "renamed-column", name: "group_key" },
      },
      "a trace id renamed to a name a dimension is made of": {
        output: "group_key, sum(TotalCost) AS cost",
        inner: `SELECT SpanModelKey AS group_key, TotalCost FROM (SELECT TraceId AS SpanModelKey, TotalCost FROM trace_analytics WHERE ${KEEP})`,
        violation: { reason: "renamed-column", name: "SpanModelKey" },
      },
    };
    for (const [what, { output, inner, violation }] of Object.entries(refusals)) {
      /** @scenario "A read that lists or names traces cannot keep archived traces" */
      it(`refuses one whose output holds ${what}`, () => {
        expect(refusalOf(costChart({ output, inner }))).toEqual({
          kind: "keep-archived-output",
          ...violation,
        });
      });
    }

    /** @scenario "A read that lists or names traces cannot keep archived traces" */
    it("refuses one whose arms read a trace id out of the statement's own WITH", () => {
      expect(refusalOf(totalsOf("any(TraceId) AS `0__cost`"))).toEqual({
        kind: "keep-archived-output",
        reason: "unlisted-call",
        name: "any",
      });
    });

    /** @scenario "A read that lists or names traces cannot keep archived traces" */
    it("refuses it in a WHERE fragment, which has no output to read", () => {
      expect(() => expandFragment({ fragment: KEEP, queryParams: {}, fence: FENCE })).toThrow(
        expect.objectContaining({ violation: expect.objectContaining({ reason: "unreadable" }) }),
      );
    });
  });
});
