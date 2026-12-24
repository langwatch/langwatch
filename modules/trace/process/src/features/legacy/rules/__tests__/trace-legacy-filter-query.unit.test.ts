/**
 * A legacy `filters` document in the filter language, and the proof that both read a trace the
 * same way in memory.
 * @see modules/trace/specs/trace-filter-statement-migration.feature
 */
import type { TraceSummaryData } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { traceQueryEvaluation } from "../../../../services/__tests__/fixtures/trace-query-services.fixtures.ts";
import { PreconditionTraceDataService } from "../../../../services/precondition-trace-data.service.ts";
import { LegacyFilterMatchingService } from "../../services/legacy-filter-matching.service.ts";
import { translateLegacyFiltersToQuery } from "../trace-legacy-filter-query.rules.ts";

const legacyMatcher = LegacyFilterMatchingService.create({
  preconditionTraceData: PreconditionTraceDataService.create(),
});

function foldState(input: {
  attributes?: Record<string, string>;
  topicId?: string | null;
  subTopicId?: string | null;
  models?: string[];
}): TraceSummaryData {
  const summary: Partial<TraceSummaryData> = {
    traceId: "trace-1",
    attributes: input.attributes ?? {},
    topicId: input.topicId ?? null,
    subTopicId: input.subTopicId ?? null,
    models: input.models ?? [],
    containsErrorStatus: false,
    computedInput: null,
    computedOutput: null,
    annotationIds: [],
    traceName: "",
  };
  return summary as TraceSummaryData;
}

const FOLD_STATES: readonly TraceSummaryData[] = [
  foldState({}),
  foldState({
    attributes: {
      "langwatch.user_id": "u1",
      "langwatch.customer_id": "c1",
      "gen_ai.conversation.id": "thread-1",
      "langwatch.origin": "application",
    },
    topicId: "t1",
    subTopicId: "s1",
    models: ["gpt-5", "claude"],
  }),
  foldState({
    attributes: { "langwatch.user_id": "u2", "langwatch.origin": "playground" },
    topicId: "t2",
    models: ["gpt-5-mini"],
  }),
  foldState({ attributes: { "langwatch.user_id": "" }, subTopicId: "s2" }),
];

function translated(filters: Record<string, unknown>): string {
  const result = translateLegacyFiltersToQuery({ filters });
  if (result.kind !== "translated") throw new Error(`translated to ${result.kind}`);
  return result.query;
}

describe("given a legacy filters document translated into the filter language", () => {
  describe("when every field has an equal reading", () => {
    /** @scenario "A legacy document of translated fields becomes one filter" */
    it("ANDs the fields and ORs each field's values", () => {
      expect(translated({ "metadata.user_id": ["u1", "u2"], "topics.topics": ["t1"] })).toBe(
        '(trace.attribute.langwatch.user_id:"u1" OR trace.attribute.langwatch.user_id:"u2") AND topic:"t1"',
      );
    });

    it("skips fields with no condition", () => {
      expect(translateLegacyFiltersToQuery({ filters: { "metadata.user_id": [] } })).toEqual({
        kind: "empty",
      });
    });
  });

  describe("when a field has no equal reading", () => {
    /** @scenario "A legacy field with no equal filter-language reading is named as unsupported" */
    it.each([
      [{ "metadata.labels": ["prod"] }, "metadata.labels"],
      [{ "evaluations.passed": { judge: ["true"] } }, "evaluations.passed"],
      [{ "metadata.user_id": { key: ["u1"] } }, "metadata.user_id"],
      [{ "metadata.user_id": [`a"b`] }, "metadata.user_id"],
      [{ "spans.model": ["gpt-*"] }, "spans.model"],
      [{ "metadata.user_id": [""] }, "metadata.user_id"],
    ])("names the field of %j", (filters, field) => {
      expect(translateLegacyFiltersToQuery({ filters })).toEqual({ kind: "unsupported", field });
    });
  });

  describe("when both matchers read the same fold states", () => {
    const documents: Record<string, unknown>[] = [
      { "metadata.user_id": ["u1"] },
      { "metadata.user_id": ["u1", "u2"] },
      { "metadata.customer_id": ["c1"] },
      { "metadata.thread_id": ["thread-1"] },
      { "traces.origin": ["application"] },
      { "traces.origin": ["playground", "application"] },
      { "topics.topics": ["t1", "t2"] },
      { "topics.subtopics": ["s2"] },
      { "spans.model": ["gpt-5"] },
      { "spans.model": ["claude", "gpt-5-mini"] },
      { "metadata.user_id": ["u1"], "spans.model": ["claude"], "topics.topics": ["t1"] },
    ];

    /** @scenario "A translated legacy document matches the same traces as the legacy matcher" */
    it.each(documents)("answers the same for %j", (filters) => {
      const query = translated(filters);
      for (const state of FOLD_STATES) {
        const legacy = legacyMatcher.matchesTraceFilters({
          filters,
          foldState: state,
          events: null,
        });
        const language = traceQueryEvaluation.traceMatchesQuery(query, {
          summary: state,
          evaluations: null,
          events: null,
          spans: null,
        });
        expect({ state: state.attributes, language }).toEqual({
          state: state.attributes,
          language: legacy,
        });
      }
    });
  });
});
