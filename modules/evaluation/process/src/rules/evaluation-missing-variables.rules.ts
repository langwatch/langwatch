/**
 * A judge naming a variable its query does not select would answer over blank text, so the run
 * is an error naming it. Read only on runs that take their variables from a query. Pure.
 * @see modules/evaluation/specs/online-evaluation-missing-variables.feature
 */
import {
  type EvaluatorEngine,
  PII_DETECTION_EVALUATOR,
  requiredPromptVariablesOf,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { MonitorMatchPlan } from "@langwatch/monitor-contract";

import { TRACE_SYSTEM_INSTRUCTIONS_VARIABLE } from "./evaluation-prompt-cache.rules.ts";

const PII_FIELDS = ["input", "output"] as const;

/**
 * The names a matched run can read. A run that carries its variables reads those alone, since the
 * query may have changed after it was queued; a run matched as it arrives reads the plan's. None
 * when the evaluator's own mappings build the data.
 */
export function selectedVariablesOf({
  match,
  plan,
}: {
  match: Readonly<{ mappings: unknown; variables?: Readonly<Record<string, unknown>> | null }>;
  plan: Pick<MonitorMatchPlan, "variables"> | null | undefined;
}): { selectedVariables?: readonly string[] } {
  if (match.variables) return { selectedVariables: Object.keys(match.variables) };
  if (!match.mappings) return {};
  return { selectedVariables: (plan?.variables ?? []).map((variable) => variable.name) };
}

/** Whether the query gives the judge every variable it reads, or the error its run records. */
export type JudgeVariablesCheck =
  | Readonly<{ kind: "readable" }>
  | Readonly<{ kind: "missing"; error: SingleEvaluationResult }>;

const READABLE: JudgeVariablesCheck = { kind: "readable" };

function missingError(details: string): JudgeVariablesCheck {
  return {
    kind: "missing",
    error: { status: "error", error_type: "QueryVariableMissing", details, traceback: [] },
  };
}

/** A run without selected variables is always readable: its own mappings build the data. */
export function judgeVariablesCheckOf({
  engine,
  settings,
  selectedVariables,
}: {
  engine: EvaluatorEngine | null | undefined;
  settings: Record<string, unknown> | null | undefined;
  selectedVariables: readonly string[] | undefined;
}): JudgeVariablesCheck {
  if (!engine || !selectedVariables) return READABLE;
  if (engine.kind === "specialised" && engine.evaluatorType === PII_DETECTION_EVALUATOR) {
    if (PII_FIELDS.some((field) => selectedVariables.includes(field))) return READABLE;
    return missingError(
      "PII detection reads input or output, and the query selects neither. Add input or output in What to evaluate.",
    );
  }
  if (engine.kind !== "llm_judge" && engine.kind !== "agent" && engine.kind !== "decision") {
    return READABLE;
  }
  const readable = new Set(selectedVariables);
  // A language model also gets the trace's own system instructions, whatever the query selects.
  if (engine.kind !== "decision") readable.add(TRACE_SYSTEM_INSTRUCTIONS_VARIABLE);
  const prompt = typeof settings?.prompt === "string" ? settings.prompt : "";
  const isGiven = (name: string) => readable.has(name);
  const missing = requiredPromptVariablesOf({ prompt, isGiven }).filter((name) => !isGiven(name));
  if (missing.length === 0) return READABLE;
  const names = missing.map((name) => `{{${name}}}`).join(", ");
  const it = missing.length === 1 ? "it" : "them";
  return missingError(
    `The prompt reads ${names}, which the query does not select. Add ${it} in What to evaluate.`,
  );
}
