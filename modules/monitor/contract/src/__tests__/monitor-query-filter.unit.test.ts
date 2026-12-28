/**
 * @vitest-environment node
 * Each vocabulary condition in the trace filter language, and where each variable is read.
 */
import type {
  LangWatchQLCondition,
  LangWatchQLExpression,
  LangWatchQLLiteral,
  LangWatchQLSelection,
} from "@langwatch/analytics-contract";
import { APPLICATION_ORIGINS } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import {
  countMonitorFilterNodes,
  deriveMonitorMatchPlan,
  translateMonitorCondition,
  deriveMonitorVariableBudget,
  deriveMonitorVariableSource,
} from "../monitor-query-vocabulary.ts";

const column = (name: string): LangWatchQLExpression => ({ kind: "column", name });
const literal = (value: LangWatchQLLiteral): LangWatchQLExpression => ({ kind: "literal", value });
const call = (name: string, ...args: LangWatchQLExpression[]): LangWatchQLExpression => ({
  kind: "call",
  name,
  arguments: args,
});
const condition = (expression: LangWatchQLExpression): LangWatchQLCondition => ({
  text: "",
  expression,
});
const traceIdIn = (
  view: string,
  conditions: LangWatchQLExpression[],
  name = "in",
): LangWatchQLExpression =>
  call(name, column("TraceId"), {
    kind: "subquery",
    view,
    columns: ["TraceId"],
    conditions: conditions.map(condition),
  });
const attribute = (op: string, key: string, value: LangWatchQLLiteral) =>
  call(op, call("arrayElement", column("Attributes"), literal(key)), literal(value));
const evaluatorIs = (id: string) => call("equals", column("EvaluatorId"), literal(id));
const textSearch = call(
  "greater",
  call("positionCaseInsensitive", column("CapturedInput"), literal("refund")),
  literal(0),
);

function tracePlan(conditions: LangWatchQLExpression[], selections: LangWatchQLSelection[] = []) {
  return deriveMonitorMatchPlan({
    level: "trace",
    conditions: conditions.map(condition),
    selections,
    endRule: null,
    endConditions: [],
  });
}

describe("the default scope of a trace", () => {
  const originIn = (origins: string[]) => attribute("in", "langwatch.origin", origins);

  /** @scenario "The default scope of a trace is checked as the trace arrives" */
  it("is an origin filter, which reads a missing origin as application, and needs no micro-batch", () => {
    const scope = originIn([...APPLICATION_ORIGINS]);
    expect(translateMonitorCondition(scope)).toBe('origin:"application"');
    expect(tracePlan([scope])).toMatchObject({
      mode: "streaming",
      conditions: [{ runsOn: "arriving_trace", filter: 'origin:"application"' }],
    });
  });

  it("is only that exact list of origins", () => {
    for (const origins of [["application"], ["", "simulation"], ["", "application", "workflow"]]) {
      expect(translateMonitorCondition(originIn(origins))).not.toBe('origin:"application"');
    }
  });
});

