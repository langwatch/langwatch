/**
 * What a query stopped at a limit tells the reader, with and without `meta.ignoresTimeRange`.
 * Spec: specs/features/handled-error-presentation.feature
 */
import { describe, expect, it } from "vitest";

import { explainHandledError } from "../presentation.ts";

const describeRefusal = ({ code, meta }: { code: string; meta: Record<string, unknown> }) =>
  explainHandledError({
    code,
    meta,
    httpStatus: 422,
    fault: "customer",
    retryable: false,
    tips: [],
    docsUrl: undefined,
    traceId: undefined,
    reasons: [],
  }).description;

describe.each([
  {
    code: "query_timeout",
    step: "Narrow the time range or add a filter, then try again.",
    reason: "This query took longer than LangWatch allows.",
  },
  {
    code: "query_memory_exceeded",
    step: "Narrow the search so it reads less, then try again.",
    reason: "This query needed more memory than LangWatch allows.",
  },
  {
    code: "query_scan_limit_exceeded",
    step: "Narrow the time range or add filters so the query reads less.",
    reason: "This query had to read more data than LangWatch allows.",
  },
])("given a $code refusal", ({ code, step, reason }) => {
  describe("when the server says no time range shortens the read", () => {
    /** @scenario "meta is read only where the client knows its shape" */
    it("says which limit it hit and proposes no time range or filter", () => {
      expect(describeRefusal({ code, meta: { ignoresTimeRange: true } })).toBe(reason);
    });
  });

  describe.each([
    ["absent", {}],
    ["malformed", { ignoresTimeRange: "yes" }],
  ])("when the flag is %s", (_case, meta) => {
    /** @scenario "meta is read only where the client knows its shape" */
    it("keeps the step that narrows the read", () => {
      expect(describeRefusal({ code, meta })).toBe(step);
    });
  });
});
