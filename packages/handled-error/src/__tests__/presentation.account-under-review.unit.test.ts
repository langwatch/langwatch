/**
 * The "account under review" refusal is read by a person as one message: the description and the
 * tips that add to it. An API or CLI caller reads the tips alone.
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
      "This can take up to a day. You can look around and set things up in the meantime. Questions? Email support@langwatch.ai.",
    );
  });

  /** @scenario "In enforce mode an account under review is refused the doors that spend, mint a credential or send to a URL" */
  it("names the administrator on a self-hosted install", () => {
    expect(explain({ deployment: "self_hosted" })).toBe(
      "This can take up to a day. You can look around and set things up in the meantime. Questions? Ask your administrator.",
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

    expect(message.startsWith("This can take up to a day.")).toBe(true);
    const clauses = message
      .toLowerCase()
      .split(/[.;]/)
      .map((clause) => clause.trim())
      .filter(Boolean);
    expect(new Set(clauses).size).toBe(clauses.length);
    expect(message.match(/set things up|setting up/gi) ?? []).toHaveLength(1);
    expect(tips).toEqual([
      "Models, API keys, provider credentials and outbound URLs unlock once the account is accepted",
    ]);
  });

  /** @scenario An account under review reads as one clean message */
  it("still tells an API or CLI caller what works meanwhile", () => {
    expect(remediation("account_under_review").tips).toContain(
      "You can look around and set things up in the meantime",
    );
  });
});
