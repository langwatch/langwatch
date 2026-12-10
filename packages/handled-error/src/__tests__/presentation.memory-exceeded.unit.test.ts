import { explainHandledError } from "@langwatch/handled-error/presentation";
import type { HandledErrorShape } from "@langwatch/handled-error/read-handled-error";
import { describe, expect, it } from "vitest";

import { remediation } from "../remediation.ts";

describe("query_memory_exceeded advice", () => {
  /** @scenario "A search that ran out of memory is told to read less, not to narrow the time range" */
  it("names wide columns and a narrower view, never the time range", () => {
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

    expect(tips.some((tip) => tip.includes("wide columns"))).toBe(true);
    expect([...tips, description].some((text) => text.includes("trace_metrics"))).toBe(true);
    expect([...tips, description].some((text) => /time range/i.test(text))).toBe(false);
  });
});
