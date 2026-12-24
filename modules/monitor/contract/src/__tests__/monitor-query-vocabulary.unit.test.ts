/**
 * @vitest-environment node
 * The filter vocabulary and the match plan derived from described conditions.
 * @see modules/monitor/specs/monitor-dependent-evaluations.feature
 */
import type { LangWatchQLCondition, LangWatchQLExpression } from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import { deriveMonitorMatchPlan, recogniseMonitorCondition } from "../monitor-query-vocabulary.ts";

const column = (name: string): LangWatchQLExpression => ({ kind: "column", name });
const literal = (value: string | number): LangWatchQLExpression => ({ kind: "literal", value });
const call = (name: string, ...args: LangWatchQLExpression[]): LangWatchQLExpression => ({
  kind: "call",
  name,
  arguments: args,
});
const condition = (text: string, expression: LangWatchQLExpression): LangWatchQLCondition => ({
  text,
  expression,
});
const traceIdIn = (view: string, ...conditions: LangWatchQLCondition[]): LangWatchQLExpression =>
  call("in", column("TraceId"), { kind: "subquery", view, columns: ["TraceId"], conditions });

const channelIsWeb = condition(
  "Attributes['metadata.channel'] = 'web'",
  call(
    "equals",
    call("arrayElement", column("Attributes"), literal("metadata.channel")),
    literal("web"),
  ),
);
const usesModel = condition(
  "has(Models, 'gpt-6-luna')",
  call("has", column("Models"), literal("gpt-6-luna")),
);
const custom = condition(
  "length(TraceName) > 3",
  call("greater", call("length", column("TraceName")), literal(3)),
);

function plan(input: Partial<Parameters<typeof deriveMonitorMatchPlan>[0]>) {
  return deriveMonitorMatchPlan({
    level: "trace",
    conditions: [],
    selections: [],
    endRule: null,
    endConditions: [],
    ...input,
  });
}

