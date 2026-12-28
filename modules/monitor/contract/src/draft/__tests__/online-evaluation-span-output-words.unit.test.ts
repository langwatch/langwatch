/**
 * The span output variable the editor writes: printed as span_output over the trace, read
 * back from that expression, and named after the path it reads.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 */
import { describe, expect, it } from "vitest";

import {
  printSpanOutput,
  printStatement,
  parseSpanOutput,
  describeSpanOutputProblem,
  variableLabel,
  withSpanOutputVariable,
  type QueryParts,
} from "../online-evaluation-query-words.ts";

const EMPTY: QueryParts = { conditions: [], variables: [] };

describe("given a span output written in the form", () => {
  /** @scenario "A span output variable prints as span_output over the trace and reads back" */
  it("prints span_output over TraceId, named after the path's last key", () => {
    const words = { spanName: "get_order", path: "$.items[0].sku" };
    const parts = withSpanOutputVariable({ parts: EMPTY, words });

    expect(parts.variables).toEqual([
      { name: "sku", expression: "span_output(TraceId, 'get_order', '$.items[0].sku')" },
    ]);
    expect(printStatement(parts)).toBe(
      [
        "SELECT TraceId,",
        "  span_output(TraceId, 'get_order', '$.items[0].sku') AS sku",
        "FROM traces",
      ].join("\n"),
    );
  });

  /** @scenario "A span output variable prints as span_output over the trace and reads back" */
  it("reads the span and the path back from the expression, quotes included", () => {
    const words = { spanName: "it's", path: "$['order id']" };

    expect(parseSpanOutput(printSpanOutput(words))).toEqual(words);
    expect(parseSpanOutput("llm_readable_trace(TraceId, 8000)")).toBeUndefined();
  });

  it("keeps the span name exactly as typed, spaces included", () => {
    expect(printSpanOutput({ spanName: " get_order ", path: "$" })).toBe(
      "span_output(TraceId, ' get_order ', '$')",
    );
  });

  it("is named after the span when the path is the root, and the next free name after that", () => {
    const words = { spanName: "Get Order", path: "$" };
    const once = withSpanOutputVariable({ parts: EMPTY, words });
    const twice = withSpanOutputVariable({ parts: once, words });

    expect(twice.variables.map((variable) => variable.name)).toEqual(["get_order", "get_order_2"]);

    const upstream = withSpanOutputVariable({
      parts: EMPTY,
      words: { spanName: "upstream_result", path: "$" },
      reserved: ["upstream_result", "upstream_details"],
    });
    expect(upstream.variables.map((variable) => variable.name)).toEqual(["upstream_result_2"]);
  });

  it("reads in words as the span's output at the path", () => {
    const parts = withSpanOutputVariable({
      parts: EMPTY,
      words: { spanName: "get_order", path: "$.status" },
    });
    const [variable] = parts.variables;
    if (!variable) throw new Error("no variable was added");

    expect(variableLabel(variable)).toBe("the get_order output at $.status as status");
  });

  /** @scenario "A span output variable prints as span_output over the trace and reads back" */
  it("names a missing span name and a path that does not start with $", () => {
    expect(describeSpanOutputProblem({ spanName: " ", path: "$" })).toBe("Name the span.");
    expect(describeSpanOutputProblem({ spanName: "get_order", path: "status" })).toBe(
      "Start the path with $, such as $.status.",
    );
    expect(describeSpanOutputProblem({ spanName: "get_order", path: "$.status" })).toBeUndefined();
  });
});
