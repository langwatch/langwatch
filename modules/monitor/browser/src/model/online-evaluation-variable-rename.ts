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

/** Python's strings with their prefix, comments, attributes and names, in that order. */
const PYTHON_TOKEN =
  /(?<!\w)([A-Za-z]{0,2})("{3}(?:\\[\s\S]|[^\\])*?"{3}|'{3}(?:\\[\s\S]|[^\\])*?'{3}|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|#[^\n]*|\.\s*[A-Za-z_]\w*|(?<!\w)[A-Za-z_]\w*/g;
/** An f-string's escaped braces, or one of its fields, a format spec's own field included. */
const F_STRING_FIELD = /\{\{|\}\}|\{(?:[^{}]|\{[^{}]*\})*\}/g;

/**
 * The code with the variable's name replaced where it is a name of its own: not in a string or a
 * comment, nor as an attribute. An f-string's fields are code, so they are renamed too.
 */
export function codeWithRename({ code, rename }: { code: string; rename: VariableRename }): string {
  return code.replace(PYTHON_TOKEN, (token: string, prefix?: string, quoted?: string) => {
    if (quoted === undefined) return token === rename.from ? rename.to : token;
    if (!/f/i.test(prefix ?? "")) return token;
    return token.replace(F_STRING_FIELD, (field) =>
      field === "{{" || field === "}}" ? field : codeWithRename({ code: field, rename }),
    );
  });
}
