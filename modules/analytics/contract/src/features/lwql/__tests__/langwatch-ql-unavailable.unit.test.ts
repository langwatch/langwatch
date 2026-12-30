/**
 * The unavailable refusal's one flag names its cause: it sets `retryable` and picks the tips,
 * keeping the code, status and fault.
 * @see specs/features/handled-error-presentation.feature
 */
import { remediation } from "@langwatch/handled-error";
import { describe, expect, it } from "vitest";

import { LangWatchQLUnavailableError } from "../langwatch-ql.errors.ts";

describe("LangWatchQLUnavailableError", () => {
  describe("when raised for a cause a retry can clear", () => {
    /** @scenario "An analytics SQL refusal a retry can clear says to try again shortly" */
    it("is retryable and carries the try-again tips", () => {
      const error = new LangWatchQLUnavailableError({ retryable: true });

      expect(error).toMatchObject({ code: "lwql_unavailable", httpStatus: 503, retryable: true });
      expect(error.tips).toEqual(remediation("lwql_unavailable", { retryable: true }).tips);
    });
  });

  describe("when raised with no cause named", () => {
    /** @scenario "An analytics SQL refusal that lasts gives the setup step and no retry" */
    it("is a lasting refusal, not retryable, carrying the setup tips", () => {
      const error = new LangWatchQLUnavailableError();

      expect(error).toMatchObject({ code: "lwql_unavailable", httpStatus: 503, retryable: false });
      expect(error.tips).toEqual(remediation("lwql_unavailable").tips);
    });
  });
});
