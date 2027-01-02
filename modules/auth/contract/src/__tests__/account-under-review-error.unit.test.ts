/** @see specs/auth/sign-up-screening.feature */
import { describe, expect, it } from "vitest";

import { AccountUnderReviewError } from "../auth.errors.ts";

describe("AccountUnderReviewError", () => {
  /** @scenario "In enforce mode an account under review is refused the doors that spend, mint a credential or send to a URL" */
  it("names the support address on LangWatch Cloud", () => {
    const error = new AccountUnderReviewError();

    expect(error.message).toBe(
      "We're checking your account. This can take up to a day. You can look around and set things up in the meantime. Questions? Email support@langwatch.ai.",
    );
    expect(error.tips?.[0]).toBe("Questions? Email support@langwatch.ai");
  });

  /** @scenario "In enforce mode an account under review is refused the doors that spend, mint a credential or send to a URL" */
  it("names the administrator, and never our address, on a self-hosted install", () => {
    const error = new AccountUnderReviewError({ selfHosted: true });

    expect(error.message).toBe(
      "We're checking your account. This can take up to a day. You can look around and set things up in the meantime. Questions? Ask your administrator.",
    );
    expect(error.tips?.[0]).toBe("Questions? Ask your administrator");
    expect(error.tips?.join(" ")).not.toContain("support@langwatch.ai");
  });
});
