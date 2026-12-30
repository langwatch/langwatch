import { describe, expect, it } from "vitest";

import { instantEvalGeminiSchemaOf } from "../instant-eval-gemini-wire.rules.ts";

describe("instantEvalGeminiSchemaOf", () => {
  describe("given criteria whose names are refused schema keywords", () => {
    /** @scenario "A criterion named like a refused schema key still reaches a Gemini backend" */
    it("keeps every criterion and drops the keywords only where they are keywords", () => {
      const criterion = { type: "string", enum: ["true", "false", "inconclusive"] };
      const parameters = {
        $schema: "http://json-schema.org/draft-07/schema#",
        type: "object",
        additionalProperties: false,
        strict: true,
        properties: {
          criteria: {
            type: "object",
            additionalProperties: false,
            properties: {
              strict: criterion,
              additionalProperties: criterion,
              $schema: criterion,
              the_agent_offers_a_refund: criterion,
            },
            required: ["strict", "additionalProperties", "$schema", "the_agent_offers_a_refund"],
          },
        },
        required: ["criteria"],
      };

      expect(instantEvalGeminiSchemaOf(parameters)).toEqual({
        type: "object",
        properties: {
          criteria: {
            type: "object",
            properties: {
              strict: criterion,
              additionalProperties: criterion,
              $schema: criterion,
              the_agent_offers_a_refund: criterion,
            },
            required: ["strict", "additionalProperties", "$schema", "the_agent_offers_a_refund"],
          },
        },
        required: ["criteria"],
      });
    });
  });
});
