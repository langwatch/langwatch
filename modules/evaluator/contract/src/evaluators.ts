import type { Named } from "@langwatch/module";
/**
 * The evaluator catalogue a host renders and validates against: the types of
 * evaluators.catalogue.ts, plus the native ones of evaluators.native.ts.
 */
import { z } from "zod";

import {
  AGENT_JUDGE_EVALUATOR_TYPE,
  type EvaluatorJudgeEngine,
  QUERY_EVALUATOR_TYPE,
} from "./evaluator-engine.ts";
import type { EvaluatorCategory, EvaluatorDefinition } from "./evaluator.ts";
import {
  AVAILABLE_EVALUATORS as CATALOGUE_EVALUATORS,
  evaluatorsSchema as catalogueEvaluatorsSchema,
} from "./evaluators.catalogue.ts";
import {
  API_KEYS_AND_SECRETS_DETECTION,
  NATIVE_EVALUATOR_DEFINITIONS,
  nativeEvaluatorsSchemaShape,
} from "./evaluators.native.ts";
import { LANGEVALS_RETIRED_EVALUATORS } from "./retired-evaluators.langevals.ts";
import { RETIRED_RAGAS_EVALUATORS } from "./retired-evaluators.ragas.ts";
import type {
  RetiredEvaluator,
  RetiredEvaluatorCategory,
  RetiredEvaluatorService,
} from "./retired-evaluators.row.ts";

const evaluatorsSchemaDefinition = z.object({
  ...catalogueEvaluatorsSchema.shape,
  ...nativeEvaluatorsSchemaShape,
});
export interface EvaluatorsSchema extends Named<typeof evaluatorsSchemaDefinition> {}
export const evaluatorsSchema: EvaluatorsSchema = evaluatorsSchemaDefinition;
export type Evaluators = z.infer<typeof evaluatorsSchema>;
export type EvaluatorTypes = keyof Evaluators;
export type { EvaluatorDefinition, EvaluatorCategory, RetiredEvaluatorService };

const nativeEvaluatorDefinitions = {
  [API_KEYS_AND_SECRETS_DETECTION]: {
    ...NATIVE_EVALUATOR_DEFINITIONS[API_KEYS_AND_SECRETS_DETECTION],
    requiredFields: [
      ...NATIVE_EVALUATOR_DEFINITIONS[API_KEYS_AND_SECRETS_DETECTION].requiredFields,
    ],
    optionalFields: [
      ...NATIVE_EVALUATOR_DEFINITIONS[API_KEYS_AND_SECRETS_DETECTION].optionalFields,
    ],
    settings: { ...NATIVE_EVALUATOR_DEFINITIONS[API_KEYS_AND_SECRETS_DETECTION].settings },
    envVars: [...NATIVE_EVALUATOR_DEFINITIONS[API_KEYS_AND_SECRETS_DETECTION].envVars],
  },
} satisfies Record<string, EvaluatorDefinition>;

export const AVAILABLE_EVALUATORS: Readonly<Record<string, EvaluatorDefinition>> = {
  ...CATALOGUE_EVALUATORS,
  ...nativeEvaluatorDefinitions,
};

/** The definition of a check type, a retired one's included: one, or none when it is unknown. */
export const findEvaluatorDefinitions = (evaluatorType: string): EvaluatorDefinition[] => {
  const definition = Object.hasOwn(AVAILABLE_EVALUATORS, evaluatorType)
    ? AVAILABLE_EVALUATORS[evaluatorType]
    : undefined;

  return definition ? [definition] : retiredEvaluatorDefinitions(evaluatorType);
};

/**
 * PII detection. It runs on the PII model, which takes seconds and not milliseconds, so a caller
 * with a short deadline gives it more time (ADR-213).
 */
export const PII_DETECTION_EVALUATOR = "presidio/pii_detection";

const isSwitchMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A saved PII check's entity switches read for today: a kind it does not name takes the catalogue
 * default (on for every national ID), and a check saved before the br_cpf switch existed holds
 * in_aadhaar off as that time's default, not a choice, so it reads as on.
 * @see modules/evaluation/specs/pii-evaluator-on-model.feature
 */
export function piiEntitySwitchesOf(saved: unknown): Record<string, boolean> {
  const catalogue = AVAILABLE_EVALUATORS[PII_DETECTION_EVALUATOR]?.settings?.entities?.default;
  const given = isSwitchMap(saved) ? saved : {};
  const switches: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(isSwitchMap(catalogue) ? catalogue : {})) {
    switches[key] = value === true;
  }
  for (const [key, value] of Object.entries(given)) {
    if (typeof value === "boolean") switches[key] = value;
  }
  if (!("br_cpf" in given) && given.in_aadhaar === false) switches.in_aadhaar = true;
  return switches;
}

/**
 * A saved check's settings as an editor opens them: a PII check's entity switches read by
 * {@link piiEntitySwitchesOf}, so the editor shows and saves the switches its checks run with.
 */
export function savedSettingsForEditing({
  evaluatorType,
  settings,
}: {
  evaluatorType: string | undefined;
  settings: Record<string, unknown> | null | undefined;
}): Record<string, unknown> {
  const saved = settings ?? {};
  if (evaluatorType !== PII_DETECTION_EVALUATOR) return saved;
  return { ...saved, entities: piiEntitySwitchesOf(saved.entities) };
}

/**
 * The prompt-driven LLM judges: they answer a free-form question about the
 * content, so by default they read the whole trace or thread, tool calls and
 * results included, rather than its first input and last output.
 * @see specs/evaluators/judges-read-tool-evidence.feature
 */
