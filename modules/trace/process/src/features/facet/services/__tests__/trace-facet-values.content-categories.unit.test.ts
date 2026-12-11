/**
 * Facet values of captured content follow the viewer's content categories.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { CategoryVisibility, Protections, TraceListRead } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceTopicNamingService } from "../../../topic/services/trace-topic-naming.service.ts";
import { CLICKHOUSE_FACET_CATALOG } from "../../repositories/clickhouse/clickhouse.trace-facet-registry.mapper.ts";
import { TraceFacetValuesService } from "../trace-facet-values.service.ts";

const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };

function protectionsFor(tools: CategoryVisibility): Protections {
  return {
    canSeeCosts: true,
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: { input: visible, output: visible, system: visible, tools },
  };
}

const service = TraceFacetValuesService.create({
  repository: createApiFixture<TraceListRead>({}, "list repository"),
  topicNaming: TraceTopicNamingService.create({
    topicNames: { findNamesByIds: async () => new Map() },
  }),
  facets: CLICKHOUSE_FACET_CATALOG,
});

function resolves(field: string, tools: CategoryVisibility): boolean {
  try {
    service.resolveFacetKey({ field, protections: protectionsFor(tools) });
    return true;
  } catch (error) {
    if ((error as { code?: string }).code !== "trace_attribute_values_withheld") throw error;
    return false;
  }
}

describe("given a viewer who cannot see tool calls", () => {
  describe("when the viewer asks for a content attribute's values", () => {
    /** @scenario "Facet values of tool-call content are withheld" */
    it.each([
      "span.attribute.gen_ai.tool.call.arguments",
      "span.attribute.gen_ai.tool.call.result",
      "span.attribute.langwatch.input",
      "span.attribute.langwatch.output",
      "span.attribute.exception.message",
      "errorMessage",
    ])("withholds %s", (field) => {
      expect(resolves(field, hidden)).toBe(false);
    });

    /** @scenario "Facet values of tool-call content are withheld" */
    it("still offers another attribute's values", () => {
      expect(resolves("span.attribute.service.name", hidden)).toBe(true);
    });
  });
});

describe("given a viewer who can see tool calls", () => {
  describe("when the viewer asks for a tool-call attribute's values", () => {
    /** @scenario "Facet values of tool-call content are withheld" */
    it("offers them", () => {
      expect(resolves("span.attribute.gen_ai.tool.call.arguments", visible)).toBe(true);
    });

    /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
    it("offers the error messages", () => {
      expect(resolves("errorMessage", visible)).toBe(true);
    });
  });
});

describe("given the sidebar's facet payload", () => {
  const payload = {
    facets: [
      {
        key: "errorMessage",
        kind: "categorical" as const,
        label: "Error message",
        group: "trace" as const,
        topValues: [{ value: "acct 4471 missing", count: 1 }],
        totalDistinct: 1,
      },
      {
        key: "status",
        kind: "categorical" as const,
        label: "Status",
        group: "trace" as const,
        topValues: [{ value: "error", count: 1 }],
        totalDistinct: 1,
      },
    ],
    pending: false,
  };

  describe("when a viewer who cannot see tool calls reads it", () => {
    /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
    it("lists no error messages and keeps the other facets' values", () => {
      const out = TraceFacetValuesService.withholdFacetTopValues({
        result: payload,
        protections: protectionsFor(hidden),
      });

      expect(out.facets.map((facet) => facet.topValues)).toEqual([
        [],
        [{ value: "error", count: 1 }],
      ]);
      expect(out.facets.map((facet) => facet.totalDistinct)).toEqual([0, 1]);
    });
  });

  describe("when a viewer who can see tool calls reads it", () => {
    /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
    it("returns it unchanged", () => {
      expect(
        TraceFacetValuesService.withholdFacetTopValues({
          result: payload,
          protections: protectionsFor(visible),
        }),
      ).toBe(payload);
    });
  });

  describe("when one facet's values are paged", () => {
    /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
    it("withholds the error messages from a viewer who cannot see tool calls", () => {
      expect(
        TraceFacetValuesService.withholdsFacetValues({
          facetKey: "errorMessage",
          protections: protectionsFor(hidden),
        }),
      ).toBe(true);
      expect(
        TraceFacetValuesService.withholdsFacetValues({
          facetKey: "status",
          protections: protectionsFor(hidden),
        }),
      ).toBe(false);
    });
  });
});
