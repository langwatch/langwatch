/**
 * What a save refused for the gateway's guardrails tells the reader.
 * Spec: modules/evaluator/specs/evaluator-guardrail-check.feature
 */
import { describe, expect, it } from "vitest";

import { explainHandledError } from "../presentation.ts";

const LONG = "g".repeat(128);

const describeRefusal = (
  guardrails: unknown,
  change: { label?: string; workflowId?: string; labels?: string[]; unpublishes?: boolean } = {},
) =>
  explainHandledError({
    code: "evaluator_guardrails_stopped",
    meta: { guardrails, ...change },
    httpStatus: 409,
    fault: "customer",
    retryable: false,
    tips: [],
    docsUrl: undefined,
    traceId: undefined,
    reasons: [],
  }).description;

describe("given an evaluator_guardrails_stopped refusal", () => {
  /** @scenario "The refusal names a guardrail however long its name is" */
  it.each([
    { given: [LONG], says: `The guardrail ${LONG} runs the latest version` },
    { given: ["Tone", LONG], says: `These guardrails run: Tone, ${LONG}. Each runs the latest` },
    { given: [], says: "A guardrail runs the latest version" },
    { given: "Tone", says: "A guardrail runs the latest version" },
  ])("says which guardrails run it, given $given", ({ given, says }) => {
    expect(describeRefusal(given)).toContain(says);
  });

  /** @scenario "The refusal says which label the guardrail runs at" */
  it("names the label it runs at and says to choose another", () => {
    const text = describeRefusal(["Tone"], { label: "production" });
    expect(text).toContain('The guardrail Tone runs this evaluator at the label "production"');
    expect(text).toContain("choose another label");
    expect(text).not.toContain("latest version");
  });

  /** @scenario "The refusal of a publish says how to keep the guardrail running" */
  it("says to keep the evaluator on its workflow version, given a workflow", () => {
    const text = describeRefusal(["Tone"], { workflowId: "workflow_1" });
    expect(text).toContain("The guardrail Tone runs an evaluator that follows this workflow");
    expect(text).toContain("stay on the version it runs now");
    expect(text).toContain("publish again");
    expect(text).not.toContain("then move");

    const atLabel = describeRefusal(["Tone"], { workflowId: "workflow_1", labels: ["production"] });
    expect(atLabel).toContain(
      'stay on the version it runs now, then move "production" to that evaluator version, or remove',
    );
  });

  /** @scenario "The refusal of an unpublish says what to change in the gateway" */
  it("says to choose another evaluator, given a workflow to unpublish", () => {
    const text = describeRefusal(["Tone"], { workflowId: "workflow_1", unpublishes: true });
    expect(text).toContain("The guardrail Tone runs an evaluator on this workflow");
    expect(text).toContain("choose another evaluator");
    expect(text).toContain("unpublish again");
  });
});
