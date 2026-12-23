/**
 * What a saved evaluation reads while its query selects no variable: the runtime then builds the
 * judge's input from the evaluation's own mappings, or its evaluator's defaults (ADR-274). Pure.
 * @see modules/monitor/specs/online-evaluation-editor-moved.feature
 */
import { effectiveEvaluatorMappings, type MappingState } from "@langwatch/dataset-contract";
import { AVAILABLE_EVALUATORS, isLlmJudgeEvaluator } from "@langwatch/evaluator-contract";

import type { EditOrigin } from "./online-evaluation-edit.ts";
import { judgeWriteOf, type JudgeDraft } from "./online-evaluation-judge.ts";

export type OwnInputs = Readonly<{
  evaluatorType: string;
  /** As stored; null reads the evaluator's defaults. */
  mappings: MappingState | null;
  /** The fields the judge reads and where each comes from, in words. */
  reads: readonly Readonly<{ field: string; source: string }>[];
  /** The names the judge can use: a saved code evaluator's own inputs, else the fields. */
  variables: readonly string[];
}>;

/**
 * The saved evaluation's own inputs, or undefined when the query feeds the judge: the stored or
 * the drafted query selects a variable, it runs in batches, or the engine reads the query alone.
 */
export function ownInputsOf({
  origin,
  judge,
  hasQueryVariables,
  level,
  isBatch,
  codeInputs,
}: {
  origin: EditOrigin | undefined;
  judge: JudgeDraft;
  hasQueryVariables: boolean;
  level: "trace" | "conversation";
  isBatch: boolean;
  /** The inputs the saved code evaluator declares; empty for another evaluator. */
  codeInputs: readonly string[];
}): OwnInputs | undefined {
  const plan = origin?.monitor.matchPlan;
  if (!origin || !plan || isBatch) return undefined;
  if (plan.variables.length > 0 || hasQueryVariables) return undefined;
  if (!origin.isJudgeReadOnly && (judge.engine === "query" || judge.engine === "topics")) {
    return undefined;
  }
  const evaluatorType = evaluatorTypeOf({ origin, judge });
  const mappings = (origin.monitor.mappings ?? null) as MappingState | null;
  const reads = readsOf({ evaluatorType, mappings, level });
  if (reads.length === 0) return undefined;
  const isSavedCode = judge.engine === "code" && codeInputs.length > 0;
  const variables = isSavedCode ? codeInputs : reads.map(({ field }) => field);
  return { evaluatorType, mappings, reads, variables };
}

/** Each mapped field the evaluator takes, over the mappings a run of it would use. */
function readsOf({
  evaluatorType,
  mappings,
  level,
}: {
  evaluatorType: string;
  mappings: MappingState | null;
  level: "trace" | "conversation";
}): OwnInputs["reads"] {
  const evaluator = AVAILABLE_EVALUATORS[evaluatorType];
  const effective = effectiveEvaluatorMappings({
    mappings,
    level: level === "conversation" ? "thread" : "trace",
    isBuiltIn: evaluator !== undefined,
    readsWholeTrace: isLlmJudgeEvaluator(evaluatorType),
  });
  const known = evaluator && [...evaluator.requiredFields, ...evaluator.optionalFields];
  return Object.entries(effective.mapping).flatMap(([field, mapping]) =>
    !mapping.source || (known && !known.includes(field))
      ? []
      : [{ field, source: sourceWordsOf(mapping) }],
  );
}

/** The evaluator the draft runs, or the saved one where the editor cannot write it. */
function evaluatorTypeOf({ origin, judge }: { origin: EditOrigin; judge: JudgeDraft }): string {
  const { base, evaluatorId, monitor } = origin;
  if (!origin.isJudgeReadOnly) {
    return judgeWriteOf({ judge, variables: [], base, evaluatorId }).evaluatorType;
  }
  const saved = base.type === "evaluator" ? base.config.evaluatorType : undefined;
  return typeof saved === "string" ? saved : monitor.checkType;
}

const SOURCE_WORDS: Readonly<Record<string, string>> = {
  formatted_trace: "the whole trace",
  formatted_traces: "the whole conversation",
  traces: "the conversation's traces",
  input: "the trace's input",
  output: "the trace's output",
  contexts: "the trace's contexts",
  spans: "the trace's spans",
};

function sourceWordsOf(mapping: MappingState["mapping"][string]): string {
  const words = SOURCE_WORDS[mapping.source] ?? mapping.source.replaceAll(/[_.]/g, " ");
  const path = [mapping.key, mapping.subkey].filter(Boolean).join(".");
  const fields = mapping.selectedFields?.length ? ` (${mapping.selectedFields.join(", ")})` : "";
  return `${words}${path ? ` ${path}` : ""}${fields}`;
}
