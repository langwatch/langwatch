import { explainHandledError } from "@langwatch/handled-error/presentation";
import type { HandledErrorShape } from "@langwatch/handled-error/read-handled-error";
import { describe, expect, it } from "vitest";

import { remediation } from "../remediation.ts";

describe("query_memory_exceeded advice", () => {
  /** @scenario "A search that ran out of memory is told to read less, not to narrow the time range" */
  it("names fewer columns, aggregation and trace_metrics, never the time range", () => {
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

    expect(description).toBe(
      "Read fewer columns, add a filter, or aggregate instead of reading raw rows.",
    );
    expect(tips).toEqual([
      "Leave out wide columns such as attributes, input, output or log bodies",
      "Aggregate in the query rather than reading raw rows",
      "If you are reading traces, use trace_metrics, which reads far less",
    ]);
    expect([...tips, description].some((text) => /time range/i.test(text))).toBe(false);
  });
});
