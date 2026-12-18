import { explainHandledError } from "@langwatch/handled-error/presentation";
import type { HandledErrorShape } from "@langwatch/handled-error/read-handled-error";
import { describe, expect, it } from "vitest";

function refusal({ code, limit }: { code: string; limit: number }): HandledErrorShape {
  return {
    code,
    meta: { field: "query", limit },
    httpStatus: 422,
    fault: "customer",
    retryable: false,
    tips: [],
    docsUrl: undefined,
    traceId: undefined,
    reasons: [],
  };
}

describe("per-project automation limits", () => {
  /** @scenario "The value alert limit's message names the limit and where to make room" */
  it("names the value alert limit and the Automations page", () => {
    const { description } = explainHandledError(
      refusal({ code: "trigger_value_alert_limit", limit: 25 }),
    );

    expect(description).toBe(
      "This project already runs 25 alerts on a value, such as a pass rate. Delete one on the " +
        "Automations page to add another.",
    );
  });

  /** @scenario "The micro-batch limit's message names the limit and where to make room" */
  it("names the micro-batch limit and the Automations page", () => {
    const { description } = explainHandledError(
      refusal({ code: "trigger_microbatch_limit", limit: 10 }),
    );

    expect(description).toBe(
      "This project already runs 10 automations checked once a minute. Delete one on the " +
        "Automations page, or keep this one to conditions LangWatch can check as each trace settles.",
    );
  });
});
