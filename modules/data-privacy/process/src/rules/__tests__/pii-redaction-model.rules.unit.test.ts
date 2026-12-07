import {
  PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS,
  PII_REDACTION_MODEL_MAX_SPLIT_CHARACTERS,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { describe, expect, it } from "vitest";

import {
  batchCharactersOf,
  batchSizeOf,
  MODEL_CALL_RULES,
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

  /** @scenario "A deployment that names no model behaves exactly as today" */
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
describe("planSpan with splitting off", () => {
  /** @scenario "A long batch skips the model and goes to Presidio" */
  it("keeps a batch of exactly 8,000 characters on the model", () => {
    expect(PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS).toBe(8_000);
    expect(planSpan({ texts: ["a".repeat(8_000)], splitting: false }).kind).toBe("single");
  });

  /** @scenario "A long batch skips the model and goes to Presidio" */
  it("sends one text over 8,000 characters to Presidio", () => {
    expect(planSpan({ texts: ["a".repeat(8_001)], splitting: false }).kind).toBe("too_long");
  });

  /** @scenario "A long batch skips the model and goes to Presidio" */
  it("counts the whole batch, so many short texts add up", () => {
    const texts = Array.from({ length: 5 }, () => "a".repeat(2_000));

    expect(batchCharactersOf(texts)).toBe(10_000);
    expect(planSpan({ texts, splitting: false }).kind).toBe("too_long");
  });
});

describe("MODEL_CALL_RULES", () => {
  /** @scenario "A split span runs up to eight calls at once and its later pieces on the slots it holds" */
  it("holds every per-context rule: a single call unlimited, a split span eight slots, 50 s each", () => {
    expect(MODEL_CALL_RULES).toEqual({
      single: { budgetMs: 50_000, slots: null },
      split: { budgetMs: 50_000, slots: 8 },
    });
  });
});

describe("batchSizeOf", () => {
  /** @scenario "A fallback says which refusal it was and how large its batch was" */
  it("draws its 8k and 32k edges at the model's batch and split limits", () => {
    // The labels name the limits: a change to either constant must rename the labels too.
    expect(PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS).toBe(8_000);
    expect(PII_REDACTION_MODEL_MAX_SPLIT_CHARACTERS).toBe(32_000);
    const edges = [
      PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS,
      PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS + 1,
      PII_REDACTION_MODEL_MAX_SPLIT_CHARACTERS,
      PII_REDACTION_MODEL_MAX_SPLIT_CHARACTERS + 1,
      110_000,
      110_001,
    ];

    expect(edges.map((characters) => batchSizeOf(characters))).toEqual([
      "8k_or_less",
      "8k_to_32k",
      "8k_to_32k",
      "32k_to_110k",
      "32k_to_110k",
      "over_110k",
    ]);
  });
});
