import { describe, expect, it } from "vitest";

import { traceQueryTranslation } from "../../../services/__tests__/fixtures/trace-query-services.fixtures.ts";
import { LABEL_FACET } from "../../facet/repositories/clickhouse/clickhouse.trace-facet-label.repository.ts";
import { clickHouseFilterConditions } from "../../legacy/rules/trace-legacy-filter-conditions.rules.ts";

const timeRange = { from: 1_000, to: 2_000 };

function explorerSql(queryText: string): { sql: string; params: Record<string, unknown> } {
  const filter = traceQueryTranslation.translateFilter({ queryText, timeRange });
  if (!filter) throw new Error(`"${queryText}" compiled to no filter`);
  return filter;
}

describe("the explorer's label filter", () => {
  /** @scenario "The label filter matches a platform label as well as an SDK label" */
  it("matches the SDK attribute or a current trace_labels row", () => {
    const { sql, params } = explorerSql("label:needs-review");

    expect(sql).toContain("JSONExtractArrayRaw(Attributes['langwatch.labels'])");
    expect(sql).toContain(
      " OR ((TenantId, TraceId) IN (SELECT TenantId, TraceId FROM trace_labels",
    );
    expect(sql).toContain("HAVING argMax(Removed, UpdatedAt) = 0");
    expect(Object.values(params)).toContain("needs-review");
  });

  /** @scenario "A negated label filter excludes both kinds of label" */
  it("excludes traces with either kind of label", () => {
    const { sql } = explorerSql("NOT label:needs-review");

    expect(sql).toContain("NOT arrayExists(");
    expect(sql).toContain("(TenantId, TraceId) NOT IN (SELECT TenantId, TraceId FROM trace_labels");
    expect(sql).not.toMatch(/NOT \(\(TenantId/);
  });

  /** @scenario "The label filter matches a platform label as well as an SDK label" */
  it("unions the legacy metadata.labels filter with the platform labels too", () => {
    const builder = clickHouseFilterConditions["metadata.labels"];
    if (!builder) throw new Error("metadata.labels has no builder");

    const { sql } = builder({ values: ["needs-review"], paramId: "f0" });

    expect(sql).toContain("hasAny(");
    expect(sql).toContain(
      "OR (ts.TenantId, ts.TraceId) IN (SELECT TenantId, TraceId FROM trace_labels WHERE TenantId = {tenantId:String} AND Label IN ({f0_values:Array(String)})",
    );
  });
});

describe("the Label facet", () => {
  /** @scenario "The Label facet lists platform labels beside SDK labels" */
  it("counts SDK labels and current platform labels of the window's traces", () => {
    const { sql, params } = LABEL_FACET.queryBuilder({ timeRange, limit: 10, offset: 0 });

    expect(sql).toContain("JSONExtractArrayRaw(Attributes['langwatch.labels'])");
    expect(sql).toContain("UNION ALL");
    expect(sql).toContain("FROM trace_labels");
    expect(sql).toContain("HAVING argMax(Removed, UpdatedAt) = 0");
    expect(sql).toContain("SELECT DISTINCT TenantId, TraceId, facet_value");
    expect(params).toMatchObject({ timeFrom: 1_000, timeTo: 2_000, limit: 10, offset: 0 });
  });
});
