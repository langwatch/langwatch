/**
 * A voice session that closed with no usage reported says so on its trace.
 * @see modules/trace/specs/trace-unpriced-cost.feature
 */
import { extractTraceSpanAttributes, type NormalizedSpan } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

const spanWith = (spanAttributes: NormalizedSpan["spanAttributes"]) =>
  ({ spanAttributes, resourceAttributes: {} }) as NormalizedSpan;

describe("extractTraceSpanAttributes and unreported voice usage", () => {
  /** @scenario "A voice session with no usage reported marks its trace" */
  it("keeps the mark, and the one of a late report, on the trace", () => {
    expect(
      extractTraceSpanAttributes(spanWith({ "langwatch.usage_not_reported": "true" })),
    ).toMatchObject({ "langwatch.usage_not_reported": "true" });
    expect(
      extractTraceSpanAttributes(spanWith({ "langwatch.usage_reported_late": "true" })),
    ).toMatchObject({ "langwatch.usage_reported_late": "true" });
  });

  it("adds neither to a trace of anything else", () => {
    const result = extractTraceSpanAttributes(spanWith({}));

    expect(result).not.toHaveProperty("langwatch.usage_not_reported");
    expect(result).not.toHaveProperty("langwatch.usage_reported_late");
  });
});
