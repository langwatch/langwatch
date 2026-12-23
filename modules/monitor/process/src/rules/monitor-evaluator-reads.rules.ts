/**
 * The names an evaluator reads from the query of the online evaluation running it, and the
 * checkType that evaluation is saved with. A run missing one is an error (QueryVariableMissing).
 * @see modules/monitor/specs/online-evaluation-query-api.feature
 */
import {
  evaluatorTypeAliasOfVersion,
  type EvaluatorWithFields,
  PII_DETECTION_EVALUATOR,
  promptVariablesOf,
  readEvaluatorEngine,
} from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import type { MonitorEvaluatorReads } from "@langwatch/monitor-contract";

/** An LLM judge is also given the trace's own system instructions, whatever the query selects. */
const SYSTEM_INSTRUCTIONS_VARIABLE = "system_instructions";

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? { ...value } : {};

/** A judge's settings: the nested ones win, else the older top-level fields. */
function judgeOf(config: unknown): { model?: string; prompt?: string } {
  const fields = recordOf(config);
  const settings = { ...fields, ...recordOf(fields.settings) };
  return {
    ...(typeof settings.model === "string" ? { model: settings.model } : {}),
    ...(typeof settings.prompt === "string" ? { prompt: settings.prompt } : {}),
  };
}

type EvaluatorVersion = Pick<
  EvaluatorWithFields,
  "id" | "type" | "config" | "workflowId" | "fields"
> & { engine?: unknown };

export function monitorEvaluatorReadsOf(
  evaluator: EvaluatorVersion,
): Omit<MonitorEvaluatorReads, "missingVariables"> {
  const alias = evaluatorTypeAliasOfVersion({ ...evaluator, evaluatorId: evaluator.id });
  const checkType = alias.kind === "alias" ? alias.evaluatorType : evaluator.type;
  const reading = readEvaluatorEngine({ ...evaluator, isDecisionModel: isDecisionModelId });
  const required = evaluator.fields.flatMap((field) => (field.optional ? [] : field.identifier));
  const declared = { checkType, variables: required, needsAll: true };
  if (reading.kind !== "engine") return { ...declared, engine: { kind: "specialised" } };

  const { engine } = reading;
  switch (engine.kind) {
    case "llm_judge":
    case "decision": {
      const judge = judgeOf(evaluator.config);
      const variables = promptVariablesOf(judge.prompt ?? "").filter(
        (name) => engine.kind === "decision" || name !== SYSTEM_INSTRUCTIONS_VARIABLE,
      );
      const questions =
        engine.kind === "decision" ? { questions: 1 + (engine.questions?.length ?? 0) } : {};
      return {
        checkType,
        variables,
        needsAll: true,
        engine: { kind: engine.kind, ...judge, ...questions },
      };
    }
    case "query":
      return { checkType, variables: [engine.column], needsAll: true, engine: { kind: "query" } };
    case "specialised":
      if (engine.evaluatorType !== PII_DETECTION_EVALUATOR) {
        return { ...declared, engine: { kind: "specialised" } };
      }
      return {
        checkType,
        variables: ["input", "output"],
        needsAll: false,
        engine: { kind: "pii" },
      };
    case "code":
    case "agent":
      return { ...declared, engine: { kind: engine.kind } };
  }
}
