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

  it("reads a field from an older release it does not know as unmet", () => {
    expect(
      matchesPreconditions({
        traceData: {},
        preconditions: [{ field: "traces.retired", rule: "is", value: "x" }],
      }),
    ).toBe(false);
  });
});
