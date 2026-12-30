/**
 * What a refused trace correction save tells the reader: the field, never a value.
 * Spec: modules/trace/specs/trace-correction-save.feature
 */
import { describe, expect, it } from "vitest";

import { explainHandledError } from "../presentation.ts";

const describeRefusal = (meta: Record<string, unknown>) =>
  explainHandledError({
    code: "trace_edit_hidden_value_unclear",
    meta,
    httpStatus: 422,
    fault: "customer",
    retryable: false,
    tips: [],
    docsUrl: undefined,
    traceId: undefined,
    reasons: [],
  }).description;

describe("given a trace_edit_hidden_value_unclear refusal", () => {
  it.each([
    ["params", "attributes"],
    ["metadata", "metadata"],
    ["output", "output"],
  ])("names the correction field %s as the %s", (field, label) => {
    expect(describeRefusal({ field })).toBe(
      `This change would replace a hidden value in the ${label}, so nothing was saved. Ask someone who can see every value on this span to make it.`,
    );
  });

  it.each([
    ["absent", {}],
    ["not a correction field", { field: "private hidden value" }],
    ["an inherited key", { field: "constructor" }],
  ])("keeps the plain sentence when the field is %s", (_case, meta) => {
    const text = describeRefusal(meta);

    expect(text).toBe(
      "This change would replace a hidden value, so nothing was saved. Ask someone who can see every value on this span to make it.",
    );
    expect(text).not.toContain("private");
  });
});
