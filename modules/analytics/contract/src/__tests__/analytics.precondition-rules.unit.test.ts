/**
 * @vitest-environment node
 * @see specs/monitors/online-evaluation-preconditions.feature
 */
import { describe, expect, it } from "vitest";

import { PRECONDITION_FIELD_MATCHERS } from "../analytics.precondition-matchers.ts";
import {
  findPreconditionProblems,
  findPreconditionRunProblems,
  matchesPreconditions,
  PRECONDITION_OFFERED_FIELDS,
  type PreconditionCondition,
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

describe("a not_contains on a field no run reads", () => {
  const unread: PreconditionCondition[] = [
    { field: "evaluations.label", rule: "not_contains", value: "x" },
    { field: "traces.name", rule: "not_contains", value: "health" },
    { field: "metadata.value", rule: "not_contains", value: "free" },
  ];

  /** @scenario "A new not_contains on a field no run reads is still refused on write" */
  it("is still a problem for a write or a try-out", () => {
    expect(findPreconditionProblems(unread).map((problem) => problem.path)).toEqual([
      [0, "field"],
      [1, "field"],
      [2, "key"],
    ]);
  });

  it("does not hold a stored run, and holds for a trace that has no such field", () => {
    expect(findPreconditionRunProblems(unread)).toEqual([]);
    expect(matchesPreconditions({ traceData: {}, preconditions: unread })).toBe(true);
  });

  it("still holds a stored run on a value, rule or key no run can read", () => {
    const problems = findPreconditionRunProblems([
      { field: "evaluations.label", rule: "not_contains", value: "" },
      { field: "evaluations.label", rule: "contains", value: "x" },
      { field: 7, rule: "not_contains", value: "x" },
      { field: "metadata.value", key: 7, rule: "not_contains", value: "x" },
    ]);

    expect(problems.map((problem) => problem.path)).toEqual([
      [0, "value"],
      [1, "field"],
      [2, "field"],
      [3, "key"],
      [3, "key"],
    ]);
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
