/**
 * Trace's real in-memory filter evaluation, composed as `trace.app.ts` composes it, for a peer's
 * suite that proves a match plan judges the same traces as something else (ADR-239).
 */
import type { TraceApi } from "@langwatch/trace-contract";

import { ClickHouseTraceFacetRegistryRepository } from "../../features/facet/repositories/clickhouse/clickhouse.trace-facet-registry.repository.ts";
import { TraceQueryEvaluationService } from "../../features/query/services/trace-query-evaluation.service.ts";
import { TraceQueryFieldsService } from "../../features/query/services/trace-query-fields.service.ts";
import { TraceQueryTranslationService } from "../../features/query/services/trace-query-translation.service.ts";

export type TraceFilterQueryMatcher = Pick<TraceApi, "matchesFilterQuery">;

export function traceFilterQueryMatcher(): TraceFilterQueryMatcher {
  const fields = TraceQueryFieldsService.create({
    facetRegistry: ClickHouseTraceFacetRegistryRepository.create(),
  });
  const translation = TraceQueryTranslationService.create({ fields });
  const evaluation = TraceQueryEvaluationService.create({ fields, translation });
  return {
    matchesFilterQuery: (input) =>
      evaluation.traceMatchesQuery(input.query, {
        summary: input.foldState,
        evaluations: input.evaluations,
        events: input.events,
        spans: input.spans ?? null,
      }),
  };
}
