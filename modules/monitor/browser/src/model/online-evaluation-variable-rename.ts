/** A variable renamed in What to evaluate, carried into the judge that reads it. Pure. */

export type VariableRename = Readonly<{ from: string; to: string }>;

/**
 * The rename between two variable lists: the same names in the same places but one, which
 * changed. Undefined for an added, removed or reordered variable, or more than one change.
 */
export function variableRenameOf({
  before,
  after,
}: {
  before: readonly string[];
  after: readonly string[];
}): VariableRename | undefined {
  if (before.length !== after.length) return undefined;
  const changed = before.flatMap((name, index) => (name === after[index] ? [] : [index]));
  if (changed.length !== 1) return undefined;
  const index = changed[0] ?? 0;
  const from = before[index];
  const to = after[index];
  if (from === undefined || to === undefined || before.includes(to)) return undefined;
  return { from, to };
}

function escaped(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The prompt with every `{{ from }}`, filters included, reading `to` instead. */
export function promptWithRename({ prompt, rename }: { prompt: string; rename: VariableRename }) {
  const reference = new RegExp(
    `(\\{\\{-?\\s*)${escaped(rename.from)}(?=\\s*(?:\\||-?\\}\\}))`,
    "g",
  );
  return prompt.replace(reference, `$1${rename.to}`);
}

/** The code with the variable's name replaced wherever it stands alone, outside quotes. */
export function codeWithRename({ code, rename }: { code: string; rename: VariableRename }) {
  const name = new RegExp(`(?<![\\w.'"])${escaped(rename.from)}(?![\\w'"])`, "g");
  return code.replace(name, rename.to);
}
