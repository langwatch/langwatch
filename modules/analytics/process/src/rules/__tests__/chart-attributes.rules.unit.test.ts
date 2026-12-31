/**
 * Which attributes a chart is grouped, filtered or measured by, and what a feedback keeps.
 * @see specs/lwql/restricted-attributes.feature
 */
import {
  analyticsChartGroupSchema,
  type AnalyticsSeries,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import {
  canReadDocuments,
  chartAttributeReads,
  findRestrictedFields,
  visibleFeedbackEvent,
  withFixedOrigins,
} from "../chart-attributes.rules.ts";

type SeriesFilters = NonNullable<AnalyticsSeries["filters"]>;
type Chart = Parameters<typeof chartAttributeReads>[0];

const fieldsUnder = (hidden: string, chart: Chart) =>
  findRestrictedFields({ reads: chartAttributeReads(chart), hiddenAttributes: [hidden] });

describe("findRestrictedFields", () => {
  /** @scenario "A chart grouped by a restricted attribute is refused" */
  it.each([
    ["metadata.user_id", "langwatch.user_id"],
    ["metadata.thread_id", "gen_ai.conversation.id"],
    ["metadata.customer_id", "langwatch.customer_id"],
    ["metadata.labels", "langwatch.labels"],
    ["metadata.model", "metadata.model"],
    ["metadata.span_type", "langwatch.span.type"],
    ["sentiment.thumbs_up_down", "event.metrics.*"],
  ])("names a grouping by %s under a rule on %s", (groupBy, rule) => {
    expect(fieldsUnder(rule, { groupBy })).toEqual([groupBy]);
    expect(fieldsUnder("acme.plan", { groupBy })).toEqual([]);
  });

  it("knows what every chart grouping reads", () => {
    const readsNoAttribute = [
      "topics.topics",
      "traces.trace_name",
      "evaluations.evaluation_passed",
      "evaluations.evaluation_label",
      "evaluations.evaluation_processing_state",
      "error.has_error",
    ];
    const without = analyticsChartGroupSchema.options.filter(
      (groupBy) => chartAttributeReads({ groupBy }).length === 0,
    );

    expect(without).toEqual(readsNoAttribute);
  });

  /** @scenario "A chart filtered by a restricted attribute is refused" */
  it.each<[string, SeriesFilters, string]>([
    ["a user", { "metadata.user_id": ["u-1"] }, "langwatch.user_id"],
    ["a metadata key", { "metadata.key": ["acme·plan"] }, "acme.plan"],
    ["a metadata value", { "metadata.value": { acme·plan: ["gold"] } }, "acme.*"],
    ["a value holding a key", { "metadata.value": { acme: ['{"plan":"x"}'] } }, "acme.plan"],
    ["a metadata key", { "metadata.key": ["salary_band"] }, "metadata.salary_band"],
    [
      "a metadata value",
      { "metadata.value": { salary_band: ["b2"] } },
      "langwatch.metadata.salary_band",
    ],
    ["an event's type", { "events.event_type": ["refund_asked"] }, "event.type"],
    ["an event's metric", { "events.metrics.key": { vote: ["score"] } }, "event.type"],
    ["an event's detail", { "events.event_details.key": { vote: ["note"] } }, "event.type"],
    ["an event's score", { "events.metrics.value": { vote: { score: ["1", "2"] } } }, "event.*"],
    ["an event's detail", { "events.event_details.key": { vote: ["note"] } }, "event.details.note"],
  ])("names a filter by %s, on the chart or on a series", (_, filters, rule) => {
    const field = Object.keys(filters);
    const series = [{ metric: "metadata.trace_id", aggregation: "cardinality" as const, filters }];

    expect(fieldsUnder(rule, { filters })).toEqual(field);
    expect(fieldsUnder(rule, { series })).toEqual(field);
    expect(fieldsUnder("acme.other", { filters, series })).toEqual([]);
  });

  /** @scenario "A chart that names no value of a restricted attribute is answered" */
  it("allows an empty filter and a count of users, but not a score taken from an event", () => {
    const users = { metric: "metadata.user_id", aggregation: "cardinality" as const };
    const score = { metric: "events.event_score", aggregation: "avg" as const, key: "review" };

    expect(
      fieldsUnder("*", {
        filters: { "metadata.user_id": [] },
        series: [users],
        groupBy: undefined,
      }),
    ).toEqual([]);
    expect(fieldsUnder("event.metrics.score", { series: [score] })).toEqual(["events.event_score"]);
    expect(fieldsUnder("event.metrics.stars", { series: [{ ...score, subkey: "stars" }] })).toEqual(
      ["events.event_score"],
    );
  });
});

describe("a metric taken from an attribute", () => {
  const under = (rule: string, series: AnalyticsSeries) => fieldsUnder(rule, { series: [series] });

  /** @scenario "A chart measured by a restricted attribute is refused" */
  it("names a metric counted for one type of event", () => {
    const typed = {
      metric: "events.event_type",
      aggregation: "cardinality" as const,
      key: "refund_asked",
    };

    expect(under("event.type", typed)).toEqual(["events.event_type"]);
    expect(under("event.type", { ...typed, key: undefined })).toEqual([]);
    expect(under("acme.*", typed)).toEqual([]);
  });

  /** @scenario "A chart measured by a restricted attribute is refused" */
  it.each([
    ["metadata.user_id", "langwatch.user_id"],
    ["metadata.thread_id", "gen_ai.conversation.id"],
    ["sentiment.thumbs_up_down", "event.metrics.vote"],
  ] as const)("allows a count of %s and names any other aggregation", (metric, rule) => {
    expect(under(rule, { metric, aggregation: "cardinality" })).toEqual([]);
    expect(under(rule, { metric, aggregation: "max" })).toEqual([metric]);
  });
});

describe("a chart that leaves out traces by their origin", () => {
  const RULE = "langwatch.origin";

  /** @scenario "A chart that leaves out an origin is refused when the origin is restricted" */
  it("names the origins left out, but not Langy's, which every chart may leave out", () => {
    expect(fieldsUnder(RULE, { excludeOrigins: ["simulation"] })).toEqual(["excludeOrigins"]);
    expect(fieldsUnder(RULE, { excludeOrigins: ["langy", "simulation"] })).toEqual([
      "excludeOrigins",
    ]);
    expect(fieldsUnder(RULE, { excludeOrigins: ["langy"] })).toEqual([]);
    expect(fieldsUnder("acme.*", { excludeOrigins: ["simulation"] })).toEqual([]);
  });

  /** @scenario "A chart counts the same with and without Langy's traces when the origin is restricted" */
  it("leaves Langy's traces out whether or not that was asked", () => {
    const shown = (excludeOrigins: string[] | undefined, rule: string) =>
      withFixedOrigins({ input: { excludeOrigins }, hiddenAttributes: [rule] }).excludeOrigins;

    expect(shown(undefined, RULE)).toEqual(["langy"]);
    expect(shown([], RULE)).toEqual(["langy"]);
    expect(shown(["langy"], RULE)).toEqual(["langy"]);
    expect(shown(undefined, "acme.*")).toBeUndefined();
    expect(shown([], "acme.*")).toEqual([]);
  });
});

describe("canReadDocuments", () => {
  const open: LangWatchQLProtections = {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    catalogue: { permissions: [] },
  };

  const rules: [string, Partial<LangWatchQLProtections>][] = [
    ["captured input", { canSeeCapturedInput: false }],
    ["captured output", { canSeeCapturedOutput: false }],
    ["the documents' attribute", { hiddenAttributes: ["langwatch.rag.*"] }],
    ["tool calls", { contentCategories: { tools: { canSee: false } } }],
  ];

  /** @scenario "The documents an app used are refused when a rule hides them" */
  it.each(rules)("shows no document under a rule on %s", (_, rule) => {
    expect(canReadDocuments({ ...open, ...rule })).toBe(false);
    expect(canReadDocuments({ ...open, hiddenAttributes: ["acme.*"] })).toBe(true);
  });
});

describe("visibleFeedbackEvent", () => {
  /** @scenario "Feedback is listed without its restricted details" */
  it("leaves out the details and scores the rule names", () => {
    const event = {
      event_id: "event-1",
      event_type: "thumbs_up_down",
      trace_id: "trace-1",
      timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
      metrics: [{ key: "vote", value: 1 }],
      event_details: [
        { key: "event.details.note", value: "private" },
        { key: "reason", value: "clear" },
      ],
    };
    const seen = (...hiddenAttributes: string[]) =>
      visibleFeedbackEvent({ event, hiddenAttributes });

    expect(seen()).toEqual(event);
    expect(seen("event.details.note").event_details).toEqual([{ key: "reason", value: "clear" }]);
    expect(seen("metrics.vote").metrics).toEqual([]);
    expect(seen("event.type")).toEqual({ ...event, event_type: "[REDACTED]" });
    expect(seen("event.details.reason", "event.metrics.vote")).toMatchObject({
      metrics: [],
      event_details: [{ key: "event.details.note" }],
    });
  });
});
