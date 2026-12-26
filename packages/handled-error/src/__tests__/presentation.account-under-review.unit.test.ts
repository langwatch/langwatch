/** @see specs/auth/sign-up-screening.feature */
import { describe, expect, it } from "vitest";

import { explainHandledError } from "../presentation.ts";

const explain = (meta: Record<string, unknown>) =>
  explainHandledError({
    code: "account_under_review",
    meta,
    httpStatus: 403,
    fault: "customer",
    retryable: false,
    tips: [],
    docsUrl: undefined,
    traceId: undefined,
    reasons: [],
  }).description;

describe("given an account held for review", () => {
  /** @scenario "In enforce mode an account under review is refused the doors that spend, mint a credential or send to a URL" */
  it("names the support address on LangWatch Cloud", () => {
    expect(explain({})).toBe(
      "Your account is being reviewed. This usually doesn't take long. Questions? Email support@langwatch.ai.",
    );
  });

  /** @scenario "In enforce mode an account under review is refused the doors that spend, mint a credential or send to a URL" */
  it("names the administrator on a self-hosted install", () => {
    expect(explain({ deployment: "self_hosted" })).toBe(
      "Your account is being reviewed. This usually doesn't take long. Questions? Ask your administrator.",
    );
  });
});
