/** A variable renamed in What to evaluate, carried into the judge that reads it. Pure. */
import { isReservedPromptName, renamedPromptConditionsOf } from "@langwatch/evaluator-contract";

export type VariableRename = Readonly<{ from: string; to: string }>;

/** A variable the query gives the judge, and what it reads. */
export type NamedExpression = Readonly<{ name: string; expression: string }>;

/**
 * The rename between two variable lists: the same names in the same places but one, which changed
 * and still reads what it read. Undefined for an added, removed, reordered or replaced variable,
 * and for one renamed to a word Liquid keeps, which no condition can ask for.
 */
export function detectVariableRename({
  before,
  after,
}: {
  before: readonly NamedExpression[];
  after: readonly NamedExpression[];
}): VariableRename | undefined {
  if (before.length !== after.length) return undefined;
  const changed = before.flatMap((one, index) => (one.name === after[index]?.name ? [] : [index]));
  if (changed.length !== 1) return undefined;
  const [from, to] = [before[changed[0] ?? 0], after[changed[0] ?? 0]];
  if (from === undefined || to === undefined || from.expression !== to.expression) return undefined;
  if (isReservedPromptName(to.name)) return undefined;
  if (before.some((one) => one.name === to.name)) return undefined;
  return { from: from.name, to: to.name };
}

function escaped(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The prompt with `to` in every `{{ from }}`, filters included, and every condition on it. */
export function promptWithRename({
  prompt,
  rename,
}: {
  prompt: string;
  rename: VariableRename;
}): string {
  const from = escaped(rename.from);
  const reference = new RegExp(`(\\{\\{-?\\s*)${from}(?=\\s*(?:\\||-?\\}\\}))`, "g");
  return renamedPromptConditionsOf({
    prompt: prompt.replace(reference, `$1${rename.to}`),
    nameOf: (name) => (name === rename.from ? rename.to : name),
  });
}
