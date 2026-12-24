/**
 * The query an API caller starts from is the one the editor starts from.
 * @see modules/monitor/specs/online-evaluation-query-api.feature
 */
import { applicationTrafficConditionOf } from "@langwatch/evaluator-contract";
import { monitorQueryDefaultsOf } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { DEFAULT_END_RULE, endRuleOf } from "../online-evaluation-end-rule.ts";
import { defaultPartsFor, printStatement } from "../online-evaluation-query-words.ts";

describe("monitorQueryDefaultsOf()", () => {
  /** @scenario "The default query is the one the editor starts with" */
  it("answers the statement the editor prints for a new evaluation at each level", () => {
    expect(monitorQueryDefaultsOf("trace")).toMatchObject({
      query: printStatement(defaultPartsFor("trace"), "trace"),
      endRule: null,
    });
    expect(monitorQueryDefaultsOf("batch")).toMatchObject({
      query: printStatement(defaultPartsFor("trace"), "trace", { isBatch: true }),
      endRule: null,
    });
    expect(monitorQueryDefaultsOf("conversation")).toMatchObject({
      query: printStatement(defaultPartsFor("conversation"), "conversation"),
      endRule: endRuleOf(DEFAULT_END_RULE),
    });
  });

  it("writes the trace default as one statement keeping application traffic", () => {
    expect(monitorQueryDefaultsOf("trace").query).toBe(
      [
        "SELECT TraceId,",
        "  CapturedInput AS input,",
        "  CapturedOutput AS output",
        "FROM traces",
        `WHERE ${applicationTrafficConditionOf("trace")}`,
      ].join("\n"),
    );
  });

  /** @scenario "The older level name thread asks for the conversation default" */
  it("reads thread as conversation", () => {
    expect(monitorQueryDefaultsOf("thread")).toEqual(monitorQueryDefaultsOf("conversation"));
  });
});
