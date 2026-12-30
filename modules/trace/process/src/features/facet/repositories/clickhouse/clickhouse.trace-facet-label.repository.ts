import { tenantSet } from "@langwatch/clickhouse-markers";

import type {
  FacetQuery,
  FacetQueryContext,
  QueryBuilderCategoricalDef,
} from "../../rules/trace-facet-registry.rules.ts";
import { ClickHouseTraceFacetQueryRepository } from "./clickhouse.trace-facet-query.repository.ts";

class ClickHouseTraceFacetLabelRepository {
  private constructor(private readonly facetQueries: ClickHouseTraceFacetQueryRepository) {}

  static create(): ClickHouseTraceFacetLabelRepository {
    return new ClickHouseTraceFacetLabelRepository(ClickHouseTraceFacetQueryRepository.create());
  }

  /**
   * Discovers trace labels from the JSON-encoded langwatch.labels attribute and from the current
   * platform labels (`trace_labels`) of the traces in the window, one count per trace and label;
   * a trace is keyed with its tenant, since a read may span several projects.
   */
  buildLabelFacetQuery(ctx: FacetQueryContext): FacetQuery {
    const where = this.facetQueries.buildTimeWhere("OccurredAt", ctx);
    const prefixFilter = ctx.prefix
      ? "AND lower(facet_value) ILIKE concat({prefix:String}, '%')"
      : "";

    return {
      sql: `
        SELECT
          facet_value,
          count() AS cnt,
          count() OVER () AS total_distinct
        FROM (
          SELECT DISTINCT TenantId, TraceId, facet_value
          FROM (
            SELECT TenantId, TraceId, trim(BOTH '"' FROM label) AS facet_value
            FROM (
              SELECT TenantId, TraceId, arrayJoin(JSONExtractArrayRaw(Attributes['langwatch.labels'])) AS label
              FROM trace_summaries
              WHERE ${where}
                AND Attributes['langwatch.labels'] != ''
                AND Attributes['langwatch.labels'] != '[]'
            )
            WHERE label != '' AND label != 'null'
            UNION ALL
            SELECT TenantId, TraceId, Label AS facet_value
            FROM trace_labels
            WHERE ${tenantSet()}
              AND (TenantId, TraceId) IN (
                SELECT TenantId, TraceId FROM trace_summaries WHERE ${where}
              )
            GROUP BY TenantId, TraceId, Label, Source
            HAVING argMax(Removed, UpdatedAt) = 0
          )
        )
        WHERE facet_value != ''
          ${prefixFilter}
        GROUP BY facet_value
        ORDER BY cnt DESC
        LIMIT {limit:UInt32} OFFSET {offset:UInt32}
      `,
      params: {
        ...this.facetQueries.baseParams(ctx),
        ...(ctx.prefix ? { prefix: ctx.prefix } : {}),
      },
    };
  }
}

const labelFacetRepository = ClickHouseTraceFacetLabelRepository.create();

export const LABEL_FACET: QueryBuilderCategoricalDef = {
  key: "label",
  kind: "categorical",
  label: "Label",
  group: "trace",
  table: "trace_summaries",
  queryBuilder: (ctx) => labelFacetRepository.buildLabelFacetQuery(ctx),
};
