import { describe, expect, it } from "vitest";

import {
  DEFAULT_TRACE_ORIGIN,
  deriveTraceOrigin,
  TRACE_ORIGIN_CLICKHOUSE_EXPRESSION,
  TRACE_ORIGIN_COLUMN,
  traceOriginSql,
} from "../derive-trace-origin.ts";

describe("deriveTraceOrigin", () => {
  it("defaults missing and empty origins to application", () => {
    expect(deriveTraceOrigin(void 0)).toBe(DEFAULT_TRACE_ORIGIN);
    expect(deriveTraceOrigin({})).toBe(DEFAULT_TRACE_ORIGIN);
    expect(deriveTraceOrigin({ "langwatch.origin": "" })).toBe(DEFAULT_TRACE_ORIGIN);
  });

  it("preserves a non-empty origin", () => {
    expect(deriveTraceOrigin({ "langwatch.origin": "evaluation" })).toBe("evaluation");
  });
});

describe("traceOriginSql", () => {
  it("reads the Origin column where the target has it", () => {
    expect(traceOriginSql({ hasOriginColumn: true })).toBe(TRACE_ORIGIN_COLUMN);
  });

  it("reads the Attributes map where the target does not have it yet", () => {
    expect(traceOriginSql({ hasOriginColumn: false })).toBe(TRACE_ORIGIN_CLICKHOUSE_EXPRESSION);
  });
});
