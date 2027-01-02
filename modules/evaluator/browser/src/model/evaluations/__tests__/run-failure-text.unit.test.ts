/** @see specs/auth/sign-up-screening.feature */
import { describe, expect, it } from "vitest";

import { runFailureText } from "../run-failure-text.ts";

const refused = (code: string) =>
  Object.assign(new Error(code), {
    data: { error: { code, meta: {}, httpStatus: 403, fault: "customer", retryable: false } },
  });

describe("runFailureText()", () => {
  /** @scenario "Every screen a held person can be refused on shows the held message" */
  it("says an account under review in words, never as its code", () => {
    const text = runFailureText({ error: refused("account_under_review") });

    expect(text).toMatch(/^We're checking your account\. This can take up to a day\./);
    expect(text).not.toContain("account_under_review");
  });

  it("keeps the message of a failure that carries no code", () => {
    expect(runFailureText({ error: new Error("socket closed") })).toBe("socket closed");
  });
});
