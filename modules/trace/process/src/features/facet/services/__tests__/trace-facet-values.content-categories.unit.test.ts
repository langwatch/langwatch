/**
 * Facet values of captured content follow the viewer's content categories.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { CategoryVisibility, Protections, TraceListRead } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceTopicNamingService } from "../../../topic/services/trace-topic-naming.service.ts";
import { CLICKHOUSE_FACET_CATALOG } from "../../repositories/clickhouse/clickhouse.trace-facet-registry.mapper.ts";
import { NAME_FACET_KEYS, TraceFacetValuesService } from "../trace-facet-values.service.ts";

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

const UNLISTED_FACETS = [
  "span.attribute.tool_input",
  "span.attribute.function_args",
  "span.attribute.tool.parameters",
  "span.attribute.crewai.task.tool_output",
  "span.attribute.gen_ai.tool.description",
  "span.attribute.gen_ai.tool.definitions",
  "span.attribute.full_command",
  "span.attribute.tool_args_0",
  "span.attribute.tool_kwargs",
  "span.attribute.model_request_parameters",
  "span.attribute.error",
  "span.attribute.status.message",
  "span.attribute.span.error.message",
  "span.attribute.otel.status_description",
  "span.attribute.file_path",
  "span.attribute.llm.input_messages.1.message.content",
  "trace.attribute.tool_input",
  "event.attribute.content",
  "event.attribute.message",
  "event.attribute.output",
  "event.attribute.gen_ai.evaluation.explanation",
  "event.attribute.app.step",
  "span.attribute.pydantic_ai.all_messages",
  "span.attribute.app.release_channel",
  "trace.attribute.metadata.team",
  "span.attribute.error.type",
  "event.attribute.exception.type",
];
const LISTED_FACETS = [
  "span.attribute.tool_name",
  "span.attribute.gen_ai.tool.name",
  "span.attribute.gen_ai.tool.call.id",
  "span.attribute.gen_ai.request.model",
  "span.attribute.gen_ai.usage.input_tokens",
  "span.attribute.otel.status_code",
  "trace.attribute.langwatch.labels",
  "event.attribute.tool_name",
];

describe("given attributes a facet cannot tie to a span or event", () => {
  describe("when a viewer who cannot see tool calls asks for their values", () => {
    /** @scenario "Facet values under an unlisted attribute are withheld" */
    it.each(UNLISTED_FACETS)("withholds %s", (field) => {
      expect(resolves(field, hidden)).toBe(false);
    });

    /** @scenario "Facet values under an unlisted attribute are withheld" */
    it.each(LISTED_FACETS)("still offers %s", (field) => {
      expect(resolves(field, hidden)).toBe(true);
    });
  });

  describe("when a viewer who can see tool calls asks for their values", () => {
    /** @scenario "Facet values under an unlisted attribute are withheld" */
    it.each([...UNLISTED_FACETS, ...LISTED_FACETS])("offers %s", (field) => {
      expect(resolves(field, visible)).toBe(true);
    });
  });
});

