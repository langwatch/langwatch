/**
 * Built-in evaluators that are no longer in the catalogue, each with the judge its id and settings
 * now mean (ADR-286). The upgrade's move writes that judge; a call by the old id runs it.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { z } from "zod";

import type { EvaluatorJudgeEngine } from "./evaluator-engine.ts";
import type { EvaluatorDefinition } from "./evaluator.ts";

/** The id language detection had while a library answered it. */
export const LANGUAGE_DETECTION = "lingua/language_detection";

const LOOKALIKES =
  "Danish and Norwegian, or Spanish and Portuguese, look alike but are different languages.";
const NOT_COUNTED =
  "Names, titles, code, quotes and single words in another language do not count.";

/** The question is whether the language is wrong, so true fails. */
export const LANGUAGE_DETECTION_FAIL_ON = ["true"] as const;

/** The reply is in the language of the person's last message. */
export const RIGHT_LANGUAGE_PROMPT = `Read the person's message {{input}} and the agent's reply {{output}}.
The right language is the one of the person's last message, unless the person asks for a reply, a text or a translation in another language: then that one is right.
Answer true if the reply, or a whole sentence of it, is not in the right language. ${LOOKALIKES}
Answer false if the reply is in the right language. ${NOT_COUNTED}`;

const languageNames = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

function expectedLanguagePrompt(language: string): string {
  return `Read the agent's reply {{output}}. The right language is ${language}.
Answer true if the reply, or a whole sentence of it, is not in ${language}. ${LOOKALIKES}
Answer false if the reply is in ${language}. ${NOT_COUNTED}`;
}

function sharedExpectedLanguagePrompt(language: string): string {
  return `Read the person's message {{input}} and the agent's reply {{output}}. The right language is ${language}, for both.
Answer true if the message or the reply, or a whole sentence of either, is not in ${language}. ${LOOKALIKES}
Answer false if the message and the reply are both in ${language}. ${NOT_COUNTED}`;
}

/** The English name of the ISO 639-1 code the settings carry: one, or none for no language. */
function expectedLanguages(value: unknown): string[] {
  if (typeof value !== "string" || !/^[a-z]{2}$/i.test(value)) return [];
  const name = languageNames.of(value.toLowerCase());
  return name ? [name] : [];
}

/**
 * The question the check's settings ask. "Output matches a language" with no language named
 * compares with the input, since there is nothing else to compare with.
 */
function languageDetectionPromptOf(settings: unknown): string {
  const { check_for: checkFor, expected_language: expected } = (settings ?? {}) as Record<
    string,
    unknown
  >;
  const [language] = expectedLanguages(expected);
  if (language === undefined) return RIGHT_LANGUAGE_PROMPT;
  return checkFor === "output_matches_language"
    ? expectedLanguagePrompt(language)
    : sharedExpectedLanguagePrompt(language);
}

const LANGUAGE_CODES =
  "AF AR AZ BE BG BN BS CA CS CY DA DE EL EN EO ES ET EU FA FI FR GA GU HE HI HR HU HY ID IS IT JA KA KK KO LA LG LT LV MI MK MN MR MS NB NL NN PA PL PT RO RU SK SL SN SO SQ SR ST SV SW TA TE TH TL TN TR TS UK UR VI XH YO ZH ZU".split(
    " ",
  );
const LANGUAGE_DETECTION_SETTINGS = {
  check_for: { description: "What should be checked", default: "input_matches_output" },
  expected_language: {
    description: "The specific language that the output is expected to be",
    default: undefined,
  },
  min_words: { description: "No longer used: a text of any length is read", default: 7 },
  threshold: { description: "No longer used: the judge answers yes or no", default: 0.25 },
};
const languageDetectionSettingsSchema = z.object({
  check_for: z
    .union([z.literal("input_matches_output"), z.literal("output_matches_language")])
    .describe(LANGUAGE_DETECTION_SETTINGS.check_for.description)
    .default("input_matches_output"),
  expected_language: z
    .union(LANGUAGE_CODES.map((code) => z.literal(code)))
    .optional()
    .describe(LANGUAGE_DETECTION_SETTINGS.expected_language.description),
  min_words: z.number().describe(LANGUAGE_DETECTION_SETTINGS.min_words.description).default(7),
  threshold: z.number().describe(LANGUAGE_DETECTION_SETTINGS.threshold.description).default(0.25),
});

type RetiredEvaluator = Readonly<{
  /** What a row or a call still naming the id is called, and the fields it sends. */
  definition: EvaluatorDefinition;
  /** What its settings may hold, for a call that sends them and the editor of a row not moved. */
  settingsSchema: z.ZodType<Record<string, unknown>, Record<string, unknown>>;
  evaluatorType: "langevals/llm_boolean";
  engine: EvaluatorJudgeEngine;
  promptOf: (settings: unknown) => string;
  /** The template a new evaluator starts from in its place. */
  templateName: string;
}>;

