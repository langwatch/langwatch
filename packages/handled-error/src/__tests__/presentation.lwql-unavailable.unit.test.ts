/**
 * What a person reads when LangWatchQL cannot answer: `retryable` names the cause, so a passing
 * one says to try again shortly and a lasting one gives the setup step.
 * Spec: specs/features/handled-error-presentation.feature
 */
import { describe, expect, it } from "vitest";

import { explainHandledError } from "../presentation.ts";
import type { HandledErrorShape } from "../read-handled-error.ts";

function refusal({ retryable }: { retryable: boolean }): HandledErrorShape {
  return {
    code: "lwql_unavailable",
    meta: {},
    httpStatus: 503,
    fault: "platform",
    retryable,
    tips: [],
    docsUrl: undefined,
    traceId: undefined,
    reasons: [],
  };
}

describe("lwql_unavailable presentation", () => {
  describe("when the cause is one a retry can clear", () => {
    /** @scenario "An analytics SQL refusal a retry can clear says to try again shortly" */
    it("says right now in the title and to try again shortly in the description", () => {
      const { title, description } = explainHandledError(refusal({ retryable: true }));

      expect(title).toBe("Analytics SQL can't answer for this workspace right now");
      expect(description).toContain("try again shortly");
    });
  });

  describe("when the cause lasts until someone sets something up", () => {
    /** @scenario "An analytics SQL refusal that lasts gives the setup step and no retry" */
    it("sends the reader to an administrator and never mentions a retry", () => {
      const { title, description } = explainHandledError(refusal({ retryable: false }));

      expect(title).toBe("Analytics SQL can't answer for this workspace");
      expect(description).toContain("Ask your workspace administrator");
      expect(`${title} ${description}`).not.toMatch(/right now|try again|retry/i);
    });
  });
});