describe("given the attributes holding a trace's media references", () => {
  const mediaRefFacets = [
    "trace.attribute.langwatch.reserved.media_refs.input",
    "trace.attribute.langwatch.reserved.media_refs.output",
  ];

  /** @scenario "The addresses of a tool's images are withheld from facets and filters" */
  it.each(mediaRefFacets)("withholds %s from a viewer who cannot see tool calls", (field) => {
    expect(resolves(field, hidden)).toBe(false);
  });

  /** @scenario "The addresses of a tool's images are withheld from facets and filters" */
  it.each(mediaRefFacets)("offers %s to a viewer who can see tool calls", (field) => {
    expect(resolves(field, visible)).toBe(true);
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

describe("given the sidebar's prompt versions, listed as a range", () => {
  const payload = {
    facets: [
      {
        key: "promptVersion",
        kind: "range" as const,
        label: "Prompt version",
        group: "trace" as const,
        min: 1,
        max: 7,
      },
    ],
    pending: false,
  };
  const readUnder = (pattern: string) =>
    TraceFacetValuesService.withholdFacetTopValues({
      result: payload,
      protections: {
        ...protectionsFor(visible),
        hiddenAttributes: [{ pattern, visibleTo: "Admins" }],
      },
    });

  /** @scenario "The filters offer no value or name of a restricted attribute" */
  it("leaves the range out under a rule on the version, and keeps it under another", () => {
    expect(readUnder("langwatch.prompt.version.number").facets).toEqual([]);
    expect(readUnder("acme.*").facets).toEqual(payload.facets);
  });
});

describe("given the facets that list attribute names", () => {
  /** @scenario "The filters offer no value or name of a restricted attribute" */
  it("knows every one the catalogue holds", () => {
    const listed = CLICKHOUSE_FACET_CATALOG.registry
      .filter(({ kind }) => kind === "dynamic_keys")
      .map(({ key }) => key);

    expect(listed.filter((key) => !NAME_FACET_KEYS.has(key))).toEqual([]);
    expect(listed).not.toEqual([]);
  });
});

describe("given events whose metrics the event facet tallies", () => {
  const metric = (key: string, ...values: string[]) => ({
    key: `event.metrics.${key}`,
    values: values.map((value) => ({ value, count: 1 })),
  });
  const vote = metric("vote", "1", "-1");
  const eventFacet = (eventMetrics: Record<string, ReturnType<typeof metric>[]>) => ({
    facets: [
      {
        key: "event",
        kind: "categorical" as const,
        label: "Event name",
        group: "span" as const,
        topValues: Object.entries(eventMetrics).map(([value, metrics]) => ({
          value,
          count: 2,
          eventMetrics: metrics,
        })),
        totalDistinct: 2,
      },
    ],
    pending: false,
  });
  const captured = eventFacet({
    thumbs_up_down: [metric("vote", "1", "-1", "4471"), metric("balance", "912.40")],
    lookup: [metric("vote", "1"), metric("balance", "912.40")],
  });
  const topValuesFor = (protections: Protections) =>
    TraceFacetValuesService.withholdFacetTopValues({ result: captured, protections }).facets[0]
      ?.topValues;

  describe("when a viewer who cannot see tool calls reads the sidebar", () => {
    /** @scenario "The event facet lists only the metric values the timeline shows" */
    it("lists the event names and a feedback event's votes alone", () => {
      expect(topValuesFor(protectionsFor(hidden))).toEqual([
        { value: "thumbs_up_down", count: 2, eventMetrics: [vote] },
        { value: "lookup", count: 2 },
      ]);
    });

    /** @scenario "The event facet lists only the metric values the timeline shows" */
    it("lists no vote where the timeline hides it as well", () => {
      const names = [
        { value: "thumbs_up_down", count: 2 },
        { value: "lookup", count: 2 },
      ];
      const byInput = { ...protectionsFor(hidden), canSeeCapturedInput: false };
      const byRule = {
        ...protectionsFor(hidden),
        hiddenAttributes: [{ pattern: "event.metrics.*", visibleTo: "Admins" }],
      };

      expect(topValuesFor(byInput)).toEqual(names);
      expect(topValuesFor(byRule)).toEqual(names);
    });
  });

  describe("when a viewer who can see tool calls, or on a project without a rule, reads it", () => {
    /** @scenario "The event facet lists only the metric values the timeline shows" */
    it.each<[string, Protections]>([
      ["a tools viewer", protectionsFor(visible)],
      ["no rule", { canSeeCapturedInput: true, canSeeCapturedOutput: true }],
    ])("returns every metric value as recorded: %s", (_who, protections) => {
      expect(
        TraceFacetValuesService.withholdFacetTopValues({ result: captured, protections }),
      ).toBe(captured);
    });
  });
});