const RETIRED_EVALUATORS: Readonly<Record<string, RetiredEvaluator>> = {
  [LANGUAGE_DETECTION]: {
    definition: {
      name: "Language Detection",
      description: "Asks a decision model whether the output is in the right language.",
      category: "quality",
      isGuardrail: true,
      requiredFields: ["output"],
      optionalFields: ["input"],
      settings: LANGUAGE_DETECTION_SETTINGS,
      envVars: [],
      result: {
        passed: { description: "True when the output is in the right language" },
        score: { description: "1 when the output is in the right language, 0 when it is not" },
        label: { description: "The judge's answer: true when the language is wrong" },
      },
    },
    settingsSchema: languageDetectionSettingsSchema,
    evaluatorType: "langevals/llm_boolean",
    engine: { kind: "decision", resultType: "pass_fail", failOn: [...LANGUAGE_DETECTION_FAIL_ON] },
    promptOf: languageDetectionPromptOf,
    templateName: "Replies in the right language",
  },
};

/** A judge as an evaluator stores it: its type, its settings and its engine. */
export type RetiredEvaluatorJudge = Readonly<{
  evaluatorType: string;
  settings: { model: string; prompt: string };
  engine: EvaluatorJudgeEngine;
}>;

/** What an evaluator id means today: the judge it was retired to, or itself. */
export type RetiredEvaluatorReading =
  | Readonly<{
      kind: "retired";
      prompt: string;
      judgeOn: (model: string) => RetiredEvaluatorJudge;
    }>
  | Readonly<{ kind: "current" }>;

export function readRetiredEvaluator({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: unknown;
}): RetiredEvaluatorReading {
  const [retired] = retiredRows(evaluatorType);
  if (!retired) return { kind: "current" };
  const { engine, promptOf } = retired;
  const prompt = promptOf(settings);
  return {
    kind: "retired",
    prompt,
    judgeOn: (model) => ({
      evaluatorType: retired.evaluatorType,
      settings: { model, prompt },
      engine,
    }),
  };
}

export function isRetiredEvaluatorType(evaluatorType: string): boolean {
  return retiredRows(evaluatorType).length > 0;
}

/** Why no new evaluator may name this id: it was retired, or it is not in the catalogue. */
export function refusedEvaluatorTypeMessage(evaluatorType: string): string {
  const [retired] = retiredRows(evaluatorType);
  return retired
    ? `${evaluatorType} is no longer an evaluator. Create one from the "${retired.templateName}" template instead.`
    : `Unknown evaluatorType "${evaluatorType}". Pick one of the types in this error's expected list and retry.`;
}

/** The definition a retired id had: one, or none for an id that is not retired. */
export function retiredEvaluatorDefinitions(evaluatorType: string): EvaluatorDefinition[] {
  return retiredRows(evaluatorType).map(({ definition }) => definition);
}

/** The settings schema a retired id had: one, or none for an id that is not retired. */
export function retiredEvaluatorSettingsSchemas(
  evaluatorType: string,
): RetiredEvaluator["settingsSchema"][] {
  return retiredRows(evaluatorType).map(({ settingsSchema }) => settingsSchema);
}

/** Where a stored evaluator config keeps its settings; a run reads them in this order. */
export type EvaluatorOwnSettings =
  | Readonly<{ kind: "nested" | "top_level"; settings: Record<string, unknown> }>
  | Readonly<{ kind: "none" }>;

const CONFIG_METADATA_KEYS: ReadonlySet<string> = new Set(["evaluatorType", "settings"]);

/** The settings a stored config holds: `config.settings`, else its own top level. */
export function evaluatorOwnSettingsOf(config: unknown): EvaluatorOwnSettings {
  const nested = Object.entries(recordOf(recordOf(config).settings));
  if (nested.length > 0) return { kind: "nested", settings: Object.fromEntries(nested) };
  const topLevel = Object.entries(recordOf(config)).filter(
    ([key]) => !CONFIG_METADATA_KEYS.has(key),
  );
  return topLevel.length > 0
    ? { kind: "top_level", settings: Object.fromEntries(topLevel) }
    : { kind: "none" };
}

/** The settings a saved check runs with, if any: a retired one's wherever kept, else the nested. */
export function savedEvaluatorSettingsOf(
  config: unknown,
): Readonly<{ settings?: Record<string, unknown> }> {
  const { evaluatorType, settings } = recordOf(config);
  if (typeof evaluatorType !== "string" || !isRetiredEvaluatorType(evaluatorType)) {
    return settings === undefined ? {} : { settings: recordOf(settings) };
  }
  const own = evaluatorOwnSettingsOf(config);
  return own.kind === "none" ? {} : { settings: own.settings };
}

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The table's row for an id: one, or none. */
function retiredRows(evaluatorType: string): RetiredEvaluator[] {
  return Object.entries(RETIRED_EVALUATORS)
    .filter(([id]) => id === evaluatorType)
    .map(([, row]) => row);
}
