/**
 * The names an evaluator reads from the query of the online evaluation running it, and the
 * checkType that evaluation is saved with. A run missing one is an error (QueryVariableMissing).
 * @see modules/monitor/specs/online-evaluation-query-api.feature
 */
import { onlineEvaluationEstimateAsksOf } from "@langwatch/evaluation-contract";
import {
  evaluatorTypeAliasOfVersion,
  type EvaluatorWithFields,
  judgeTextOf,
  optionalPromptVariablesOf,
  PII_DETECTION_EVALUATOR,
  promptVariablesOf,
  readEvaluatorEngine,
} from "@langwatch/evaluator-contract";
import { isInstantEvalJudgedModelId } from "@langwatch/model-provider-contract";
import type { MonitorEvaluatorReads } from "@langwatch/monitor-contract";

/** An LLM judge is also given the trace's own system instructions, whatever the query selects. */
const SYSTEM_INSTRUCTIONS_VARIABLE = "system_instructions";

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? { ...value } : {};

/** What a judge naming no variable reads: any one of these the query selects. */
const JUDGE_CONTENT_VARIABLES = ["input", "output", "contexts"];

/** A judge's settings: the nested ones when it has any, else the older top-level fields. */
function judgeSettingsOf(config: unknown): Record<string, unknown> {
  const fields = recordOf(config);
  const nested = recordOf(fields.settings);
  return Object.keys(nested).length > 0 ? nested : fields;
}

function judgeOf(config: unknown): { model?: string; prompt?: string } {
  const settings = judgeSettingsOf(config);
  return {
    ...(typeof settings.model === "string" ? { model: settings.model } : {}),
    ...(typeof settings.prompt === "string" ? { prompt: settings.prompt } : {}),
  };
}

type EvaluatorVersion = Pick<
  EvaluatorWithFields,
  "id" | "type" | "config" | "workflowId" | "fields"
> & { engine?: unknown };

/** The required inputs, or any one of the optional ones where it requires none. */
function declaredReadsOf(fields: EvaluatorVersion["fields"]): {
  variables: string[];
  needsAll: boolean;
} {
  const required = fields.filter((field) => !field.optional);
  const read = required.length > 0 ? required : fields;
  return {
    variables: read.map((field) => field.identifier),
    needsAll: required.length > 0 || fields.length === 0,
  };
}

export function monitorEvaluatorReadsOf(
  evaluator: EvaluatorVersion,
): Omit<MonitorEvaluatorReads, "missingVariables"> {
  const alias = evaluatorTypeAliasOfVersion({ ...evaluator, evaluatorId: evaluator.id });
  const checkType = alias.kind === "alias" ? alias.evaluatorType : evaluator.type;
  const reading = readEvaluatorEngine({
    ...evaluator,
    isDecisionModel: isInstantEvalJudgedModelId,
  });
  const declared = { checkType, ...declaredReadsOf(evaluator.fields) };
  if (reading.kind !== "engine") return { ...declared, engine: { kind: "specialised" } };

  const { engine } = reading;
  switch (engine.kind) {
    case "llm_judge":
    case "decision": {
      const judge = judgeOf(evaluator.config);
      const prompt =
        engine.kind === "llm_judge"
          ? judgeTextOf(judgeSettingsOf(evaluator.config))
          : (judge.prompt ?? "");
      const named = promptVariablesOf(prompt);
      const optional = optionalPromptVariablesOf(prompt);
      const required = named.filter((name) => !optional.includes(name));
      const isFromQuery = (name: string) =>
        engine.kind === "decision" || name !== SYSTEM_INSTRUCTIONS_VARIABLE;
      const questions =
        engine.kind === "decision"
          ? onlineEvaluationEstimateAsksOf({ engine, settings: judgeSettingsOf(evaluator.config) })
          : {};
      return {
        checkType,
        // Names a condition can do without are not needed: one of them, or the content, will do.
        ...(required.length > 0
          ? { variables: required.filter(isFromQuery), needsAll: true }
          : {
              variables: [...new Set([...JUDGE_CONTENT_VARIABLES, ...named.filter(isFromQuery)])],
              needsAll: false,
            }),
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
