/**
 * @vitest-environment node
 * @see specs/monitors/online-evaluation-preconditions.feature
 */
import { describe, expect, it } from "vitest";

import { PRECONDITION_FIELD_MATCHERS } from "../analytics.precondition-matchers.ts";
import {
  findHeldPreconditionProblems,
  findPreconditionProblems,
  matchesPreconditions,
  PRECONDITION_OFFERED_FIELDS,
} from "../analytics.precondition-rules.ts";

describe("the precondition problems no run can apply", () => {
  /** @scenario "Each precondition element no run can apply is named by its position" */
  it("names each bad element by position and key, and passes good ones", () => {
    const problems = findPreconditionProblems([
      { field: "input", rule: "contains", value: "refund" },
      { field: "spans.media", rule: "contains", value: "image" },
      { field: "input", rule: "starts_with", value: "hi" },
      { field: "input", rule: "contains", value: "x".repeat(501) },
      { field: "input", rule: "matches_regex", value: "([unclosed" },
      { field: "input", rule: "matches_regex", value: "(a+)+$" },
      { field: "metadata.value", rule: "contains", value: "gold" },
      "legacy",
      { field: "metadata.value", key: "metadata.", rule: "is", value: "gold" },
      { field: "events.metrics.key", rule: "is", value: "vote" },
      { field: "events.event_details.key", key: "", rule: "is", value: "feedback" },
    ]);

    expect(problems.map((problem) => problem.path)).toEqual([
      [1, "field"],
      [2, "rule"],
      [3, "value"],
      [4, "value"],
      [5, "value"],
      [6, "key"],
      [7],
      [8, "key"],
      [9, "key"],
      [10, "key"],
    ]);
  });

  it("finds none in an empty list, a valid list or the legacy object", () => {
    expect(findPreconditionProblems([])).toEqual([]);
    expect(findPreconditionProblems({})).toEqual([]);
    expect(
      findPreconditionProblems([
        { field: "metadata.value", key: "plan", rule: "is", value: "pro" },
        { field: "spans.model", rule: "contains", value: "gpt" },
        { field: "input", rule: "matches_regex", value: "mini$" },
        { field: "metadata.value", key: "metadata.plan", rule: "is", value: "pro" },
        { field: "events.metrics.key", key: "thumbs_up_down", rule: "is", value: "vote" },
      ]),
    ).toEqual([]);
  });
});

describe("the precondition problems that hold a run", () => {
  it("lets a not_contains on a field with nothing to read run, though a write refuses it", () => {
    const stored = [
      { field: "evaluations.label", rule: "not_contains", value: "x" },
      { field: "metadata.value", rule: "not_contains", value: "free" },
    ];

    expect(findPreconditionProblems(stored).map(({ path }) => path)).toEqual([
      [0, "field"],
      [1, "key"],
    ]);
    expect(findHeldPreconditionProblems(stored)).toEqual([]);
    expect(
      matchesPreconditions({
        traceData: {},
        preconditions: stored.map((condition) => ({ ...condition, rule: "not_contains" as const })),
      }),
    ).toBe(true);
  });

  it("holds every other rule on such a field, and a not_contains no run can parse", () => {
    const problems = findHeldPreconditionProblems([
      { field: "evaluations.label", rule: "contains", value: "x" },
      { field: "evaluations.label", rule: "not_contains", value: "" },
      { field: "metadata.value", rule: "not_contains", value: "free", key: 7 },
      { field: "", rule: "not_contains", value: "x" },
      { rule: "not_contains", value: "x" },
    ]);

    expect(new Set(problems.map(({ path }) => path[0]))).toEqual(new Set([0, 1, 2, 3, 4]));
  });
});

describe("the precondition field registry", () => {
  /** @scenario "The editor offers exactly the fields the shared matchers resolve" */
  it("offers exactly the fields that have a matcher", () => {
    const resolvable = Object.entries(PRECONDITION_FIELD_MATCHERS)
      .filter(([, matcher]) => matcher !== null)
      .map(([field]) => field);

    expect([...PRECONDITION_OFFERED_FIELDS].toSorted()).toEqual(resolvable.toSorted());
  });
});

describe("matchesPreconditions", () => {
  it("reads a missing origin as application", () => {
    expect(
      matchesPreconditions({
        traceData: { origin: null },
        preconditions: [{ field: "traces.origin", rule: "is", value: "application" }],
      }),
    ).toBe(true);
  });

  describe.each(["spans.model", "spans.type"] as const)("given a regex on %s", (field) => {
    const traceData = { spanModels: ["gpt-6-luna"], spanTypes: ["gpt-6-luna"] };
    const regex = (value: string) =>
      matchesPreconditions({
        traceData,
        preconditions: [{ field, rule: "matches_regex", value }],
      });

    /** @scenario "A regex on a list field tests its JSON form, as stored monitors ran" */
    it("tests the list's JSON text, not each element", () => {
      expect(regex("luna$")).toBe(false);
      expect(regex("luna")).toBe(true);
      expect(regex('"gpt-6-luna"')).toBe(true);
    });
  });

  it("reads a field from an older release it does not know as unmet", () => {
    expect(
      matchesPreconditions({
        traceData: {},
        preconditions: [{ field: "traces.retired", rule: "is", value: "x" }],
      }),
    ).toBe(false);
  });
});
