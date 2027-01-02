import { describe, expect, it } from "vitest";

import { explainTestError, failedTestResult } from "../http-test-error.ts";

describe("explainTestError", () => {
  describe("given a test the engine refused with a code the registry knows", () => {
    /** @scenario "A refused HTTP agent test reads in words, never the code" */
    it("reads the registry's words instead of the code", () => {
      const explanation = explainTestError({ errorCode: "ssrf_blocked", error: "ssrf_blocked" });

      expect(explanation.title).toBe("That address isn't allowed");
      expect(explanation.title).not.toContain("ssrf_blocked");
    });
  });

  describe("given a test whose agent replied but the output path matched nothing", () => {
    /** @scenario "An HTTP agent test whose reply misses the output path points at the output path" */
    it("points at the output path, not at reaching the agent", () => {
      const explanation = explainTestError({
        errorCode: "jsonpath_no_match",
        error: "jsonpath: no match",
      });

      expect(explanation.title).toBe("The reply has no value at the output path");
      expect(explanation.description).toBe(
        "The request went through. Check the output path against the response.",
      );
      expect(explanation.title).not.toBe("Couldn't reach the agent");
    });
  });

  describe("given a failure with no code or an unknown one", () => {
    /** @scenario "A refused HTTP agent test reads in words, never the code" */
    it("keeps the generic title", () => {
      expect(explainTestError({ error: "boom" }).title).toBe("The test request failed");
      expect(explainTestError({ errorCode: "not_a_known_code" }).title).toBe(
        "The test request failed",
      );
    });
  });

  describe("given the server refused the test with a handled error the registry knows", () => {
    /** @scenario "An HTTP agent test the server refused for an unconfirmed email reads in words" */
    it("shows its title and description, never the raw code", () => {
      const refusal = {
        data: {
          error: {
            code: "email_confirmation_required",
            httpStatus: 403,
            fault: "customer",
            meta: {},
          },
        },
        message: "email_confirmation_required",
      };

      const result = failedTestResult({ error: refusal });
      const explanation = explainTestError({ errorCode: result.errorCode, error: result.error });

      expect(result.success).toBe(false);
      expect(result.error).toBeUndefined();
      expect(explanation.title).toBe("Confirm your email address to continue");
      expect(explanation.description).toContain("Settings > Security");
    });

    /** @scenario "Every screen a held person can be refused on shows the held message" */
    it.each([
      [{ deployment: "self_hosted" }, "Ask your administrator."],
      [{}, "Email support@langwatch.ai."],
    ])("names who to ask about a held account from what the server sent: %o", (meta, contact) => {
      const error = { code: "account_under_review", httpStatus: 403, fault: "customer", meta };

      const explanation = explainTestError(failedTestResult({ error: { data: { error } } }));

      expect(explanation.description).toContain(contact);
    });

    it("keeps the message of a failure the registry does not know", () => {
      expect(failedTestResult({ error: new Error("boom") })).toEqual({
        success: false,
        error: "boom",
      });
    });
  });
});
