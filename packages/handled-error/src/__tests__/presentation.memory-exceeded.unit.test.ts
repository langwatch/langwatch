import { explainHandledError } from "@langwatch/handled-error/presentation";
import type { HandledErrorShape } from "@langwatch/handled-error/read-handled-error";
import { describe, expect, it } from "vitest";

import { remediation } from "../remediation.ts";

describe("query_memory_exceeded advice", () => {
  /** @scenario "A search that ran out of memory is told to read less, not to narrow the time range" */
  it("leads with the lighter views and scopes column advice to spans and logs", () => {
    const tips = remediation("query_memory_exceeded").tips ?? [];
    const failure: HandledErrorShape = {
      code: "query_memory_exceeded",
      meta: {},
      httpStatus: 422,
      fault: "customer",
      retryable: false,
      tips: [],
      docsUrl: undefined,
      traceId: undefined,
      reasons: [],
    };
    const { description } = explainHandledError(failure);

    expect(description).toBe("Query trace_metrics instead of traces. It uses less memory.");
    expect(tips).toEqual([
      "Query trace_metrics instead of traces, and evaluation_metrics instead of evaluations",
      "On spans or logs, leave out wide columns such as attributes, input, output or log bodies",
      "On spans or logs, add a filter or aggregate rather than reading raw rows",
    ]);
    expect([...tips, description].some((text) => /time range/i.test(text))).toBe(false);
  });
});