export const LLM_JUDGE_EVALUATOR_TYPES = [
  "langevals/llm_boolean",
  "langevals/llm_score",
  "langevals/llm_category",
] as const;

export const isLlmJudgeEvaluator = (evaluatorType: string): boolean =>
  (LLM_JUDGE_EVALUATOR_TYPES as readonly string[]).includes(evaluatorType);

/** A judge asked with a prompt of its own: the LLM judges, and the agent judge (ADR-293). */
export const isPromptJudgeEvaluator = (evaluatorType: string): boolean =>
  isLlmJudgeEvaluator(evaluatorType) || evaluatorType === AGENT_JUDGE_EVALUATOR_TYPE;

/** The definitions whose fields a check reads: an agent judge reads what an LLM judge does. */
export const findFieldDefinitions = (evaluatorType: string): EvaluatorDefinition[] =>
  findEvaluatorDefinitions(
    evaluatorType === AGENT_JUDGE_EVALUATOR_TYPE ? "langevals/llm_boolean" : evaluatorType,
  );

/** The engines no catalogue entry describes, by the name their cards carry. */
const ENGINE_TYPE_NAMES: Readonly<Record<string, string>> = {
  [QUERY_EVALUATOR_TYPE]: "Deterministic",
  [AGENT_JUDGE_EVALUATOR_TYPE]: "Agent judge",
};

/** What a person calls this evaluator type; a type nothing here knows keeps its id. */
export const evaluatorTypeNameOf = (evaluatorType: string): string =>
  findEvaluatorDefinitions(evaluatorType)[0]?.name ??
  ENGINE_TYPE_NAMES[evaluatorType] ??
  evaluatorType;

/** The checks the evaluator page writes from plain choices: Exact match and Text rules. */
export const PLAIN_CHECK_TYPES: ReadonlySet<string> = new Set([
  "langevals/exact_match",
  "langevals/basic",
]);

/** Whether a saved evaluator is edited on its own page, and not in the drawer. */
export function hasEvaluatorPage({ type, config }: { type?: string; config: unknown }): boolean {
  if (type === "code") return true;
  const evaluatorType = (config as { evaluatorType?: unknown } | null)?.evaluatorType;
  if (typeof evaluatorType !== "string") return false;
  if (isPromptJudgeEvaluator(evaluatorType)) return true;
  return evaluatorType === PII_DETECTION_EVALUATOR || PLAIN_CHECK_TYPES.has(evaluatorType);
}

/*
 * Retired evaluators: built-in ones no longer in the catalogue, each with the judge its id and
 * settings now mean (ADR-286). The upgrade's move writes that judge; a call by the old id runs it.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */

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

const RETIRED_EVALUATORS: Readonly<Record<string, RetiredEvaluator>> = {
  [LANGUAGE_DETECTION]: {
    definition: {
      name: "Language Detection",
      description: "Asks a model whether the output is in the right language.",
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
    verdict: { resultType: "pass_fail", failOn: [...LANGUAGE_DETECTION_FAIL_ON] },
    promptOf: languageDetectionPromptOf,
    templateName: "Replies in the right language",
  },
  ...RETIRED_RAGAS_EVALUATORS,
  ...LANGEVALS_RETIRED_EVALUATORS,
};

/** A judge as an evaluator stores it: its type, its settings and its engine. */
export type RetiredEvaluatorJudge = Readonly<{
  evaluatorType: string;
  settings: { model: string; prompt: string; categories?: RetiredEvaluatorCategory[] };
  engine: EvaluatorJudgeEngine;
}>;

/** What an evaluator id means today: the judge it was retired to, or itself. */
export type RetiredEvaluatorReading =
  | Readonly<{
      kind: "retired";
      prompt: string;
      /** The labels its question offers, on a category judge. */
      categories?: RetiredEvaluatorCategory[];
      /** The service without which the id judged nothing, and its judge does not either. */
      neededService?: RetiredEvaluatorService;
      /** The question asked of a model: a decision model, or any other as an LLM judge. */
      judgeOn: (judge: {
        model: string;
        kind: EvaluatorJudgeEngine["kind"];
      }) => RetiredEvaluatorJudge;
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
  const { verdict, neededService } = retired;
  const prompt = retired.promptOf(settings);
  const offered = retired.categoriesOf ? { categories: retired.categoriesOf(settings) } : {};
  return {
    kind: "retired",
    prompt,
    ...offered,
    ...(neededService ? { neededService } : {}),
    judgeOn: ({ model, kind }) => ({
      evaluatorType: retired.evaluatorType,
      settings: { model, prompt, ...offered },
      engine: { kind, ...verdict },
    }),
  };
}

/** Every id that was retired. */
export function retiredEvaluatorTypes(): string[] {
  return Object.keys(RETIRED_EVALUATORS);
}

export function isRetiredEvaluatorType(evaluatorType: string): boolean {
  return retiredRows(evaluatorType).length > 0;
}

/** Why no new evaluator may name this id: it was retired, or it is not in the catalogue. */
export function refusedEvaluatorTypeMessage(evaluatorType: string): string {
  const [retired] = retiredRows(evaluatorType);
  if (retired) {
    const instead = retired.templateName
      ? `Create one from the "${retired.templateName}" template instead.`
      : "Create an LLM judge with your own question instead.";
    return `${evaluatorType} is no longer an evaluator. ${instead}`;
  }
  return `Unknown evaluatorType "${evaluatorType}". Pick one of the types in this error's expected list and retry.`;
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
