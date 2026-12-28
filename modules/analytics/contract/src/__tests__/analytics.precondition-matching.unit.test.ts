/**
 * @vitest-environment node
 * What each precondition rule matches on a trace's data.
 * @see specs/monitors/online-evaluation-preconditions.feature
 */
import { describe, expect, it } from "vitest";

import type { PreconditionTraceData } from "../analytics.precondition-matchers.ts";
import {
  matchesPreconditions,
  PRECONDITION_FIELD_RULES,
  type PreconditionCondition,
} from "../analytics.precondition-rules.ts";

const holds = (traceData: PreconditionTraceData, ...preconditions: PreconditionCondition[]) =>
  matchesPreconditions({ traceData, preconditions });

const is = (field: string, value: string, key?: string): PreconditionCondition => ({
  field,
  rule: "is",
  value,
  ...(key === undefined ? {} : { key }),
});

describe("what a precondition matches", () => {
  /** @scenario "Precondition matcher matches explicit application origin" */
  it("passes a trace whose origin is application", () => {
    expect(holds({ origin: "application" }, is("traces.origin", "application"))).toBe(true);
  });

  /** @scenario Origin "is" application treats missing origin as application (legacy default) */
  it("reads a missing origin as application, and an empty or other one as itself", () => {
    const application = is("traces.origin", "application");
    expect(holds({}, application)).toBe(true);
    expect(holds({ origin: "" }, application)).toBe(false);
    expect(holds({ origin: "evaluation" }, application)).toBe(false);
  });

  /** @scenario "is" rule on text fields does case-insensitive exact match */
  it("compares a whole text, whatever its case", () => {
    expect(holds({ input: "hello world" }, is("input", "Hello World"))).toBe(true);
    expect(holds({ input: "Hello World!" }, is("input", "Hello World"))).toBe(false);
  });

  /** @scenario "is" rule on array fields matches if value is in array */
  it("finds the value among the labels", () => {
    const production = is("metadata.labels", "production");
    expect(holds({ labels: ["production", "api"] }, production)).toBe(true);
    expect(holds({ labels: ["staging"] }, production)).toBe(false);
  });

  /** @scenario "is" on spans.model matches if ANY span has that model */
  it("passes when any span has the model", () => {
    const model = is("spans.model", "gpt-4");
    expect(holds({ spanModels: ["gpt-4", "gpt-3.5"] }, model)).toBe(true);
    expect(holds({ spanModels: ["claude-3"] }, model)).toBe(false);
  });

  /** @scenario "is" on traces.error matches error presence */
  it("reads whether the trace has an error", () => {
    expect(holds({ hasError: true }, is("traces.error", "true"))).toBe(true);
    expect(holds({ hasError: null }, is("traces.error", "true"))).toBe(false);
  });

  /** @scenario "Nested key filter - metadata.value with key" */
  it("reads the metadata key the precondition names", () => {
    const production = is("metadata.value", "production", "environment");
    expect(holds({ customMetadata: { environment: "production" } }, production)).toBe(true);
    expect(holds({ customMetadata: { environment: "staging" } }, production)).toBe(false);
    expect(holds({ customMetadata: { region: "production" } }, production)).toBe(false);
  });

  /** @scenario "Topics filter matches topic ID" */
  it("compares the trace's topic", () => {
    expect(holds({ topicId: "billing" }, is("topics.topics", "billing"))).toBe(true);
    expect(holds({ topicId: "support" }, is("topics.topics", "billing"))).toBe(false);
    expect(holds({ topicId: null }, is("topics.topics", "billing"))).toBe(false);
  });

  /** @scenario "All preconditions must pass (AND logic)" */
  it("passes only when every precondition does", () => {
    const both = [
      is("traces.origin", "application"),
      { field: "input", rule: "contains", value: "help" },
    ] as const;
    const input = "I need help";
    expect(holds({ origin: "application", input }, ...both)).toBe(true);
    expect(holds({ input }, ...both)).toBe(true);
    expect(holds({ origin: "simulation", input }, ...both)).toBe(false);
  });

  /** @scenario Missing field values fail "is" checks */
  it("fails is on a missing value", () => {
    expect(holds({}, is("metadata.user_id", "admin"))).toBe(false);
  });

  /** @scenario Missing field values pass "not_contains" checks */
  it("passes not_contains on a missing value", () => {
    const notAdmin = { field: "metadata.user_id", rule: "not_contains", value: "admin" } as const;
    expect(holds({}, notAdmin)).toBe(true);
  });

  /** @scenario "Existing preconditions with old fields still work" */
  it("matches the fields stored before the filter registry", () => {
    const stored = [
      { field: "input", rule: "contains", value: "customer" },
      { field: "output", rule: "not_contains", value: "error" },
      { field: "metadata.labels", rule: "contains", value: "production" },
    ] as const;
    const trace = { input: "A customer asks", output: "All fine", labels: ["production"] };
    expect(holds(trace, ...stored)).toBe(true);
    expect(holds({ ...trace, output: "An error" }, ...stored)).toBe(false);
  });
});

describe("the rules a field allows", () => {
  /** @scenario "Allowed rules derive from field characteristics" */
  it("gives text every rule, a list all but the regex, and one value only is", () => {
    const text = ["is", "contains", "not_contains", "matches_regex"];
    for (const field of ["input", "output", "metadata.user_id", "metadata.value"] as const) {
      expect(PRECONDITION_FIELD_RULES[field], field).toEqual(text);
    }
    for (const field of ["metadata.labels", "metadata.prompt_ids"] as const) {
      expect(PRECONDITION_FIELD_RULES[field], field).toEqual(["is", "contains", "not_contains"]);
    }
    for (const field of ["traces.error", "traces.origin", "spans.type", "spans.model"] as const) {
      expect(PRECONDITION_FIELD_RULES[field], field).toEqual(["is"]);
    }
  });
});
