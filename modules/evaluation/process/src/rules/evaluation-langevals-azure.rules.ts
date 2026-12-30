/**
 * Which checks on an Azure model langevals still answers (ADR-292): every type of its own that
 * asks a model. An LLM judge goes there only when it asks nothing langevals does not know.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import {
  type EvaluatorEngine,
  isJudgeEngine,
  isLlmJudgeEvaluator,
  judgeTextOf,
  pickJudgeOptions,
  promptVariablesOf,
} from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";

import type { JudgeTraceMedia } from "./evaluation-judge-media-scan.rules.ts";
import { findLlmJudgeMessages } from "./evaluation-llm-judge.rules.ts";

type Settings = Readonly<Record<string, unknown>>;

/** What decides whether langevals can answer a check. */
export type LangevalsAzureCheck = Readonly<{
  evaluatorType: string;
  settings?: Settings | null | undefined;
  engine?: EvaluatorEngine | null | undefined;
  /** The files of the trace's input and output, which its captured text leaves out. */
  traceMedia?: JudgeTraceMedia | undefined;
}>;

const COMPARISON = "langevals/select_best_compare";
/** The other types of langevals that ask the model their settings name; RAGAS ones do too. */
const ASKING_TYPES: ReadonlySet<string> = new Set([
  COMPARISON,
  "langevals/pairwise_compare",
  "langevals/competitor_llm",
  "langevals/competitor_llm_function_call",
  "langevals/llm_answer_match",
  "langevals/off_topic",
  "langevals/query_resolution",
  "langevals/sentiment",
]);

/** The fields a judge fills in its prompt and langevals does not read. */
const UNREAD_FIELDS: ReadonlySet<string> = new Set(["conversation", "expected_output"]);

/** Whether the settings hold one prompt: a single message that repeats it adds nothing. */
function isPromptOnly(settings: Settings): boolean {
  const messages = findLlmJudgeMessages(settings.messages);
  return messages.every(({ content }) => messages.length === 1 && content === settings.prompt);
}

/** Whether an LLM judge holds no example, file, message or condition: langevals knows none. */
function isPlainJudge({ settings, engine, traceMedia = {} }: LangevalsAzureCheck): boolean {
  if (engine && isJudgeEngine(engine) && engine.examples?.length) return false;
  const { input, output } = traceMedia;
  if ([input, output].some((side) => side?.files.length)) return false;
  const saved = settings ?? {};
  const prompt = judgeTextOf(saved);
  const named = promptVariablesOf(prompt);
  if (named.some((name) => UNREAD_FIELDS.has(name))) return false;
  return isPromptOnly(saved) && !prompt.includes("{%");
}

/** Whether the check's model is on Azure and langevals can answer it as it did before. */
export function isLangevalsAzureCheck(check: LangevalsAzureCheck): boolean {
  const { evaluatorType, settings } = check;
  const model = settings?.model;
  if (!settings || typeof model !== "string" || !model.startsWith("azure/")) return false;
  // langevals has no call for a decision model.
  if (isDecisionModelId(model)) return false;
  if (Object.keys(pickJudgeOptions(settings)).length > 0) return false;
  if (isLlmJudgeEvaluator(evaluatorType)) return isPlainJudge(check);
  return evaluatorType.startsWith("ragas/") || ASKING_TYPES.has(evaluatorType);
}

/** The settings langevals is sent: it knows no messages, and only its own comparison prompt. */
export function langevalsSettingsOf({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: Settings | undefined;
}): Record<string, unknown> {
  const { messages: _messages, prompt, ...rest } = settings ?? {};
  // The two slots of the older pairwise comparison, which this one would send unfilled.
  const isUnfilled =
    evaluatorType === COMPARISON &&
    typeof prompt === "string" &&
    prompt.includes("{candidate_a_output}") &&
    !prompt.includes("{candidates}");
  return prompt === undefined || isUnfilled ? rest : { ...rest, prompt };
}
