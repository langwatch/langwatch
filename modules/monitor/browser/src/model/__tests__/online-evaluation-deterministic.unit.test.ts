/**
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { describe, expect, it } from "vitest";

import { selectsTraceId } from "../online-evaluation-deterministic.ts";

describe("selectsTraceId", () => {
  /** @scenario A deterministic query may output TraceId through an alias */
  it("accepts TraceId plain or as an alias, and refuses a query without it", () => {
    expect(selectsTraceId("SELECT TraceId, x AS matched FROM traces")).toBe(true);
    expect(
      selectsTraceId("SELECT TraceId AS TraceId, TotalPromptTokenCount AS tokens FROM traces"),
    ).toBe(true);
    expect(selectsTraceId("SELECT TotalPromptTokenCount > 50000 AS matched FROM traces")).toBe(
      false,
    );
    expect(selectsTraceId("SELECT TraceIdx, x AS matched FROM traces")).toBe(false);
  });
});
