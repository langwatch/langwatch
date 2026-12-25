/**
 * The evaluators this platform runs itself, in the shape langevals publishes.
 * Pure Zod and literals on purpose: the TypeScript SDK copies this module
 * verbatim (`sdks/typescript/copy-types.sh`), so it may import nothing local.
 */
import { z } from "zod";

export const API_KEYS_AND_SECRETS_DETECTION = "langwatch/api_keys_and_secrets_detection" as const;

/**
 * Language detection, which asks LangWatch Instant (ADR-286). It keeps the id it had when a
 * library answered it, so saved evaluators and API calls need no change.
 */
export const LANGUAGE_DETECTION = "lingua/language_detection" as const;

/** The languages `expected_language` takes, by their ISO 639-1 code. */
export const DETECTION_LANGUAGES = [
  "AF",
  "AR",
  "AZ",
  "BE",
  "BG",
  "BN",
  "BS",
  "CA",
  "CS",
  "CY",
  "DA",
  "DE",
  "EL",
  "EN",
  "EO",
  "ES",
  "ET",
  "EU",
  "FA",
  "FI",
  "FR",
  "GA",
  "GU",
  "HE",
  "HI",
  "HR",
  "HU",
  "HY",
  "ID",
  "IS",
  "IT",
  "JA",
  "KA",
  "KK",
  "KO",
  "LA",
  "LG",
  "LT",
  "LV",
  "MI",
  "MK",
  "MN",
  "MR",
  "MS",
  "NB",
  "NL",
  "NN",
  "PA",
  "PL",
  "PT",
  "RO",
  "RU",
  "SK",
  "SL",
  "SN",
  "SO",
  "SQ",
  "SR",
  "ST",
  "SV",
  "SW",
  "TA",
  "TE",
  "TH",
  "TL",
  "TN",
  "TR",
  "TS",
  "UK",
  "UR",
  "VI",
  "XH",
  "YO",
  "ZH",
  "ZU",
] as const;

export const nativeEvaluatorsSchemaShape = {
  [API_KEYS_AND_SECRETS_DETECTION]: z.object({ settings: z.object({}) }),
  [LANGUAGE_DETECTION]: z.object({
    settings: z.object({
      check_for: z
        .union([z.literal("input_matches_output"), z.literal("output_matches_language")])
        .describe("What should be checked")
        .default("input_matches_output"),
      expected_language: z
        .union(DETECTION_LANGUAGES.map((code) => z.literal(code)))
        .optional()
        .describe("The language the output is expected to be in"),
    }),
  }),
};

/** The evaluators this platform runs itself, in the shape langevals publishes. */
export const NATIVE_EVALUATOR_DEFINITIONS = {
  [API_KEYS_AND_SECRETS_DETECTION]: {
    name: "API Keys & Secrets Detection",
    description:
      "Flags leaked credentials in trace content: provider and cloud API keys, tokens, private keys, and database connection strings. A secret already scrubbed by privacy redaction is still flagged.",
    category: "safety",
    docsUrl: undefined,
    isGuardrail: true,
    requiredFields: [],
    optionalFields: ["input", "output"],
    settings: {},
    envVars: [],
    result: {
      score: { description: "Number of secrets detected; 0 means none were found" },
      passed: {
        description: "True when no secret was detected, false when at least one was",
      },
    },
  },
  [LANGUAGE_DETECTION]: {
    name: "Language Detection",
    description:
      "Checks that the output is in the language of the input, or in a language you name. It asks LangWatch Instant, or your own decision model where Instant is not available.",
    category: "quality",
    docsUrl: undefined,
    isGuardrail: true,
    requiredFields: ["output"],
    optionalFields: ["input"],
    settings: {
      check_for: { description: "What should be checked", default: "input_matches_output" },
      expected_language: {
        description: "The language the output is expected to be in",
        default: undefined,
      },
    },
    envVars: [],
    result: {
      score: { description: "1 when the output is in the right language, 0 when it is not" },
      passed: { description: "True when the output is in the right language" },
    },
  },
} as const;

export const NATIVE_EVALUATOR_TYPES = Object.keys(NATIVE_EVALUATOR_DEFINITIONS);

export const isNativeEvaluatorType = (value: string): boolean =>
  NATIVE_EVALUATOR_TYPES.includes(value);
