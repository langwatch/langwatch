/**
 * What a Models Playground run reads when the model refused the text, apart from one cut short.
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 */
import { describe, expect, it } from "vitest";

import { explainHandledError } from "../presentation.ts";

const copyOf = (meta: Record<string, unknown>) =>
  explainHandledError({
    code: "model_call_incomplete",
    meta,
    httpStatus: 422,
    fault: "customer",
    retryable: false,
    tips: [],
    docsUrl: undefined,
    traceId: undefined,
    reasons: [],
  });

describe("given a model_call_incomplete refusal", () => {
  /** @scenario "A run the model refused asks for another model and says what it was charged" */
  it.each([
    ["was charged", { costUsd: 0.0009 }, "This run was charged.", "Nothing was charged"],
    ["had no charge", {}, "Nothing was charged.", "This run was charged"],
    ["cost 0", { costUsd: 0 }, "Nothing was charged.", "This run was charged"],
  ])("asks for another model when a refused run %s", (_name, cost, says, neverSays) => {
    const { title, description } = copyOf({ reason: "model_refused", ...cost });

    expect(title).toBe("The model refused this text");
    expect(description).toContain("Try another model");
    expect(description).toContain(says);
    expect(description).not.toContain(neverSays);
  });

  it("keeps its own words for a call cut short", () => {
    const { title, description } = copyOf({ costUsd: 0.0009 });

    expect(title).toBe("The model could not finish this call");
    expect(description).toContain("It was charged for the work already done");
  });
});