describe("the online evaluation match plan", () => {
  describe("when every condition is in the vocabulary at trace level", () => {
    /** @scenario "The query is stored with the match plan derived from it" */
    it("runs each on the arriving trace in streaming mode", () => {
      const derived = plan({ conditions: [channelIsWeb, usesModel] });

      expect(derived.mode).toBe("streaming");
      expect(derived.conditions.map(({ kind, runsOn }) => ({ kind, runsOn }))).toEqual([
        { kind: "attribute", runsOn: "arriving_trace" },
        { kind: "model", runsOn: "arriving_trace" },
      ]);
      expect(derived.reads).toEqual(["trace"]);
    });

    it("names a variable after each aliased selection", () => {
      const derived = plan({
        selections: [
          {
            text: "llm_readable_trace(TraceId) AS transcript",
            alias: "transcript",
            appFunction: "llm_readable_trace",
          },
          { text: "TraceId", alias: null, appFunction: null },
        ],
      });

      expect(derived.variables).toEqual([
        {
          name: "transcript",
          appFunction: "llm_readable_trace",
          text: "llm_readable_trace(TraceId) AS transcript",
          source: "trace_digest",
        },
      ]);
    });
  });

  describe("when a condition is outside the vocabulary", () => {
    /** @scenario "A condition outside the vocabulary moves the plan to a micro-batch" */
    it("keeps it as custom on a one-minute micro-batch", () => {
      const derived = plan({ conditions: [channelIsWeb, custom] });

      expect(derived.mode).toBe("microbatch");
      expect(derived.conditions[1]).toMatchObject({ kind: "custom", runsOn: "trace_microbatch" });
      expect(derived.conditions[0]).toMatchObject({ runsOn: "arriving_trace" });
    });
    /** @scenario "A condition outside the vocabulary moves the plan to a micro-batch" */
    it("keeps a subquery that cuts its own rows with a LIMIT or HAVING as custom", () => {
      const named = condition(
        "SpanName = 'search'",
        call("equals", column("SpanName"), literal("search")),
      );
      const limited: LangWatchQLExpression = call("in", column("TraceId"), {
        kind: "subquery",
        view: "spans",
        columns: ["TraceId"],
        conditions: [named],
        narrowed: true,
      });

      expect(recogniseMonitorCondition(limited).kind).toBe("custom");
      expect(recogniseMonitorCondition(traceIdIn("spans", named)).kind).toBe("span");
    });
  });

  describe("when a condition reads another evaluation's result", () => {
    /** @scenario "A condition on another evaluation's result depends on that monitor" */
    it("reads evaluations and depends on that monitor", () => {
      const failed = condition(
        "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor-a' AND Passed = 0)",
        traceIdIn(
          "evaluations",
          condition(
            "EvaluatorId = 'monitor-a'",
            call("equals", column("EvaluatorId"), literal("monitor-a")),
          ),
          condition("Passed = 0", call("equals", column("Passed"), literal(0))),
        ),
      );

      const derived = plan({ conditions: [failed] });

      expect(derived.conditions[0]).toMatchObject({ kind: "evaluation", dependsOn: "monitor-a" });
      expect(derived.reads).toEqual(["evaluations"]);
      expect(derived.dependsOn).toEqual(["monitor-a"]);
    });

    describe("and the plan decides whether it runs after that evaluation", () => {
      const onMonitorA = (...inner: LangWatchQLCondition[]) => [
        condition(
          "EvaluatorId = 'monitor-a'",
          call("equals", column("EvaluatorId"), literal("monitor-a")),
        ),
        ...inner,
      ];
      const statusIs = (name: string, value: string | string[]) =>
        condition("Status", call(name, column("Status"), { kind: "literal", value }));
      const derive = (expression: LangWatchQLExpression, level: "trace" | "conversation") =>
        deriveMonitorMatchPlan({
          level,
          conditions: [condition("on monitor-a", expression)],
          selections: [],
          endRule: null,
          endConditions: [],
        });

      /** @scenario "Only a positive IN on results another evaluation reports makes a query run after it" */
      it.each([
        ["a positive IN", traceIdIn("evaluations", ...onMonitorA()), ["monitor-a"]],
        [
          "a positive IN cut by a LIMIT",
          call("in", column("TraceId"), {
            kind: "subquery",
            view: "evaluations",
            columns: ["TraceId"],
            conditions: onMonitorA(),
            narrowed: true,
          }),
          ["monitor-a"],
        ],
        [
          "a status a result is reported with",
          traceIdIn("evaluations", ...onMonitorA(statusIs("equals", "error"))),
          ["monitor-a"],
        ],
        [
          "a list of reported statuses",
          traceIdIn("evaluations", ...onMonitorA(statusIs("in", ["error", "skipped"]))),
          ["monitor-a"],
        ],
        [
          "a NOT IN",
          call("notIn", column("TraceId"), {
            kind: "subquery",
            view: "evaluations",
            columns: ["TraceId"],
            conditions: onMonitorA(),
          }),
          [],
        ],
        [
          "a status no result is reported with",
          traceIdIn("evaluations", ...onMonitorA(statusIs("equals", "in_progress"))),
          [],
        ],
        [
          "a status it must not have",
          traceIdIn("evaluations", ...onMonitorA(statusIs("notEquals", "error"))),
          [],
        ],
      ] as const)("decides for %s", (_, expression, runsAfter) => {
        const derived = derive(expression, "trace");

        expect(derived.runsAfter).toEqual(runsAfter);
        expect(derived.dependsOn).toEqual(["monitor-a"]);
      });

      it("runs after nothing at conversation level", () => {
        expect(derive(traceIdIn("evaluations", ...onMonitorA()), "conversation").runsAfter).toEqual(
          [],
        );
      });
    });

    it("leaves an evaluation subquery naming no evaluator as custom", () => {
      const anyFailure = traceIdIn(
        "evaluations",
        condition("Passed = 0", call("equals", column("Passed"), literal(0))),
      );

      expect(recogniseMonitorCondition(anyFailure).kind).toBe("custom");
    });
  });

  describe("when a condition reads the spans of the trace", () => {
    /** @scenario "A span condition reads the spans of the matched trace" */
    it("reads spans, and span content when it compares content", () => {
      const named = traceIdIn(
        "spans",
        condition("SpanName = 'search'", call("equals", column("SpanName"), literal("search"))),
      );
      const content = traceIdIn(
        "spans",
        condition(
          "JSONExtractString(CapturedOutput, 'status') = 'error'",
          call(
            "equals",
            call("JSONExtractString", column("CapturedOutput"), literal("status")),
            literal("error"),
          ),
        ),
      );

      expect(recogniseMonitorCondition(named)).toEqual({
        kind: "span",
        reads: ["spans"],
        dependsOn: null,
      });
      expect(recogniseMonitorCondition(content).reads).toEqual(["spans", "span_content"]);
    });
  });

  describe("when a condition keeps traces that called a tool or ended their conversation", () => {
    /** @scenario "A Tool called or Conversation ended condition is judged on the micro-batch" */
    it("reads spans and runs on the micro-batch, since no streaming filter can say it", () => {
      const spanType = call(
        "arrayElement",
        column("SpanAttributes"),
        literal("langwatch.span.type"),
      );
      const ended = call(
        "arrayElement",
        column("SpanAttributes"),
        literal("langwatch.conversation.ended"),
      );
      const toolCalled = condition(
        "TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.span.type'] = 'tool' AND SpanName = 'issue_refund')",
        traceIdIn(
          "spans",
          condition(
            "SpanAttributes['langwatch.span.type'] = 'tool'",
            call("equals", spanType, literal("tool")),
          ),
          condition(
            "SpanName = 'issue_refund'",
            call("equals", column("SpanName"), literal("issue_refund")),
          ),
        ),
      );
      const conversationEnded = condition(
        "TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.conversation.ended'] = 'true')",
        traceIdIn(
          "spans",
          condition(
            "SpanAttributes['langwatch.conversation.ended'] = 'true'",
            call("equals", ended, literal("true")),
          ),
        ),
      );

      const derived = plan({ conditions: [toolCalled, conversationEnded] });

      expect(derived.conditions.map(({ kind, runsOn }) => ({ kind, runsOn }))).toEqual([
        { kind: "span", runsOn: "trace_microbatch" },
        { kind: "span", runsOn: "trace_microbatch" },
      ]);
    });
  });

  describe("when the level is conversation with an end rule", () => {
    /** @scenario "A conversation end rule reads its condition as one more condition" */
    it("ends on the rule and runs the end condition on the arriving trace", () => {
      const derived = plan({
        level: "conversation",
        conditions: [channelIsWeb],
        endRule: {
          onEndedAttribute: true,
          alsoEndsWhen: "has(Models, 'gpt-6-luna')",
          quietMinutes: 30,
        },
        endConditions: [usesModel],
      });

      expect(derived.mode).toBe("conversation_end");
      expect(derived.conditions[0]?.runsOn).toBe("conversation");
      expect(derived.end).toEqual({
        onEndedAttribute: true,
        quietMinutes: 30,
        conditions: [expect.objectContaining({ kind: "model", runsOn: "arriving_trace" })],
      });
    });
  });

  describe("when the level is batch", () => {
    /** @scenario "A batch evaluation runs over its scheduled window" */
    it("runs every condition on the window, the period bounds included", () => {
      const from = condition(
        "OccurredAt >= {dashboard_context_period_start:DateTime64(3)}",
        call("greaterOrEquals", column("OccurredAt"), {
          kind: "parameter",
          name: "dashboard_context_period_start",
          type: "DateTime64(3)",
        }),
      );

      const derived = plan({ level: "batch", conditions: [from, channelIsWeb] });

      expect(derived.mode).toBe("scheduled");
      expect(derived.conditions.map(({ kind, runsOn }) => ({ kind, runsOn }))).toEqual([
        { kind: "period", runsOn: "window" },
        { kind: "attribute", runsOn: "window" },
      ]);
    });
  });

  it("recognises text search on the captured input", () => {
    const contains = call(
      "greater",
      call("positionCaseInsensitive", column("CapturedInput"), literal("refund")),
      literal(0),
    );

    expect(recogniseMonitorCondition(contains)).toEqual({
      kind: "text_contains",
      reads: ["trace_content"],
      dependsOn: null,
    });
  });
});
