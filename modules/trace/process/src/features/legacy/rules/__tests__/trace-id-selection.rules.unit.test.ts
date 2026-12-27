/**
 * How a selection of trace ids is bound to a statement.
 * @see modules/trace/specs/trace-export-limits.feature
 */
import { describe, expect, it } from "vitest";

import { traceIdSelection } from "../trace-id-selection.rules.ts";

const idsOf = (count: number) => Array.from({ length: count }, (_, index) => `trace-${index}`);
const select = (count: number) =>
  traceIdSelection({ column: "ts.TraceId", traceIds: idsOf(count) });

describe("traceIdSelection", () => {
  it("binds a selection that fits one parameter as it is", () => {
    expect(select(1_000)).toEqual({
      sql: "ts.TraceId IN ({traceIds:Array(String)})",
      params: { traceIds: idsOf(1_000) },
    });
  });

  /** @scenario "A long selection is split over several query parameters" */
  it("splits a longer one, keeps every id, and leaves no parameter with only a part", () => {
    const { sql, params } = select(2_001);

    expect(sql).toBe(
      "(ts.TraceId IN ({traceIds0:Array(String)}) OR ts.TraceId IN ({traceIds1:Array(String)}) OR ts.TraceId IN ({traceIds2:Array(String)}))",
    );
    expect(Object.keys(params)).toEqual(["traceIds0", "traceIds1", "traceIds2"]);
    expect(Object.values(params).flat()).toEqual(idsOf(2_001));
  });
});
