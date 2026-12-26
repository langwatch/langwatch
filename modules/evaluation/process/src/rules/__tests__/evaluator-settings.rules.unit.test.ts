import { evaluatorsSchema } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";
import { z, ZodError } from "zod";

import {
  parseDispatchSettings,
  pickGenerationParams,
  withSavedPiiSwitchesRead,
} from "../evaluator-settings.rules.ts";

const judgeSchema = z.object({ model: z.string(), prompt: z.string() });

describe("pickGenerationParams", () => {
  describe("when the settings carry generation parameters next to evaluator fields", () => {
    it("keeps the whitelisted parameters and drops everything else", () => {
      expect(
        pickGenerationParams({
          model: "anthropic/claude-sonnet-4-5",
          prompt: "judge it",
          temperature: 1,
          top_p: 1,
          max_tokens: 64000,
          top_k: 40,
          verbosity: "medium",
          seed: null,
        }),
      ).toEqual({ temperature: 1, top_p: 1, max_tokens: 64000 });
    });
  });

  describe("when there are no settings", () => {
    it("returns nothing", () => {
      expect(pickGenerationParams(undefined)).toEqual({});
      expect(pickGenerationParams(null)).toEqual({});
    });
  });
});

describe("parseDispatchSettings", () => {
  describe("when the evaluator's schema declares no generation parameters", () => {
    /** @scenario "Generation parameters survive the settings schema parse on the API route" */
    it("keeps the temperature and top_p and drops a field neither names", () => {
      const settings = parseDispatchSettings({
        schema: judgeSchema,
        settings: {
          model: "openai/gpt-5",
          prompt: "judge it",
          temperature: 0.2,
          top_p: 1,
          top_k: 40,
        },
      });

      expect(settings).toEqual({
        model: "openai/gpt-5",
        prompt: "judge it",
        temperature: 0.2,
        top_p: 1,
      });
    });
  });

  describe("when a judge's settings carry options no schema declares", () => {
    /** @scenario A judge run through the API keeps its options */
    it("puts every option back", () => {
      const settings = {
        model: "openai/gpt-5",
        prompt: "judge it",
        max_tokens: 2048,
        over_max_tokens: "skip",
        named_fields_only: true,
        skip_when_missing: ["output"],
        score_from_list: "share",
        skip_dont_know: true,
      };

      expect(parseDispatchSettings({ schema: judgeSchema, settings })).toEqual(settings);
    });
  });

  describe("when the evaluator's own settings are invalid", () => {
    /** @scenario "Invalid evaluator settings are refused even when generation parameters ride along" */
    it("throws the schema's error instead of dispatching the generation parameters alone", () => {
      expect(() =>
        parseDispatchSettings({
          schema: judgeSchema,
          settings: { model: 42, temperature: 0.2 },
        }),
      ).toThrow(ZodError);
    });
  });

  describe("when the evaluator has no generated schema", () => {
    it("returns no parsed settings", () => {
      expect(
        parseDispatchSettings({ schema: undefined, settings: { temperature: 0.2 } }),
      ).toBeUndefined();
    });
  });
});

describe("withSavedPiiSwitchesRead", () => {
  const piiSchema = evaluatorsSchema.shape["presidio/pii_detection"].shape.settings;
  const parsedEntities = (entities: Record<string, boolean>) =>
    parseDispatchSettings({
      schema: piiSchema,
      settings: withSavedPiiSwitchesRead({
        checkType: "presidio/pii_detection",
        settings: { entities, min_threshold: 0.5 },
      }),
    })?.entities as Record<string, boolean>;

  describe("when a PII check saved before the CPF switch is dispatched", () => {
    /** @scenario "An API or guardrail call of a check saved before the CPF switch keeps Aadhaar on" */
    it("asks for Aadhaar, CPF and the national ID kinds after the schema parse", () => {
      const entities = parsedEntities({ email_address: true, in_aadhaar: false, us_ssn: false });

      expect(entities.in_aadhaar).toBe(true);
      expect(entities.br_cpf).toBe(true);
      expect(entities.es_nif).toBe(true);
      expect(entities.us_ssn).toBe(false);
    });
  });

  describe("when a check saved with the CPF switch turned Aadhaar off", () => {
    /** @scenario "A check saved with the CPF switch keeps its own Aadhaar choice" */
    it("keeps Aadhaar off", () => {
      expect(parsedEntities({ br_cpf: true, in_aadhaar: false }).in_aadhaar).toBe(false);
    });
  });

  describe("when the check is not a PII check", () => {
    it("leaves the settings as they are", () => {
      const settings = { entities: { in_aadhaar: false } };

      expect(withSavedPiiSwitchesRead({ checkType: "langevals/llm_boolean", settings })).toBe(
        settings,
      );
    });
  });
});
