/**
 * The shared memory refusal every datastore read answers: one code, one status, the caller's
 * own remedy leading the registered tips.
 */
import { describe, expect, it } from "vitest";

import { QueryMemoryExceededError } from "../query-memory-exceeded.ts";
import { remediation } from "../remediation.ts";

describe("QueryMemoryExceededError", () => {
  it("answers 422 query_memory_exceeded with the registered tips", () => {
    const error = new QueryMemoryExceededError();

    expect(error.httpStatus).toBe(422);
    expect(error.code).toBe("query_memory_exceeded");
    expect(error.tips).toEqual(remediation("query_memory_exceeded").tips ?? []);
  });

  it("leads the tips with the caller's hint and keeps the raw error in reasons", () => {
    const raw = new Error("Code: 241");

    const error = new QueryMemoryExceededError({ reasons: [raw], hint: "Lower pageSize" });

    expect(error.tips[0]).toBe("Lower pageSize");
    expect(error.tips.slice(1)).toEqual(remediation("query_memory_exceeded").tips ?? []);
    expect(error.reasons).toEqual([raw]);
  });
});
