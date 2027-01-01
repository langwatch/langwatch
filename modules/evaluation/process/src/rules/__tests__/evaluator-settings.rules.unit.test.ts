import { evaluatorsSchema } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";
import { z, ZodError } from "zod";

import {
  callSettingsOver,
  parseDispatchSettings,
  pickGenerationParams,
  withGivenModelOnly,
  withSavedPiiSwitchesRead,
} from "../evaluator-settings.rules.ts";
import { findMissingGuardrailVariables } from "../guardrail-call.rules.ts";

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
        checkType: "langevals/llm_boolean",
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

      const checkType = "langevals/llm_boolean";
      expect(parseDispatchSettings({ checkType, schema: judgeSchema, settings })).toEqual(settings);
    });
  });

  describe("when the evaluator's own settings are invalid", () => {
    /** @scenario "Invalid evaluator settings are refused even when generation parameters ride along" */
    it("throws the schema's error instead of dispatching the generation parameters alone", () => {
      expect(() =>
        parseDispatchSettings({
          checkType: "langevals/llm_boolean",
          schema: judgeSchema,
          settings: { model: 42, temperature: 0.2 },
        }),
      ).toThrow(ZodError);
    });
  });

  describe("when the evaluator has no generated schema", () => {
    it("returns no parsed settings", () => {
      expect(
        parseDispatchSettings({
          checkType: "langevals/llm_boolean",
          schema: undefined,
          settings: { temperature: 0.2 },
        }),
      ).toBeUndefined();
    });
  });
});

describe("parseDispatchSettings, given settings with judge messages", () => {
  const messages = [
    { role: "system", content: "You grade answers.", name: "grader" },
    { role: "user", content: "Is {{output}} polite?" },
  ];

  describe("when the evaluator is an LLM judge", () => {
    /** @scenario "A judge written as messages keeps only the role and text of each message" */
    it.each(["langevals/llm_boolean", "langevals/llm_score", "langevals/llm_category"])(
      "keeps the role and text of each message for %s",
      (checkType) => {
        const settings = parseDispatchSettings({
          checkType,
          schema: judgeSchema,
          settings: { model: "openai/gpt-5", prompt: "joined", messages },
        });

        expect(settings?.messages).toEqual([
          { role: "system", content: "You grade answers." },
          { role: "user", content: "Is {{output}} polite?" },
        ]);
      },
    );
  });

  describe("when the LLM judge runs on a decision model", () => {
    /** @scenario "A judge on a decision model keeps reading its prompt, not its messages" */
    it("drops the messages, as that judge reads its prompt alone", () => {
      const settings = parseDispatchSettings({
        checkType: "langevals/llm_boolean",
        schema: judgeSchema,
        settings: { model: "langwatch/instant-evals", prompt: "joined", messages },
      });

      expect(settings).toEqual({ model: "langwatch/instant-evals", prompt: "joined" });
      const asked = { checkType: "langevals/llm_boolean", requiredFields: [], settings };
      expect(findMissingGuardrailVariables({ ...asked, sent: { input: "hi" } })).toEqual([]);
    });
  });

  describe("when the evaluator is not an LLM judge", () => {
    it("drops the messages its schema does not know", () => {
      const settings = parseDispatchSettings({
        checkType: "langevals/off_topic",
        schema: judgeSchema,
        settings: { model: "openai/gpt-5", prompt: "joined", messages },
      });

      expect(settings).not.toHaveProperty("messages");
    });
  });
});

