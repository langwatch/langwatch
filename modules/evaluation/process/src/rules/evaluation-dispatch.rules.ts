import { migrateLegacyMappings, type MappingState } from "@langwatch/dataset-contract";
import {
  getEvaluatorDataForParams,
  passesEvaluatorDataThrough,
  type EvaluationDispatchData,
} from "@langwatch/evaluation-contract";
import {
  AVAILABLE_EVALUATORS,
  getEvaluatorDefaultSettings,
  isLlmJudgeEvaluator,
} from "@langwatch/evaluator-contract";

import { judgedValuesOf } from "./evaluation-empty-field.rules.ts";

/** What the evaluator dispatch is handed, in the engine's own terms. */
export type DataForEvaluation =
  | {
      type: "default";
      data: Record<string, unknown>;
      placeholders?: Record<string, unknown>;
      /** The fields a judge's prompt names that the online evaluation maps to nothing. */
      unmapped?: readonly string[];
      /** The fields it names that are mapped and that the trace gives no value for. */
      empty?: readonly string[];
      /** The text `null` in the data is what the trace says, not a source without a value. */
      isNullText?: true;
    }
  | { type: "custom"; data: Record<string, unknown> };

/** A stored mapping in its current shape; a legacy `{ field: "trace.input" }` one is migrated. */
export function canonicalMappingsOf(mappings: object): MappingState {
  if (isPlainRecord((mappings as { mapping?: unknown }).mapping)) return mappings as MappingState;

  return migrateLegacyMappings(
    Object.fromEntries(
      Object.entries(mappings).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
  );
}

/** Text fields the shared conversion reads as absent when empty; a statement's `""` is a value. */
const EMPTY_STRING_FIELDS = ["input", "output", "expected_output"] as const;

const LIST_FIELDS = ["contexts", "expected_contexts"] as const;

/** A list a statement selected, as JSON text too, item by item; any other value as its text. */
function selectedListOf(selected: unknown): unknown {
  if (typeof selected === "number" || typeof selected === "boolean") return String(selected);
  const list = typeof selected === "string" ? parsedListOf(selected) : selected;
  if (!Array.isArray(list)) return selected;
  return list
    .filter((item) => item !== null)
    .map((item) => (typeof item === "number" || typeof item === "boolean" ? String(item) : item));
}

function parsedListOf(text: string): unknown {
  if (!text.trimStart().startsWith("[")) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The lists as a mapped check holds them: a judge reads each item, not the JSON text. */
function selectedListsIn(variables: Record<string, unknown>): Record<string, unknown> {
  const given = LIST_FIELDS.filter((field) => (variables[field] ?? null) !== null);
  return Object.fromEntries(given.map((field) => [field, variables[field]]));
}

function withListsRead(selected: Record<string, unknown>): Record<string, unknown> {
  const lists = LIST_FIELDS.filter((field) => field in selected);
  return {
    ...selected,
    ...Object.fromEntries(lists.map((field) => [field, selectedListOf(selected[field])])),
  };
}

/**
 * What an evaluator reads from the variables a statement selected, alike in Test it and the live
 * run (ADR-246 section 6): a selected empty string stays one.
 */
export function evaluatorDataOfVariables({
  evaluatorType,
  variables: selected,
}: {
  evaluatorType: string;
  variables: Record<string, unknown>;
}): EvaluationDispatchData {
  const variables = passesEvaluatorDataThrough(evaluatorType) ? selected : withListsRead(selected);
  // A conversation-level statement selects the conversation as one transcript (ADR-260).
  const { conversation, ...rest } = variables;
  const transcript = typeof conversation === "string" ? { conversation } : undefined;
  const built = getEvaluatorDataForParams(evaluatorType, transcript ? rest : variables);
  if (built.type !== "default") return built;
  const empty = EMPTY_STRING_FIELDS.filter((field) => variables[field] === "");
  return {
    ...built,
    data: {
      ...built.data,
      ...Object.fromEntries(empty.map((field) => [field, ""])),
      ...selectedListsIn(variables),
      ...transcript,
    },
  };
}

/**
 * What Test it and a backtest judge a statement's variables as. Both run only with the new editor
 * on, so a judge reads the word `null` as the live run reads it there.
 */
export function draftDataOfVariables(
  input: Parameters<typeof evaluatorDataOfVariables>[0],
): DataForEvaluation {
  const built = evaluatorDataOfVariables(input);
  if (built.type !== "default" || !isLlmJudgeEvaluator(input.evaluatorType)) return built;
  return { ...built, ...judgedValuesOf({ data: built.data }) };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Translates a legacy 2-slot pairwise payload (`candidate_a_id` /
 * `candidate_a_output` / ... `candidate_b_*`) into the N-way `candidates` shape
 * `langevals/select_best_compare` expects.
 */
export const translateLegacyPairwisePayload = (
  data: Record<string, unknown>,
): Record<string, unknown> => {
  const {
    candidate_a_id,
    candidate_a_output,
    candidate_a_cost,
    candidate_a_duration,
    candidate_b_id,
    candidate_b_output,
    candidate_b_cost,
    candidate_b_duration,
    ...rest
  } = data;

  const candidates = [
    candidate_a_id !== undefined
      ? {
          id: candidate_a_id,
          output: candidate_a_output,
          cost: candidate_a_cost,
          duration: candidate_a_duration,
        }
      : undefined,
    candidate_b_id !== undefined
      ? {
          id: candidate_b_id,
          output: candidate_b_output,
          cost: candidate_b_cost,
          duration: candidate_b_duration,
        }
      : undefined,
  ].filter((candidate) => candidate !== undefined);

  return { ...rest, candidates };
};

/**
 * A pairwise evaluator's settings as `select_best_compare` reads them: unless they say otherwise
 * a reference answer is used and the two candidates keep their order, the second check follows
 * `swap_and_confirm`, and a prompt somebody wrote is kept with both candidates in its places.
 */
export const translateLegacyPairwiseSettings = ({
  swap_and_confirm,
  prompt,
  ...settings
}: Record<string, unknown>): Record<string, unknown> => ({
  has_golden_answer: true,
  randomize_order: false,
  ...(swap_and_confirm === undefined ? {} : { swap_and_reconcile: swap_and_confirm }),
  ...settings,
  ...(typeof prompt === "string" && isPairwisePromptWritten(prompt)
    ? { prompt: showsCandidates(prompt) ? prompt : `${prompt}\n\n{candidates}` }
    : {}),
});

const DEFAULT_PAIRWISE_PROMPT = String(
  getEvaluatorDefaultSettings(AVAILABLE_EVALUATORS["langevals/pairwise_compare"])["prompt"],
);

const isPairwisePromptWritten = (prompt: string): boolean =>
  prompt.trim() !== "" && prompt.trim() !== DEFAULT_PAIRWISE_PROMPT.trim();

const showsCandidates = (prompt: string): boolean =>
  prompt.includes("{candidates}") ||
  (prompt.includes("{candidate_a_output}") && prompt.includes("{candidate_b_output}"));
