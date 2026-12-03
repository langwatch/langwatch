import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { describe, expect, it } from "vitest";

import {
  batchCharactersOf,
  failureOutcomeOf,
  MODEL_CALL_RULES,
  PII_REDACTION_STEP_DEADLINE_MS,
  piiModelRedactionFailure,
  piiRedactionModelTargetOf,
} from "../pii-redaction-model.rules.ts";
import { planSpan } from "../pii-redaction-split.rules.ts";

const ARN =
  "arn:aws:lambda:eu-central-1:123456789012:function:langwatch-pii-redaction-model-all:live";

describe("piiRedactionModelTargetOf", () => {
  /** @scenario "One setting names the model by Lambda ARN or by address" */
  it("reads an ARN as the model's Lambda and takes the region from it", () => {
    expect(piiRedactionModelTargetOf(` ${ARN} `)).toEqual({
      kind: "lambda",
      functionArn: ARN,
      region: "eu-central-1",
    });
  });

  /** @scenario "One setting names the model by Lambda ARN or by address" */
  it("reads anything else as the HTTP address, without a trailing slash", () => {
    expect(piiRedactionModelTargetOf("http://model:8080/")).toEqual({
      kind: "http",
      endpoint: "http://model:8080",
    });
  });

  /** @scenario "A deployment that names no model refuses Strict in production" */
  it("names no target when the setting is unset or blank", () => {
    expect(piiRedactionModelTargetOf(void 0)).toEqual({ kind: "none" });
    expect(piiRedactionModelTargetOf("  ")).toEqual({ kind: "none" });
  });

  /** @scenario "One setting names the model by Lambda ARN or by address" */
  it("refuses an ARN that is not a Lambda function ARN", () => {
    expect(piiRedactionModelTargetOf("arn:aws:s3:::langwatch-pii-redaction-model-all").kind).toBe(
      "invalid",
    );
  });
});
describe("planSpan at the 8,000 character limit", () => {
  /** @scenario "The 8,000 character limit routes a batch to one call or split calls" */
  it("keeps a batch of exactly 8,000 characters in one call", () => {
    expect(PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS).toBe(8_000);
    expect(planSpan({ texts: ["a".repeat(8_000)] }).kind).toBe("single");
  });

  /** @scenario "The 8,000 character limit routes a batch to one call or split calls" */
  it("splits one text over 8,000 characters", () => {
    expect(planSpan({ texts: ["a".repeat(8_001)] }).kind).toBe("split");
  });

  /** @scenario "The 8,000 character limit routes a batch to one call or split calls" */
  it("counts the whole batch, so many short texts add up to a split", () => {
    const texts = Array.from({ length: 5 }, () => "a".repeat(2_000));

    expect(batchCharactersOf(texts)).toBe(10_000);
    expect(planSpan({ texts }).kind).toBe("split");
  });
});

describe("piiModelRedactionFailure", () => {
  /** @scenario "A model failure fails the redaction step, never stores unredacted text" */
  it("names the error and carries the reason, never any text", () => {
    const error = piiModelRedactionFailure({ reason: "breaker_open" });

    expect(error).toMatchObject({ name: "PiiModelRedactionFailed", reason: "breaker_open" });
    expect(error).toBeInstanceOf(Error);
  });
});

describe("failureOutcomeOf", () => {
  /** @scenario "A model failure fails the redaction step, never stores unredacted text" */
  it("reads an abort as timeout, a Lambda throttle as throttled and anything else as error", () => {
    const named = (name: string) => Object.assign(new Error("x"), { name });

    expect(failureOutcomeOf(named("AbortError"))).toBe("timeout");
    expect(failureOutcomeOf(named("TimeoutError"))).toBe("timeout");
    expect(failureOutcomeOf(named("TooManyRequestsException"))).toBe("throttled");
    expect(failureOutcomeOf(named("ThrottlingException"))).toBe("throttled");
    expect(failureOutcomeOf(new Error("refused"))).toBe("error");
    expect(failureOutcomeOf("refused")).toBe("error");
  });
});

describe("MODEL_CALL_RULES", () => {
  /** @scenario "A long batch waits for split slots until the step's deadline" */
  it("holds every per-context rule: a single call unlimited, split calls six slots, 50 s each", () => {
    expect(MODEL_CALL_RULES).toEqual({
      single: { budgetMs: 50_000, slots: null },
      split: { budgetMs: 50_000, slots: 6 },
    });
  });
});

describe("PII_REDACTION_STEP_DEADLINE_MS", () => {
  /** @scenario "A long batch waits for split slots until the step's deadline" */
  it("gives a redaction step five minutes for the model, split slots included", () => {
    expect(PII_REDACTION_STEP_DEADLINE_MS).toBe(5 * 60_000);
  });
});
