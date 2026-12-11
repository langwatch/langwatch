/**
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
import { describe, expect, it } from "vitest";

import {
  MAX_PARALLEL_ERROR,
  maxParallelError,
  maxParallelInputOf,
  maxParallelOf,
} from "../max-parallel.ts";

describe("maxParallelError()", () => {
  it.each(["", "  ", "1", "2", "12", "100"])("accepts %j", (typed) => {
    expect(maxParallelError(typed)).toBeNull();
  });

  it.each(["0", "-1", "1.5", "abc", "1e2"])("refuses %j", (typed) => {
    expect(maxParallelError(typed)).toBe(MAX_PARALLEL_ERROR);
  });

  /** @scenario "A max parallel runs above 100 is refused before anything is saved or run" */
  it.each(["101", "3000000000"])("refuses %j, above the most runs in flight", (typed) => {
    expect(maxParallelError(typed)).toBe(MAX_PARALLEL_ERROR);
    expect(MAX_PARALLEL_ERROR).toBe("Enter a whole number from 1 to 100, or leave it empty");
  });
});

describe("maxParallelOf()", () => {
  it("reads an empty field as no limit", () => {
    expect(maxParallelOf("")).toBeNull();
  });

  it("reads a whole number as itself", () => {
    expect(maxParallelOf("3")).toBe(3);
  });
});

describe("maxParallelInputOf()", () => {
  it("reads a stored limit as text and no limit as empty", () => {
    expect(maxParallelInputOf(2)).toBe("2");
    expect(maxParallelInputOf(null)).toBe("");
    expect(maxParallelInputOf(undefined)).toBe("");
  });
});
