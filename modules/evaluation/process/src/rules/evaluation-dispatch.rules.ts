import { migrateLegacyMappings, type MappingState } from "@langwatch/dataset-contract";
import { isCodeEvaluatorCheckType } from "@langwatch/evaluator-contract";

/** Code, workflow and custom evaluators take the variables they declare, not built-in fields. */
export const isPassThroughEvaluatorType = (evaluatorType: string): boolean =>
  evaluatorType.startsWith("custom/") ||
  evaluatorType === "workflow" ||
  isCodeEvaluatorCheckType(evaluatorType);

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
 * Removes a legacy pairwise `prompt` that select_best_compare cannot render:
 * the N-way judge substitutes only `{candidates}`, `{input}` and `{golden}`.
 */
export const stripIncompatiblePairwisePrompt = (
  settings: Record<string, unknown>,
): { settings: Record<string, unknown>; droppedPrompt: boolean } => {
  if (typeof settings.prompt === "string" && !settings.prompt.includes("{candidates}")) {
    const { prompt: _incompatible, ...rest } = settings;

    return { settings: rest, droppedPrompt: true };
  }

  return { settings, droppedPrompt: false };
};
