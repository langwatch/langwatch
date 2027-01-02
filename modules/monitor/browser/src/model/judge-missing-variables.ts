/** The variables a judge reads and its query does not select, which one press can add. Pure. */
import {
  type EditorLevel,
  exactCheckReadsOf,
  isExactCheck,
  type JudgeDraft,
  PII_VARIABLES,
  requiredCodeParametersOf,
  defaultPartsFor,
  type SavedEvaluator,
} from "@langwatch/monitor-contract/draft";

/** What a saved evaluator still needs: its required fields, or all of them when it gets none. */
function savedReadsOf({
  saved,
  variables,
}: {
  saved: SavedEvaluator;
  variables: readonly string[];
}): string[] {
  const fields = saved.fields ?? [];
  const required = fields.filter(({ optional }) => !optional);
  const isGivenAny = fields.some(({ identifier }) => variables.includes(identifier));
  const needed = required.length === 0 && !isGivenAny ? fields : required;
  return needed.map(({ identifier }) => identifier);
}

function readsOf({
  judge,
  variables,
  level,
}: {
  judge: JudgeDraft;
  variables: readonly string[];
  level: EditorLevel;
}): readonly string[] {
  const { engine } = judge;
  if (isExactCheck(engine)) return exactCheckReadsOf({ check: engine, checks: judge.exact });
  if (engine === "pii") {
    return PII_VARIABLES.some((name) => variables.includes(name)) ? [] : PII_VARIABLES;
  }
  if (engine === "specialised") {
    return judge.saved ? savedReadsOf({ saved: judge.saved, variables }) : [];
  }
  if (variables.length === 0) return defaultPartsFor(level).variables.map(({ name }) => name);
  return engine === "code" && judge.ownCode ? requiredCodeParametersOf(judge.code) : [];
}

export function missingVariablesOf(input: {
  judge: JudgeDraft;
  variables: readonly string[];
  level: EditorLevel;
}): string[] {
  return readsOf(input).filter((name) => !input.variables.includes(name));
}
