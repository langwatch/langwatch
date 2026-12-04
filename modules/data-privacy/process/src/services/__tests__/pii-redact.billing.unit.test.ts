/**
 * What the redact API bills, through the module's own routing and spend services.
 * Spec: modules/data-privacy/specs/pii-redact-api.feature
 */
import { piiRedactInputSchema } from "@langwatch/data-privacy-contract";
import {
  PII_REDACTION_NANO_USD_PER_CHARACTER,
  PII_REDACTION_RATE_VERSION,
  PII_REDACTION_SPEND_MODEL,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { describe, expect, it } from "vitest";

import { dataPrivacyTestGraph } from "../../app/__tests__/data-privacy.fixture.ts";
import { redactWorld, type RedactWorldOptions } from "./pii-redact-world.fixture.ts";

function setup(options: RedactWorldOptions = {}) {
  const world = redactWorld(options);
  const redact = (body: unknown) =>
    world.service.redact({ ...piiRedactInputSchema.parse(body), projectId: world.projectId });
  return { redact, facts: world.facts };
}

describe("the redact API's spend", () => {
  describe("given a paid Cloud organization that accepted the price", () => {
    /** @scenario "A redacted request is billed once on the PII meter" */
    it("records one fact on the PII meter at the trace redaction rate", async () => {
      const { redact, facts } = setup();

      await redact({ texts: ["Hi Alice", "and Bob"] });

      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({
        organizationId: dataPrivacyTestGraph.organizationId,
        projectId: dataPrivacyTestGraph.projectId,
        model: PII_REDACTION_SPEND_MODEL,
        rateVersion: PII_REDACTION_RATE_VERSION,
        characters: 15,
        texts: 2,
        priceNanoUsd: 15 * PII_REDACTION_NANO_USD_PER_CHARACTER,
      });
    });
  });

  describe("given the organization is also on the model's free list", () => {
    /** @scenario "The free list does not reach the redact API" */
    it("still prices the call", async () => {
      const { redact, facts } = setup({ freeList: true });

      await redact({ texts: ["Alice"] });

      expect(facts[0]?.priceNanoUsd).toBe(5 * PII_REDACTION_NANO_USD_PER_CHARACTER);
    });
  });
});
