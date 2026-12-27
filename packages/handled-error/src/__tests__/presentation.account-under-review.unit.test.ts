/**
 * The "account under review" refusal is read by a person as one message: the description and the
 * tips that add to it. It once said "keeps working" twice.
 * @see specs/auth/sign-up-screening.feature
 * @see specs/features/handled-error-presentation.feature
 */
import { describe, expect, it } from "vitest";

import { explainHandledError, supplementalTips } from "../presentation.ts";
import type { HandledErrorShape } from "../read-handled-error.ts";
import { remediation } from "../remediation.ts";

const refusal = (meta: Record<string, unknown>): HandledErrorShape => ({
  code: "account_under_review",
  meta,
  httpStatus: 403,
  fault: "customer",
  retryable: false,
  tips: [],
  docsUrl: undefined,
  traceId: undefined,
  reasons: [],
});

const explain = (meta: Record<string, unknown>) => explainHandledError(refusal(meta)).description;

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

  /** @scenario An account under review reads as one clean message */
  it("reads as one clean message with nothing said twice", () => {
    const description = explain({});
    const tips = supplementalTips({
      tips: remediation("account_under_review").tips ?? [],
      description,
    });
    const message = [description, ...tips].join(" ");

    expect(message.startsWith("Your account is being reviewed.")).toBe(true);
    const clauses = message
      .toLowerCase()
      .split(/[.;]/)
      .map((clause) => clause.trim())
      .filter(Boolean);
    expect(new Set(clauses).size).toBe(clauses.length);
    expect(message.match(/keeps? working/gi) ?? []).toHaveLength(1);
  });
});
