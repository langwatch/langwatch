/**
 * What a judge is asked on one run: its prompt with every condition settled on the run's own
 * values, and the content without a field that only a side left out names.
 * @see modules/evaluation/specs/judge-prompt-conditions.feature
 */
import { isLlmJudgeEvaluator, promptVariablesOf } from "@langwatch/evaluator-contract";

import type { JudgeTraceMedia } from "./evaluation-judge-media-scan.rules.ts";
import { settledJudgePromptOf } from "./judge-prompt-conditions.rules.ts";

const CONTENT_FIELDS: ReadonlySet<string> = new Set(["input", "output", "contexts"]);

type JudgeRun = Readonly<{
  evaluatorType: string;
  settings?: Record<string, unknown> | undefined;
  data: { data: Record<string, unknown> };
  /** The files of the trace's input and output, which its captured text leaves out. */
  traceMedia?: JudgeTraceMedia | undefined;
}>;

/** The run as its judge reads it; another evaluator's run, or one with no condition, as it is. */
export function settledRunOf<Run extends JudgeRun>(run: Run): Run {
  const { evaluatorType, settings, data, traceMedia } = run;
  const saved = settings?.prompt;
  if (!isLlmJudgeEvaluator(evaluatorType) || typeof saved !== "string") return run;
  const prompt = settledJudgePromptOf({ prompt: saved, data: data.data, traceMedia });
  if (prompt === saved) return run;
  const read = new Set(promptVariablesOf(prompt));
  const leftOut = new Set(
    promptVariablesOf(saved).filter((name) => CONTENT_FIELDS.has(name) && !read.has(name)),
  );
  const kept = Object.entries(data.data).filter(([name]) => !leftOut.has(name));
  return {
    ...run,
    settings: { ...settings, prompt },
    data: { ...data, data: Object.fromEntries(kept) },
  };
}