describe("translateMonitorCondition", () => {
  describe("when the condition is in the vocabulary", () => {
    /** @scenario "Each vocabulary condition carries its trace filter" */
    it.each<[string, LangWatchQLExpression, string]>([
      [
        "a metadata attribute",
        attribute("equals", "metadata.channel", "web"),
        'trace.attribute.metadata.channel:"web"',
      ],
      [
        "the trace name",
        call("equals", column("TraceName"), literal("checkout")),
        'traceName:"checkout"',
      ],
      ["a cost above a bound", call("greater", column("TotalCost"), literal(0.5)), "cost:>0.5"],
      [
        "a duration at most a bound",
        call("lessOrEquals", column("TotalDurationMs"), literal(2000)),
        "duration:<=2000",
      ],
      ["a model", call("has", column("Models"), literal("gpt-6-luna")), 'model:"gpt-6-luna"'],
      [
        "a span name",
        traceIdIn("spans", [call("equals", column("SpanName"), literal("issue_refund"))]),
        'spanName:"issue_refund"',
      ],
      [
        "another evaluation's label",
        traceIdIn("evaluations", [
          evaluatorIs("monitor-a"),
          call("equals", column("Label"), literal("refund")),
        ]),
        '(evaluator:"monitor-a" AND evaluatorLabel:"refund")',
      ],
      [
        "another evaluation's failure",
        traceIdIn("evaluations", [
          evaluatorIs("monitor-a"),
          call("equals", column("Passed"), literal(0)),
        ]),
        '(evaluator:"monitor-a" AND evaluatorVerdict:fail)',
      ],
      [
        "a list of trace names",
        call("in", column("TraceName"), literal(["a", "b"])),
        '(traceName:"a" OR traceName:"b")',
      ],
    ])("says %s in the trace filter language", (_name, expression, filter) => {
      expect(translateMonitorCondition(expression)).toBe(filter);
    });

    it("quotes every text value, so a value of digits stays text", () => {
      expect(translateMonitorCondition(attribute("equals", "metadata.code", '007 "x"'))).toBe(
        'trace.attribute.metadata.code:"007 \\"x\\""',
      );
    });

    /** @scenario "Each vocabulary condition carries its trace filter" */
    it("runs every condition on the arriving trace in streaming mode", () => {
      const derived = tracePlan([
        attribute("equals", "metadata.channel", "web"),
        call("has", column("Models"), literal("gpt-6-luna")),
        traceIdIn("spans", [call("equals", column("SpanName"), literal("issue_refund"))]),
      ]);

      expect(derived.version).toBe(2);
      expect(derived.mode).toBe("streaming");
      expect(derived.conditions.map((item) => item.runsOn)).toEqual([
        "arriving_trace",
        "arriving_trace",
        "arriving_trace",
      ]);
    });
  });

  /** @scenario "A negated condition keeps a missing value out" */
  it("negates the whole equality for != and for NOT IN", () => {
    expect(translateMonitorCondition(attribute("notEquals", "metadata.channel", "web"))).toBe(
      'NOT (trace.attribute.metadata.channel:"web")',
    );
    expect(
      translateMonitorCondition(
        traceIdIn("spans", [call("equals", column("SpanName"), literal("x"))], "notIn"),
      ),
    ).toBe('NOT (spanName:"x")');
  });

  describe("when the trace filter language cannot say it exactly", () => {
    /** @scenario "A vocabulary condition the trace filter language cannot say exactly runs in the micro-batch" */
    it("keeps the kind and moves the condition to the micro-batch", () => {
      const twoOnOneSpan = traceIdIn("spans", [
        call("equals", column("SpanName"), literal("search")),
        call("equals", column("SpanKind"), literal(3)),
      ]);

      const derived = tracePlan([textSearch, twoOnOneSpan]);

      expect(derived.mode).toBe("microbatch");
      expect(derived.conditions).toEqual([
        expect.objectContaining({
          kind: "text_contains",
          filter: null,
          runsOn: "trace_microbatch",
        }),
        expect.objectContaining({ filter: null, runsOn: "trace_microbatch" }),
      ]);
    });

    /** @scenario "A vocabulary condition the trace filter language cannot say exactly runs in the micro-batch" */
    it("keeps a score list and two conditions on one result column as evaluations on the micro-batch", () => {
      const scoreList = traceIdIn("evaluations", [
        evaluatorIs("monitor-a"),
        call("in", column("Score"), literal([0.1, 0.9])),
      ]);
      const twoLabels = traceIdIn("evaluations", [
        evaluatorIs("monitor-a"),
        call("equals", column("Label"), literal("a")),
        call("equals", column("Label"), literal("b")),
      ]);

      const derived = tracePlan([scoreList, twoLabels]);

      expect(derived.mode).toBe("microbatch");
      expect(derived.conditions).toEqual([
        expect.objectContaining({ kind: "evaluation", filter: null, runsOn: "trace_microbatch" }),
        expect.objectContaining({ kind: "evaluation", filter: null, runsOn: "trace_microbatch" }),
      ]);
    });

    it("leaves an ordering comparison on text untranslated", () => {
      expect(
        translateMonitorCondition(call("greater", column("TraceName"), literal("m"))),
      ).toBeUndefined();
    });
  });

  /** @scenario "A condition on another evaluation's result waits for the micro-batch" */
  it("keeps the filter of another evaluation's result but runs it on the micro-batch", () => {
    const labelled = traceIdIn("evaluations", [
      evaluatorIs("monitor-a"),
      call("equals", column("Label"), literal("refund")),
    ]);

    const derived = tracePlan([attribute("equals", "metadata.channel", "web"), labelled]);

    expect(derived.mode).toBe("microbatch");
    expect(derived.conditions[1]).toMatchObject({
      filter: '(evaluator:"monitor-a" AND evaluatorLabel:"refund")',
      runsOn: "trace_microbatch",
    });
  });

  describe("when the joined filter nears the trace filter language's node cap", () => {
    const nameList = (count: number) =>
      call(
        "in",
        column("TraceName"),
        literal(Array.from({ length: count }, (_, index) => `name-${index}`)),
      );

    /** @scenario "A plan whose filter passes the node cap runs in the micro-batch" */
    it("streams a ten-name list at the cap and sends one more condition to the micro-batch", () => {
      const atCap = tracePlan([nameList(10)]);
      const pastCap = tracePlan([nameList(10), call("has", column("Models"), literal("x"))]);

      expect(countMonitorFilterNodes(atCap.conditions[0]?.filter ?? "")).toBe(20);
      expect(atCap.mode).toBe("streaming");
      expect(pastCap.mode).toBe("microbatch");
      expect(pastCap.conditions.map((item) => item.runsOn)).toEqual([
        "arriving_trace",
        "arriving_trace",
      ]);
    });

    it("counts tags, groups and operators, never what sits inside quotes", () => {
      expect(countMonitorFilterNodes('NOT (traceName:"a AND b (c:d)")')).toBe(3);
      expect(countMonitorFilterNodes('(evaluator:"x" AND evaluatorLabel:"y") AND cost:>1')).toBe(6);
      expect(
        countMonitorFilterNodes('trace.attribute.flags.NOT:"x" AND trace.attribute.OR-x:"y"'),
      ).toBe(3);
    });
  });

  /** @scenario "A value the trace filter language would read differently is not translated" */
  it("leaves a wildcard model and a negative bound untranslated", () => {
    expect(
      translateMonitorCondition(call("has", column("Models"), literal("gpt-*"))),
    ).toBeUndefined();
    expect(
      translateMonitorCondition(call("greater", column("TotalCost"), literal(-1))),
    ).toBeUndefined();
    expect(tracePlan([call("has", column("Models"), literal("gpt-*"))]).mode).toBe("microbatch");
  });

  it("says nothing for a batch window bound, which always holds on the arriving trace", () => {
    const from = call("greaterOrEquals", column("OccurredAt"), {
      kind: "parameter",
      name: "dashboard_context_period_start",
      type: "DateTime64(3)",
    });

    expect(translateMonitorCondition(from)).toBe("");
  });
});

