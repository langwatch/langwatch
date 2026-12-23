/**
 * The "account under review" refusal is read by a person as one message: the description and the
 * tips that add to it. It once said "keeps working" twice.
 * Spec: specs/features/handled-error-presentation.feature
 */
import { describe, expect, it } from "vitest";

import { explainHandledError, supplementalTips } from "../presentation.ts";
import type { HandledErrorShape } from "../read-handled-error.ts";
import { remediation } from "../remediation.ts";

const refusal: HandledErrorShape = {
  code: "account_under_review",
  meta: {},
  httpStatus: 403,
  fault: "customer",
  retryable: false,
  tips: [],
  docsUrl: undefined,
  traceId: undefined,
  reasons: [],
};

describe("an account under review", () => {
  /** @scenario An account under review reads as one clean message */
  it("reads as one clean message with nothing said twice", () => {
    const { description } = explainHandledError(refusal);
    const tips = supplementalTips({
      tips: remediation("account_under_review").tips ?? [],
      description,
    });
    const message = [description, ...tips].join(" ");

    expect(message.startsWith("Your account is being reviewed; this unlocks shortly.")).toBe(true);
    const clauses = message
      .toLowerCase()
      .split(/[.;]/)
      .map((clause) => clause.trim())
      .filter(Boolean);
    expect(new Set(clauses).size).toBe(clauses.length);
    expect(message.match(/keeps? working/gi) ?? []).toHaveLength(1);
  });
});
