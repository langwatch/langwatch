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
/** A quoted string inside a field, whose braces close nothing. */
const FIELD_STRING = /(["'])(?:\\.|(?!\1)[^\\])*\1/y;

/** Where the field opened at `start` closes, after its last brace; -1 when it never does. */
function fieldEndOf({ text, start }: { text: string; start: number }): number {
  let depth = 0;
  for (let at = start; at < text.length; at += 1) {
    FIELD_STRING.lastIndex = at;
    const quoted = FIELD_STRING.exec(text)?.[0];
    if (quoted) at += quoted.length - 1;
    else if (text[at] === "{") depth += 1;
    else if (text[at] === "}") depth -= 1;
    if (depth === 0) return at + 1;
  }
  return -1;
}

/** Where a field's conversion or format starts, outside brackets; its last brace without one. */
function formatStartOf(field: string): number {
  let depth = 0;
  for (let at = 1; at < field.length - 1; at += 1) {
    FIELD_STRING.lastIndex = at;
    const quoted = FIELD_STRING.exec(field)?.[0];
    const char = field.charAt(at);
    if (quoted) at += quoted.length - 1;
    else if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) depth -= 1;
    else if (depth === 0 && (char === ":" || (char === "!" && field[at + 1] !== "="))) return at;
  }
  return field.length - 1;
}

/** An f-string with each replacement field rewritten; its text and escaped braces stay. */
function withFields({ text, rewrite }: { text: string; rewrite: (field: string) => string }) {
  let written = "";
  let at = 0;
  while (at < text.length) {
    const isEscape = text.startsWith("{{", at) || text.startsWith("}}", at);
    const end = !isEscape && text[at] === "{" ? fieldEndOf({ text, start: at }) : -1;
    const next = isEscape ? at + 2 : Math.max(end, at + 1);
    const part = text.slice(at, next);
    written += end === -1 ? part : rewrite(part);
    at = next;
  }
  return written;
}

/**
 * The code with the variable's name replaced where it is a name of its own: not in a string or a
 * comment, nor as an attribute. An f-string's fields are code, so they are renamed too.
 */
export function codeWithRename({ code, rename }: { code: string; rename: VariableRename }): string {
  return code.replace(PYTHON_TOKEN, (token: string, prefix?: string, quoted?: string) => {
    if (quoted === undefined) return token === rename.from ? rename.to : token;
    if (!/f/i.test(prefix ?? "")) return token;
    // The format after a field's ":" is literal text, but for the fields nested in it.
    const rewrite = (field: string): string => {
      const at = formatStartOf(field);
      const format = withFields({ text: field.slice(at, -1), rewrite });
      return `${codeWithRename({ code: field.slice(0, at), rename })}${format}}`;
    };
    return withFields({ text: token, rewrite });
  });
}