describe("deriveMonitorVariableSource", () => {
  /** @scenario "A variable the arriving trace already has names where it is read from" */
  it("names where the arriving trace has each known variable", () => {
    expect(
      deriveMonitorVariableSource({ text: "CapturedInput AS question", appFunction: null }),
    ).toBe("trace_input");
    expect(
      deriveMonitorVariableSource({ text: "CapturedOutput AS answer", appFunction: null }),
    ).toBe("trace_output");
    expect(
      deriveMonitorVariableSource({
        text: "llm_readable_trace(TraceId) AS transcript",
        appFunction: "llm_readable_trace",
      }),
    ).toBe("trace_digest");
    expect(
      tracePlan(
        [attribute("equals", "metadata.channel", "web")],
        [{ text: "CapturedInput AS question", alias: "question", appFunction: null }],
      ).mode,
    ).toBe("streaming");
  });

  /** @scenario "The LLM-readable trace with a literal token budget is read on arrival" */
  it("reads a digest with a whole-number literal budget on arrival, the budget read from its text", () => {
    const selection = {
      text: "llm_readable_trace(TraceId, 8000) AS trace",
      alias: "trace",
      appFunction: "llm_readable_trace",
    };

    expect(deriveMonitorVariableSource(selection)).toBe("trace_digest");
    expect(deriveMonitorVariableBudget(selection)).toBe(8000);
    const derived = tracePlan([attribute("equals", "metadata.channel", "web")], [selection]);
    expect(derived.mode).toBe("streaming");
    expect(derived.variables[0]).toEqual({
      name: "trace",
      appFunction: "llm_readable_trace",
      text: "llm_readable_trace(TraceId, 8000) AS trace",
      source: "trace_digest",
    });
    expect(deriveMonitorVariableBudget(derived.variables[0] ?? selection)).toBe(8000);
  });

  it("reads no budget from a digest written without one", () => {
    const derived = tracePlan(
      [],
      [
        {
          text: "llm_readable_trace(TraceId) AS transcript",
          alias: "transcript",
          appFunction: "llm_readable_trace",
        },
      ],
    );

    expect(derived.variables[0]?.source).toBe("trace_digest");
    expect(
      deriveMonitorVariableBudget(derived.variables[0] ?? { text: "", appFunction: null }),
    ).toBe(undefined);
  });

  /** @scenario "A variable only ClickHouse can compute moves the plan to the micro-batch" */
  it("has no source for a digest whose budget is not a whole-number literal", () => {
    for (const budget of ["4000 * 2", "TotalCost", "0", "1.5", "-1"]) {
      const selection = {
        text: `llm_readable_trace(TraceId, ${budget}) AS transcript`,
        alias: "transcript",
        appFunction: "llm_readable_trace",
      };
      expect(deriveMonitorVariableSource(selection)).toBeUndefined();
      expect(deriveMonitorVariableBudget(selection)).toBeUndefined();
      expect(tracePlan([], [selection]).mode).toBe("microbatch");
    }
  });

  /** @scenario "A variable only ClickHouse can compute moves the plan to the micro-batch" */
  it("has no source for an app function only ClickHouse computes, which needs the micro-batch", () => {
    const selection = {
      text: "llm_messages(TraceId) AS messages",
      alias: "messages",
      appFunction: "llm_messages",
    };

    const derived = tracePlan([], [selection]);

    expect(derived.variables[0]?.source).toBeNull();
    expect(derived.mode).toBe("microbatch");
  });
});
