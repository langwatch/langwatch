import { explainHandledError } from "@langwatch/handled-error/presentation";
import { describe, expect, it } from "vitest";

describe("a member's key that only its owner may rotate", () => {
  /** @scenario "PP52 Rotating a member's key says who can" */
  it("says who can rotate it, and what the reader can do", () => {
    const { title, description } = explainHandledError({
      code: "personal_project_key_owner_only",
      meta: {},
      httpStatus: 403,
      fault: "customer",
      retryable: false,
      tips: [],
      docsUrl: undefined,
      traceId: undefined,
      reasons: [],
    });

    expect(title).toBe("Only its owner can rotate this key");
    expect(description).toBe("You can revoke it.");
  });
});
