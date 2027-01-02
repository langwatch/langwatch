/**
 * What the judge is given: the query's variables, or the evaluation's own inputs while the query
 * selects none, then those of the evaluation it follows. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { promptVariablesOf } from "@langwatch/evaluator-contract";
import {
  codeInputsOf,
  type EditorLevel,
  type JudgeDraft,
  judgePromptText,
  type NamedExpression,
  type QueryParts,
  type QuerySelection,
} from "@langwatch/monitor-contract/draft";

import type { EditOrigin } from "./online-evaluation-edit.ts";
import { ownInputsOf, type OwnInputs } from "./online-evaluation-own-inputs.ts";
import { upstreamVariablesOf } from "./online-evaluation-upstream.ts";

/** What the server read in a query. */
export type QueryReading = Readonly<{
  parts: QueryParts;
  /** The evaluations it runs after. */
  runsAfter: readonly string[];
  /** What one judged item is. */
  level: EditorLevel;
  /** The view the query reads: the level its variables belong to. */
  variablesLevel: EditorLevel;
  /** Whether `parts` are the query's own; false while a saved one waits for its first parse. */
  isRead: boolean;
  isBatch: boolean;
}>;

export type GivenToJudge = Readonly<{
  ownInputs: OwnInputs | undefined;
  given: NamedExpression[];
  variables: string[];
  /** What the judge's text is shown over once the query was read. */
  selection: QuerySelection;
}>;

/** Each variable the judge is given, once. */
function givenVariablesOf({
  reading,
  ownInputs,
}: {
  reading: QueryReading;
  ownInputs: OwnInputs | undefined;
}): NamedExpression[] {
  const named = (name: string) => ({ name, expression: name });
  const read = ownInputs?.variables.map(named) ?? reading.parts.variables;
  const given = new Map<string, NamedExpression>();
  for (const { name, expression } of [
    ...read,
    ...upstreamVariablesOf(reading.runsAfter).map(named),
  ]) {
    if (!given.has(name)) given.set(name, { name, expression });
  }
  return [...given.values()];
}

export function givenToJudgeOf({
  reading,
  origin,
  judge,
}: {
  reading: QueryReading;
  origin: EditOrigin | undefined;
  judge: JudgeDraft;
}): GivenToJudge {
  const ownInputs = ownInputsOf({
    origin,
    judge,
    hasQueryVariables: reading.parts.variables.length > 0,
    level: reading.level,
    isBatch: reading.isBatch,
    codeInputs: origin ? codeInputsOf(origin.base) : [],
  });
  const given = givenVariablesOf({ reading, ownInputs });
  const variables = given.map((variable) => variable.name);
  const selection = {
    level: reading.variablesLevel,
    variables: reading.isRead ? variables : undefined,
  };
  return { ownInputs, given, variables, selection };
}

/**
 * The variables a question is checked against. Until a saved query is read it is not known which
 * it gives, so none the question reads is called missing.
 */
export function checkedVariablesOf({
  judge,
  variables,
  isRead,
}: {
  judge: JudgeDraft;
  variables: readonly string[];
  isRead: boolean;
}): readonly string[] {
  if (isRead) return variables;
  return [...new Set([...variables, ...promptVariablesOf(judgePromptText(judge))])];
}
