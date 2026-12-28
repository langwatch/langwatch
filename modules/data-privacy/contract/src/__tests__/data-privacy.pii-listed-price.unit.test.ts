/**
 * PII Redaction 1's listed price is pinned to the per-character price a redaction call is
 * charged. Spec: modules/model-provider/specs/langwatch-hosted-models-catalogue.feature
 */
import {
  LANGWATCH_HOSTED_MODELS,
  LANGWATCH_PII_MODEL_ID,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  PII_REDACTION_NANO_USD_PER_CHARACTER,
  PII_REDACTION_SPEND_MODEL,
} from "../data-privacy.pii-redaction-spend.ts";

const NANO_USD_PER_USD = 1_000_000_000;

describe("given PII Redaction 1's listed price", () => {
  /** @scenario "PII Redaction 1's listed price is the price a redaction call charges" */
  it("charges exactly the listed price for 1M characters", () => {
    const listed = LANGWATCH_HOSTED_MODELS.find(
      (model) => model.id === "langwatch/pii-redaction-1",
    )?.listedPrice;
    const chargedUsd = (1_000_000 * PII_REDACTION_NANO_USD_PER_CHARACTER) / NANO_USD_PER_USD;

    expect(listed).toEqual({ unit: "characters", usdPer1M: chargedUsd });
  });
});

describe("given the model a PII redaction spend row names", () => {
  /** @scenario "The ledger row carries the price as its cost and names the PII redaction model" */
  it("is the public id PII Redaction 1 is listed under", () => {
    expect(PII_REDACTION_SPEND_MODEL).toBe(LANGWATCH_PII_MODEL_ID);
  });
});
