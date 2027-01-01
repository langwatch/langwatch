/**
 * What a saved evaluation reads while its query selects no variable: the runtime then builds the
 * judge's input from the evaluation's own mappings, or its evaluator's defaults (ADR-274). Pure.
 * @see modules/monitor/specs/online-evaluation-editor-moved.feature
 */
import {
  effectiveEvaluatorMappings,
  hasMappingEntries,
  type MappingState,
} from "@langwatch/dataset-contract";
import {
  findEvaluatorDefinitions,
  isLlmJudgeEvaluator,
  judgeTextOf,
  optionalPromptVariablesOf,
  promptVariablesOf,
} from "@langwatch/evaluator-contract";
import {
  exactCheckReadsOf,
  isExactCheck,
  type JudgeDraft,
  judgePromptText,
  judgeRunOf,
  judgeWriteOf,
  savedRunTypeOf,
} from "@langwatch/monitor-contract/draft";

import type { EditOrigin } from "./online-evaluation-edit.ts";

export type OwnInputs = Readonly<{
  evaluatorType: string;
  /** As stored; null reads the evaluator's defaults. */
  mappings: MappingState | null;
  /** The judge's settings that size how much of a trace it reads: its model and max_tokens. */
  settings: Readonly<Record<string, unknown>>;
  /** The saved evaluator, while its judge asks the question the upgrade wrote. */
  movedEvaluatorId?: string | undefined;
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
  if (!origin?.hasOwnInputs || isBatch || hasQueryVariables) return undefined;
  if (judge.engine === "query" || judge.engine === "topics") return undefined;
  const { evaluatorType, settings, question } = evaluatorOf({ origin, judge });
  const isAsMoved =
    origin.monitor.asksMovedQuestion === true &&
    question === evaluatorOf({ origin, judge: origin.judge }).question;
  const mappings = (origin.monitor.mappings ?? null) as MappingState | null;
  const reads = readsOf({ evaluatorType, mappings, level, isAsMoved });
  if (reads.length === 0) return undefined;
  const isSavedCode = judge.engine === "code" && codeInputs.length > 0;
  const variables = isSavedCode ? codeInputs : reads.map(({ field }) => field);
  const shown = isSavedCode ? reads.filter(({ field }) => codeInputs.includes(field)) : reads;
  // The prompt goes along only here: it says which judge reads the plain input.
  const moved = isAsMoved
    ? { movedEvaluatorId: origin.evaluatorId, settings: { ...settings, prompt: question } }
    : {};
  return { evaluatorType, mappings, settings, reads: shown, variables, ...moved };
}

/**
 * The own inputs a run may leave out, as a backtest does for a field the dataset has no column
 * for: all but the ones the judge's prompt or check cannot do without. Code is called
 * with every input it declares.
 */
export function optionalInputsOf({
  ownInputs,
  judge: draft,
}: {
  ownInputs: OwnInputs | undefined;
  judge: JudgeDraft;
}): string[] {
  const judge = judgeRunOf(draft);
  if (!ownInputs || judge.engine === "code") return [];
  const { named, optional } = namedInputsOf(judge);
  return ownInputs.variables.filter((name) => !named.includes(name) || optional.includes(name));
}

/** The inputs a judge names, in its prompt or in the check it runs, and those a prompt can miss. */
function namedInputsOf(judge: JudgeDraft): {
  named: readonly string[];
  optional: readonly string[];
} {
  if (isExactCheck(judge.engine)) {
    return { named: exactCheckReadsOf({ check: judge.engine, checks: judge.exact }), optional: [] };
  }
  const isPrompted = judge.engine === "llm_judge" || judge.engine === "decision";
  const prompt = isPrompted ? judgePromptText(judge) : "";
  return { named: promptVariablesOf(prompt), optional: optionalPromptVariablesOf(prompt) };
}

/** Each mapped field the evaluator takes, over the mappings a run of it would use. */
function readsOf({
  evaluatorType,
  mappings,
  level,
  isAsMoved,
}: {
  evaluatorType: string;
  mappings: MappingState | null;
  level: "trace" | "conversation";
  /** A judge the upgrade wrote reads the plain input, as its check did. */
  isAsMoved: boolean;
}): OwnInputs["reads"] {
  const [evaluator] = findEvaluatorDefinitions(evaluatorType);
  const effective = effectiveEvaluatorMappings({
    mappings,
    level: level === "conversation" ? "thread" : "trace",
    isBuiltIn: evaluator !== undefined,
    readsWholeTrace: isLlmJudgeEvaluator(evaluatorType) && !isAsMoved,
  });
  // A judge's prompt reads every field its saved mapping fills, such as a conversation.
  const readsAnyMapped = isLlmJudgeEvaluator(evaluatorType) && hasMappingEntries(mappings);
  const known = evaluator && [...evaluator.requiredFields, ...evaluator.optionalFields];
  return Object.entries(effective.mapping).flatMap(([field, mapping]) =>
    !mapping.source || (!readsAnyMapped && known && !known.includes(field))
      ? []
      : [{ field, source: sourceWordsOf(mapping) }],
  );
}

/** The evaluator the draft runs: the one it writes, or the saved one it points at. */
function evaluatorOf({
  origin,
  judge,
}: {
  origin: EditOrigin;
  judge: JudgeDraft;
}): Pick<OwnInputs, "evaluatorType" | "settings"> & { question: string } {
  const { base, evaluatorId, monitor } = origin;
  const write = judgeWriteOf({ judge, variables: [], base, evaluatorId });
  const settings = readSizeOf(write.settings);
  const question = judgeTextOf(write.settings);
  if (judge.engine !== "specialised") {
    return { evaluatorType: write.evaluatorType, settings, question };
  }
  const { saved } = judge;
  const configured = saved?.type === "evaluator" ? write.config.evaluatorType : undefined;
  if (typeof configured === "string") return { evaluatorType: configured, settings, question };
  const isOwn = !saved || saved.id === evaluatorId;
  return { evaluatorType: isOwn ? monitor.checkType : savedRunTypeOf(saved), settings, question };
}

/** Only these two: the prompt changes with every key press and sizes nothing. */
const READ_SIZE_SETTINGS: ReadonlySet<string> = new Set(["model", "max_tokens"]);

function readSizeOf(settings: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(settings ?? {}).filter(([key]) => READ_SIZE_SETTINGS.has(key)),
  );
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