describe("callSettingsOver", () => {
  const JUDGE = "langevals/llm_boolean";
  const saved = { model: "openai/gpt-5", prompt: "joined", messages: [{ role: "user" }] };

  describe("when a call sends a prompt and no messages", () => {
    /** @scenario "A caller's prompt replaces the saved messages, as it replaces the saved prompt" */
    it("judges by the call's prompt, without the saved messages", () => {
      expect(callSettingsOver({ checkType: JUDGE, saved, call: { prompt: "mine" } })).toEqual({
        model: "openai/gpt-5",
        prompt: "mine",
      });
    });
  });

  describe("when a call sends messages and no prompt", () => {
    /** @scenario "A judge's prompt is its messages joined, for a model that reads only the prompt" */
    it("makes its messages the prompt too, joined as the editor saves them", () => {
      const messages = [
        { role: "system", content: "Grade it." },
        { role: "user", content: "Is {{output}} polite?" },
      ];

      expect(callSettingsOver({ checkType: JUDGE, saved, call: { messages } })).toEqual({
        model: "openai/gpt-5",
        prompt: "Grade it.\n\nIs {{output}} polite?",
        messages,
      });
    });
  });

  describe("when a saved judge's prompt is not its messages joined", () => {
    /** @scenario "A judge's prompt is its messages joined, for a model that reads only the prompt" */
    it("reads the saved messages joined as the prompt, as an online run reads them", () => {
      const turns = [
        { role: "system", content: "Grade it." },
        { role: "user", content: "Is {{output}} polite?" },
      ];

      expect(
        callSettingsOver({ checkType: JUDGE, saved: { ...saved, messages: turns }, call: {} }),
      ).toMatchObject({ prompt: "Grade it.\n\nIs {{output}} polite?", messages: turns });
    });
  });

  describe("when the evaluator is not an LLM judge", () => {
    it("lays the call over the saved settings and makes no prompt of its messages", () => {
      const call = { messages: [{ role: "user", content: "mine" }] };

      expect(
        callSettingsOver({ checkType: "langevals/off_topic", saved: { prompt: "kept" }, call }),
      ).toEqual({ prompt: "kept", ...call });
    });
  });

  describe("when a call sends messages or no prompt", () => {
    it("lays the call's settings over the saved ones", () => {
      const messages = [{ role: "user", content: "mine" }];

      expect(
        callSettingsOver({ checkType: JUDGE, saved, call: { prompt: "mine", messages } }),
      ).toEqual({
        model: "openai/gpt-5",
        prompt: "mine",
        messages,
      });
      expect(callSettingsOver({ checkType: JUDGE, saved, call: { temperature: 0 } })).toEqual({
        ...saved,
        temperature: 0,
      });
      expect(callSettingsOver({ checkType: JUDGE, saved, call: undefined })).toEqual(saved);
    });
  });
});

describe("withSavedPiiSwitchesRead", () => {
  const piiSchema = evaluatorsSchema.shape["presidio/pii_detection"].shape.settings;
  const parsedEntities = (entities: Record<string, boolean>) =>
    parseDispatchSettings({
      checkType: "presidio/pii_detection",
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

describe("withGivenModelOnly", () => {
  const model = "anthropic/claude-sonnet-5-5";

  /** @scenario "A check whose old settings held no model runs on the model it is given" */
  it.each([
    "langevals/sentiment",
    "langevals/similarity",
    "ragas/bleu_score",
    "ragas/rouge_score",
    "lingua/language_detection",
  ])("puts back the model %s was given, which its old settings drop", (checkType) => {
    expect(withGivenModelOnly({ checkType, given: { model }, settings: { value: "a" } })).toEqual({
      value: "a",
      model,
    });
  });

  /** @scenario "A check whose old settings held no model runs on the model it is given" */
  it("drops the default an old check was not given", () => {
    const settings = { model: "openai/gpt-6-luna", max_tokens: 1 };

    expect(withGivenModelOnly({ checkType: "langevals/off_topic", given: {}, settings })).toEqual({
      max_tokens: 1,
    });
  });

  it("leaves any other evaluator's settings as they are", () => {
    const settings = { model: "openai/gpt-6-luna" };

    expect(withGivenModelOnly({ checkType: "langevals/llm_boolean", given: {}, settings })).toBe(
      settings,
    );
  });
});
