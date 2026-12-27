import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { describe, expect, it } from "vitest";

import {
  batchCharactersOf,
  batchSizeOf,
  MODEL_CALL_RULES,
  PII_REDACTION_MODEL_TIMEOUT_MS,
  SINGLE_CALL_RULES,
  SPLIT_RUN_RULES,
  piiRedactionModelTargetOf,
} from "../pii-redaction-model.rules.ts";
import { isTooLongForModel } from "../pii-redaction-split.rules.ts";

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
describe("isTooLongForModel with splitting off", () => {
  /** @scenario "A long batch skips the model and goes to the local check" */
  it("keeps a batch of exactly 8,000 characters on the model", () => {
    expect(PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS).toBe(8_000);
    expect(isTooLongForModel({ characters: 8_000, splitting: false })).toBe(false);
  });

  /** @scenario "A long batch skips the model and goes to the local check" */
  it("sends one text over 8,000 characters to the local check", () => {
    expect(isTooLongForModel({ characters: 8_001, splitting: false })).toBe(true);
  });

  /** @scenario "A long batch skips the model and goes to the local check" */
  it("counts the whole batch, so many short texts add up", () => {
    const texts = Array.from({ length: 5 }, () => "a".repeat(2_000));

    expect(batchCharactersOf(texts)).toBe(10_000);
    expect(isTooLongForModel({ characters: batchCharactersOf(texts), splitting: false })).toBe(
      true,
    );
  });
});

describe("MODEL_CALL_RULES", () => {
  /** @scenario "A split span runs up to eight calls at once and waits for a slot again after each one" */
  /** @scenario "The split breaker opens after eight failed calls in a row, not after one slow call" */
  /** @scenario "A guardrail is answered while every slot of trace redaction is taken" */
  it("holds every per-context rule: a single call unlimited, pieces with slots and eight failures", () => {
    expect(MODEL_CALL_RULES).toEqual({
      single: { slots: null, failuresToOpen: 3, throttleCounts: false, coolDownMs: 60_000 },
      split: { slots: 8, failuresToOpen: 8, throttleCounts: true, coolDownMs: 60_000 },
      check: { slots: 40, failuresToOpen: 8, throttleCounts: false, coolDownMs: 60_000 },
    });
  });

  /** @scenario "A model that times out three times in a row is skipped for a minute" */
  it("keeps every breaker open longer than its probe's time cap", () => {
    for (const rules of Object.values(MODEL_CALL_RULES)) {
      expect(rules.coolDownMs).toBeGreaterThan(PII_REDACTION_MODEL_TIMEOUT_MS);
    }
  });
});

describe("SINGLE_CALL_RULES", () => {
  /** @scenario "A throttled short batch waits and is sent again until the model answers it" */
  it("lets a redaction batch wait two minutes for room and an evaluator check until its deadline", () => {
    expect(SINGLE_CALL_RULES).toEqual({
      redaction: { throttleWaits: { firstMs: 1_000, longestMs: 15_000, totalMs: 120_000 } },
      evaluation: {
        throttleWaits: { firstMs: 250, longestMs: 4_000, totalMs: Number.POSITIVE_INFINITY },
      },
    });
  });
});

describe("SPLIT_RUN_RULES", () => {
  /** @scenario "A throttled piece waits for room and uses up none of its tries" */
  it("lets both wait for room, an evaluator piece more briefly and never for the breaker", () => {
    expect(SPLIT_RUN_RULES).toEqual({
      redaction: {
        context: "split",
        callsAtOnce: null,
        cutSlotHoldMs: null,
        triesPerPiece: 3,
        throttleWaits: { firstMs: 1_000, longestMs: 15_000 },
        waitsForBreaker: true,
      },
      evaluation: {
        context: "check",
        callsAtOnce: 10,
        cutSlotHoldMs: 5_000,
        triesPerPiece: 2,
        throttleWaits: { firstMs: 250, longestMs: 4_000 },
        waitsForBreaker: false,
      },
    });
  });
});

describe("batchSizeOf", () => {
  /** @scenario "A fallback says which refusal it was and how large its batch was" */
  it("draws its first edge at the model's batch limit and the others at 32,000 and 110,000", () => {
    // The label names the limit: a change to the constant must rename it too.
    expect(PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS).toBe(8_000);
    const edges = [
      PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS,
      PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS + 1,
      32_000,
      32_001,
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
