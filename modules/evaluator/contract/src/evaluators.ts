import type { Named } from "@langwatch/module";
/**
 * The evaluator catalogue a host renders and validates against: the types of
 * evaluators.catalogue.ts, plus the native ones of evaluators.native.ts.
 */
import { z } from "zod";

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

const evaluatorsSchemaDefinition = z.object({
  ...catalogueEvaluatorsSchema.shape,
  ...nativeEvaluatorsSchemaShape,
});
export interface EvaluatorsSchema extends Named<typeof evaluatorsSchemaDefinition> {}
export const evaluatorsSchema: EvaluatorsSchema = evaluatorsSchemaDefinition;
export type Evaluators = z.infer<typeof evaluatorsSchema>;
export type EvaluatorTypes = keyof Evaluators;
export type { EvaluatorDefinition, EvaluatorCategory };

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

/** The installed catalogue definition for a check type: one, or none when the type is unknown. */
export const findEvaluatorDefinitions = (evaluatorType: string): EvaluatorDefinition[] => {
  const definitions: Readonly<Record<string, EvaluatorDefinition>> = AVAILABLE_EVALUATORS;
  const definition = definitions[evaluatorType];

  return definition ? [definition] : [];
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

/** Whether a saved evaluator is edited on its own page: an LLM judge, code or PII detection. */
export function hasEvaluatorPage({ type, config }: { type?: string; config: unknown }): boolean {
  if (type === "code") return true;
  const evaluatorType = (config as { evaluatorType?: unknown } | null)?.evaluatorType;
  if (typeof evaluatorType !== "string") return false;
  return isLlmJudgeEvaluator(evaluatorType) || evaluatorType === PII_DETECTION_EVALUATOR;
}
