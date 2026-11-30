/**
 * Which ClickHouse failures are memory refusals, and the typed 422 a read answers for one.
 * @see modules/trace/specs/trace-summaries-origin-column.feature
 */
import { QueryMemoryExceededError } from "@langwatch/handled-error";
import { describe, expect, it } from "vitest";

import {
  clickHouseMemoryLimitRefusal,
  isClickHouseMemoryLimitError,
} from "../memory-limit-refusal.ts";

function driverError(fields: { code?: string; type?: string }, message = "DB::Exception"): Error {
  return Object.assign(new Error(message), fields);
}

describe("isClickHouseMemoryLimitError", () => {
  it("recognises the driver's code 241", () => {
    expect(isClickHouseMemoryLimitError(driverError({ code: "241" }))).toBe(true);
  });

  it("recognises the driver's MEMORY_LIMIT_EXCEEDED type", () => {
    expect(isClickHouseMemoryLimitError(driverError({ type: "MEMORY_LIMIT_EXCEEDED" }))).toBe(true);
  });

  it("recognises raw HTTP text that starts with Code: 241", () => {
    expect(isClickHouseMemoryLimitError(new Error("Code: 241. DB::Exception: memory limit"))).toBe(
      true,
    );
  });

  it("finds the refusal under a wrapper's cause", () => {
    const wrapped = new Error("read failed", { cause: driverError({ code: "241" }) });

    expect(isClickHouseMemoryLimitError(wrapped)).toBe(true);
  });

  it("finds the refusal in a handled error's reasons", () => {
    const handled = new QueryMemoryExceededError({ reasons: [driverError({ code: "241" })] });

    expect(isClickHouseMemoryLimitError(handled)).toBe(true);
  });

  it("ignores a message that only echoes the name inside the query text", () => {
    const echoed = new Error("Code: 62. Syntax error near 'MEMORY_LIMIT_EXCEEDED'");

    expect(isClickHouseMemoryLimitError(echoed)).toBe(false);
  });

  it("ignores other ClickHouse failures and non-errors", () => {
    expect(
      isClickHouseMemoryLimitError(driverError({ code: "159", type: "TIMEOUT_EXCEEDED" })),
    ).toBe(false);
    expect(isClickHouseMemoryLimitError("Code: 241")).toBe(false);
  });
});

describe("clickHouseMemoryLimitRefusal", () => {
  it("answers 422 query_memory_exceeded with the raw error in reasons and the hint first", () => {
    const raw = driverError({ code: "241" });

    const refusal = clickHouseMemoryLimitRefusal({ error: raw, hint: "Narrow the time range" });

    expect(refusal).toBeInstanceOf(QueryMemoryExceededError);
    expect(refusal?.httpStatus).toBe(422);
    expect(refusal?.code).toBe("query_memory_exceeded");
    expect(refusal?.reasons).toEqual([raw]);
    expect(refusal?.tips?.[0]).toBe("Narrow the time range");
  });

  it("passes an already typed refusal through when no hint is given", () => {
    const typed = new QueryMemoryExceededError();

    expect(clickHouseMemoryLimitRefusal({ error: typed })).toBe(typed);
  });

  it("answers undefined for any other failure", () => {
    expect(clickHouseMemoryLimitRefusal({ error: new Error("connection reset") })).toBeUndefined();
  });
});
