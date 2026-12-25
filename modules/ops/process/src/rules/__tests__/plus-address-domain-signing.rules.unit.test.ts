/**
 * Only a platform operator's own signed-in session signs an allowlist change (ADR-221, decision
 * 7); anything else is refused with a 403 by its own code.
 * Spec: modules/ops/specs/plus-address-domain-signing.feature
 */
import { describe, expect, it } from "vitest";

import { ownOperatorOf } from "../plus-address-domain-signing.rules.ts";

/** What a call threw, or null when it returned. */
function thrownBy(call: () => unknown): unknown {
  try {
    call();
    return null;
  } catch (error) {
    return error;
  }
}

describe("ownOperatorOf", () => {
  describe("when the session is an operator's own", () => {
    it("answers the operator's user id", () => {
      expect(ownOperatorOf({ actor: { type: "user", id: "user_olivia" } })).toBe("user_olivia");
    });
  });

  describe("when the session is not a signed-in user's", () => {
    /** @scenario "Only an operator's own session signs a change" */
    it("refuses a key or a session with no user as a 403 needing a signed-in session", () => {
      for (const actor of [{ type: "api_key", id: "key_1" }, { type: "user" }]) {
        expect(thrownBy(() => ownOperatorOf({ actor }))).toMatchObject({
          code: "ops_operator_session_required",
          httpStatus: 403,
        });
      }
    });
  });

  describe("when the session is impersonated", () => {
    /** @scenario "Only an operator's own session signs a change" */
    it("refuses it as a 403 for an impersonated session", () => {
      const impersonated = { type: "user", id: "user_sam", impersonatorId: "user_olivia" };

      expect(thrownBy(() => ownOperatorOf({ actor: impersonated }))).toMatchObject({
        code: "ops_impersonated_operator_refused",
        httpStatus: 403,
      });
    });
  });
});
