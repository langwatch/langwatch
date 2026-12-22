/**
 * @vitest-environment node
 * @see specs/monitors/online-evaluation-preconditions.feature
 */
import { describe, expect, it } from "vitest";

import { PRECONDITION_FIELD_MATCHERS } from "../analytics.precondition-matchers.ts";
import {
  matchesPreconditions,
  PRECONDITION_OFFERED_FIELDS,
} from "../analytics.precondition-rules.ts";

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
