/**
 * The names a code judge's `__call__` takes and uses, and a rename of one of them. Read from the
 * code's tokens, not a full Python parse, so code this cannot follow is left as it is. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */

type Token = Readonly<{
  kind: "string" | "comment" | "name" | "other";
  text: string;
  at: number;
  /** The brackets open around it, innermost last. */
  open: string;
}>;

const NAME = String.raw`[\p{L}_][\p{L}\p{N}_]*`;
const NOT_IN_NAME = String.raw`(?<![\p{L}\p{N}_])`;
const STRING = [
  String.raw`"{3}(?:\\[\s\S]|[^\\])*?"{3}`,
  String.raw`'{3}(?:\\[\s\S]|[^\\])*?'{3}`,
  String.raw`"(?:\\[\s\S]|[^"\\\n])*"`,
  String.raw`'(?:\\[\s\S]|[^'\\\n])*'`,
].join("|");
/** Strings with their prefix, comments, numbers, attributes, names, then any other character. */
const TOKEN = new RegExp(
  [
    `(?<string>${NOT_IN_NAME}[A-Za-z]{0,2}(?:${STRING}))`,
    String.raw`(?<comment>#[^\n]*)`,
    String.raw`\.{3}`,
    String.raw`${NOT_IN_NAME}\d[\p{N}\p{L}_.]*`,
    String.raw`\.\s*${NAME}`,
    `(?<name>${NAME})`,
    String.raw`\S`,
  ].join("|"),
  "gu",
);

const CLOSES: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };

function kindOf(groups: Readonly<Record<string, string | undefined>> = {}): Token["kind"] {
  if (groups.string) return "string";
  if (groups.comment) return "comment";
  return groups.name ? "name" : "other";
}

function tokensOf(code: string): Token[] {
  const tokens: Token[] = [];
  let open = "";
  for (const match of code.matchAll(TOKEN)) {
    const [text] = match;
    const closes = CLOSES[text];
    if (closes !== undefined && open.endsWith(closes)) open = open.slice(0, -1);
    tokens.push({ kind: kindOf(match.groups), text, at: match.index, open });
    if ("([{".includes(text)) open += text;
  }
  return tokens;
}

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

/** Rewrites one expression; undefined when it cannot be followed. */
type Rewrite = (expression: string) => string | undefined;

/**
 * An f-string's text with the expression of each field rewritten, fields nested in a format
 * included; its text and escaped braces stay. Undefined when a field cannot be followed.
 */
function mapFields({ text, rewrite }: { text: string; rewrite: Rewrite }): string | undefined {
  let written = "";
  let at = 0;
  while (at < text.length) {
    if (text.startsWith("{{", at) || text.startsWith("}}", at)) {
      written += text.slice(at, at + 2);
      at += 2;
      continue;
    }
    if (text[at] !== "{") {
      written += text.charAt(at);
      at += 1;
      continue;
    }
    const end = fieldEndOf({ text, start: at });
    if (end === -1) return undefined;
    const field = text.slice(at, end);
    const formatAt = formatStartOf(field);
    const expression = rewrite(field.slice(1, formatAt));
    const format = mapFields({ text: field.slice(formatAt, -1), rewrite });
    if (expression === undefined || format === undefined) return undefined;
    written += `{${expression}${format}}`;
    at = end;
  }
  return written;
}

function isFString(token: Token): boolean {
  return token.kind === "string" && /^[A-Za-z]*f[A-Za-z]*["']/i.test(token.text);
}

/** `name=` inside a call, which names the parameter of the function called. */
function isKeywordArgument({ tokens, index }: { tokens: readonly Token[]; index: number }) {
  const [next, afterNext] = [tokens[index + 1], tokens[index + 2]];
  const isEquals = afterNext?.text === "=" && afterNext.at === (next?.at ?? 0) + 1;
  return tokens[index]?.open.endsWith("(") === true && next?.text === "=" && !isEquals;
}

/** Every name the code uses, the fields of its f-strings included, keyword arguments left out. */
function namesIn(code: string): Set<string> {
  const names = new Set<string>();
  const tokens = tokensOf(code).filter((token) => token.kind !== "comment");
  for (const [index, token] of tokens.entries()) {
    if (token.kind === "name" && !isKeywordArgument({ tokens, index })) names.add(token.text);
    if (!isFString(token)) continue;
    mapFields({
      text: token.text,
      rewrite: (expression) => {
        for (const name of namesIn(expression)) names.add(name);
        return expression;
      },
    });
  }
  return names;
}

type Parameter = Readonly<{
  name: string;
  at: number;
  isKeywordRest: boolean;
  /** Whether a call may leave it out: it has a default, or it is `*args` or `**kwargs`. */
  isOptional: boolean;
}>;

type Entry = Readonly<{
  parameters: readonly Parameter[];
  /** Where the parameters end and what follows them, down to the last line of the body. */
  bodyAt: number;
  bodyEnd: number;
}>;

/** Whether a call may leave out the parameter named at `index`: a star before it, or a default. */
function isLeftOut({ tokens, index }: { tokens: readonly Token[]; index: number }): boolean {
  if (tokens[index - 1]?.text === "*") return true;
  const { open } = tokens[index] ?? { open: "" };
  const isEnd = (token: Token) => token.open === open && /^[=,]$/.test(token.text);
  const next = tokens
    .slice(index + 1)
    .find((token) => token.open.length < open.length || isEnd(token));
  return next?.text === "=";
}

/**
 * The parameters between the parentheses opened at `openIndex`, and the token closing them. Only
 * the first name after a comma is one: the rest is its type and its default.
 */
function parametersFrom({ tokens, openIndex }: { tokens: readonly Token[]; openIndex: number }) {
  const outside = tokens[openIndex]?.open ?? "";
  const parameters: Parameter[] = [];
  let isDeclaring = true;
  let isInLambda = false;
  for (const [offset, token] of tokens.slice(openIndex + 1).entries()) {
    if (token.text === ")" && token.open === outside) return { parameters, close: token };
    if (token.open !== `${outside}(`) continue;
    if (token.text === "lambda") isInLambda = true;
    else if (token.text === ":") isInLambda = false;
    else if (token.text === ",") isDeclaring = !isInLambda;
    else if (token.kind === "name" && isDeclaring) {
      const [first, second] = tokens.slice(openIndex + offset - 1, openIndex + offset + 1);
      const isKeywordRest = first?.text === "*" && second?.text === "*";
      const isOptional = isLeftOut({ tokens, index: openIndex + offset + 1 });
      parameters.push({ name: token.text, at: token.at, isKeywordRest, isOptional });
      isDeclaring = false;
    }
  }
  return undefined;
}

/** The indentation of the line `at` is on, and whether `at` is the first thing on it. */
function lineOf({ code, at }: { code: string; at: number }) {
  const start = code.lastIndexOf("\n", at - 1) + 1;
  const before = code.slice(start, at);
  const indent = /^\s*/.exec(code.slice(start))?.[0].length ?? 0;
  const isFirst = before.trim() === "" && !code.slice(0, Math.max(0, start - 1)).endsWith("\\");
  return { start, indent, isFirst };
}

/** Where the first top-level class with a `__call__` of its own names it; -1 without one. */
function entryIndexOf({ code, tokens }: { code: string; tokens: readonly Token[] }): number {
  let bodyIndent: number | undefined;
  let isInClass = false;
  for (const [index, token] of tokens.entries()) {
    const line = lineOf({ code, at: token.at });
    if (token.open === "" && line.isFirst && line.indent === 0) {
      isInClass = token.text === "class";
      bodyIndent = undefined;
    } else if (isInClass && token.open === "" && line.isFirst) {
      bodyIndent ??= line.indent;
    }
    const isCall = token.text === "__call__" && tokens[index - 1]?.text === "def";
    if (isInClass && isCall && line.indent === bodyIndent) return index;
  }
  return -1;
}

/**
 * The `__call__` the runner calls: that of the first top-level class with one of its own, or the
 * first in the code when no class is laid out that way.
 */
function parseEntry(code: string): Entry | undefined {
  const tokens = tokensOf(code).filter((token) => token.kind !== "comment");
  const own = entryIndexOf({ code, tokens });
  const isCall = (token: Token, at: number) =>
    token.text === "__call__" && tokens[at - 1]?.text === "def";
  const index = own === -1 ? tokens.findIndex(isCall) : own;
  const opening = tokens[index + 1];
  if (index === -1 || opening?.text !== "(") return undefined;
  const signature = parametersFrom({ tokens, openIndex: index + 1 });
  if (signature === undefined) return undefined;
  const { indent } = lineOf({ code, at: tokens[index]?.at ?? 0 });
  const after = tokens.find((token) => {
    if (token.at <= signature.close.at || token.open !== opening.open) return false;
    const line = lineOf({ code, at: token.at });
    return line.isFirst && line.indent <= indent;
  });
  return {
    parameters: signature.parameters,
    bodyAt: signature.close.at,
    bodyEnd: after === undefined ? code.length : lineOf({ code, at: after.at }).start,
  };
}

/** Names that read variables by their text, or open a scope this does not follow. */
const UNFOLLOWED = new Set(["class", "dir", "eval", "exec", "globals", "locals", "vars"]);

/** Whether a nested function or lambda takes a parameter of this name, or reads it as a default. */
function isTakenInside({ tokens, name }: { tokens: readonly Token[]; name: string }): boolean {
  return tokens.some((token, index) => {
    if (token.text !== "lambda" && token.text !== "def") return false;
    const rest = tokens.slice(index + 1);
    const isEnd = (one: Token) => one.text === ":" && one.open === token.open;
    return rest.slice(0, rest.findIndex(isEnd)).some((one) => one.text === name);
  });
}

/** Whether an import on one line names it. */
function isImported({ code, name }: { code: string; name: string }): boolean {
  return code
    .split("\n")
    .some((line) => /^\s*(?:from|import)\b/.test(line) && namesIn(line).has(name));
}

type CodeRename = Readonly<{ from: string; to: string }>;

/** Whether every use of the name can be told from the tokens alone. */
function isFollowed({ code, name }: { code: string; name: string }): boolean {
  const tokens = tokensOf(code).filter((token) => token.kind !== "comment");
  const isPlain = tokens.every(({ kind, text }) => {
    if (kind === "name") return !UNFOLLOWED.has(text);
    return text !== '"' && text !== "'";
  });
  if (!isPlain || isTakenInside({ tokens, name })) return false;
  return !isImported({ code, name });
}

/** The body's own uses of the variable renamed; undefined when one cannot be renamed safely. */
function buildRenamedBody({
  code,
  rename,
}: {
  code: string;
  rename: CodeRename;
}): string | undefined {
  if (!isFollowed({ code, name: rename.from })) return undefined;
  const tokens = tokensOf(code).filter((token) => token.kind !== "comment");
  const rewrite: Rewrite = (expression) => {
    // `{name=}` prints the name itself, so renaming it would change the text.
    const isPrinted = expression.trimEnd().endsWith("=");
    if (isPrinted && namesIn(expression).has(rename.from)) return undefined;
    return buildRenamedBody({ code: expression, rename });
  };
  let written = "";
  let at = 0;
  for (const [index, token] of tokens.entries()) {
    const isUse = token.kind === "name" && token.text === rename.from;
    const own = isUse && !isKeywordArgument({ tokens, index }) ? rename.to : token.text;
    const text = isFString(token) ? mapFields({ text: token.text, rewrite }) : own;
    if (text === undefined) return undefined;
    written += code.slice(at, token.at) + text;
    at = token.at + token.text.length;
  }
  return written + code.slice(at);
}

/**
 * The code with one of its `__call__`'s variables renamed, in the parameters and the body. Code
 * that already uses the new name, or that this cannot follow, comes back as it is.
 */
export function codeWithRename({ code, rename }: { code: string; rename: CodeRename }): string {
  const entry = parseEntry(code);
  const parameter = entry?.parameters.find(({ name }) => name === rename.from);
  if (entry === undefined || parameter === undefined) return code;
  const own = code.slice(entry.parameters[0]?.at, entry.bodyEnd);
  const isTaken = isTakenInside({ tokens: tokensOf(own), name: rename.to });
  if (isTaken || namesIn(own).has(rename.to)) return code;
  const body = buildRenamedBody({ code: code.slice(entry.bodyAt, entry.bodyEnd), rename });
  if (body === undefined) return code;
  const taken = parameter.at + rename.from.length;
  return [
    code.slice(0, parameter.at),
    rename.to,
    code.slice(taken, entry.bodyAt),
    body,
    code.slice(entry.bodyEnd),
  ].join("");
}

/** What follows a name that is assigned: more names or a type, then `=` with its operator. */
const ASSIGNED = /^\s*(?:,[^=\n()]*|:[^=\n]*)?(?:[-+*/%&|^@]|\*\*|\/\/|<<|>>)?=(?!=)/;
/** What precedes a name a loop, an import, a definition or a `with` gives a value to. */
const BOUND_AFTER = /(?:\bfor\s(?:(?!\bin\b).)*|\bimport\s.*|\b(?:as|def|class)\s+)$/;

/** Whether the code gives the name a value of its own, or calls it: a text is never called. */
function isNamedOtherwise({ code, name }: { code: string; name: string }): boolean {
  return tokensOf(code).some((token) => {
    if (token.kind !== "name" || token.text !== name) return false;
    const after = code.slice(token.at + name.length);
    const before = code.slice(lineOf({ code, at: token.at }).start, token.at);
    if (token.open === "" && ASSIGNED.test(after)) return true;
    return /^\s*(?::=|\()/.test(after) || BOUND_AFTER.test(before);
  });
}

/** The variables `__call__` does not take whose names its body already uses for something else. */
export function namesInUseOf({
  code,
  variables,
}: {
  code: string;
  variables: readonly string[];
}): string[] {
  const entry = parseEntry(code);
  if (entry === undefined || entry.parameters.some((one) => one.isKeywordRest)) return [];
  const taken = new Set(entry.parameters.map(({ name }) => name));
  const used = namesIn(code.slice(entry.bodyAt, entry.bodyEnd));
  return variables.filter(
    (name) => !taken.has(name) && used.has(name) && isNamedOtherwise({ code, name }),
  );
}

/** The variables the code's `__call__` takes, in order; empty for code this cannot follow. */
export function codeParametersOf(code: string): string[] {
  const parameters = parseEntry(code)?.parameters ?? [];
  return parameters
    .filter(({ name, isKeywordRest }) => name !== "self" && !isKeywordRest)
    .map(({ name }) => name);
}

/** The variables a call of the code has to pass: those `__call__` takes with no default. */
export function requiredCodeParametersOf(code: string): string[] {
  const parameters = parseEntry(code)?.parameters ?? [];
  return parameters
    .filter(({ name, isOptional }) => name !== "self" && !isOptional)
    .map(({ name }) => name);
}

/** Whether the code's `__call__` and what it takes can be read. */
export function isCallFollowed(code: string): boolean {
  return parseEntry(code) !== undefined;
}

/** Whether the code's `__call__` takes any variable by name, through `**kwargs`. */
export function takesAnyVariable(code: string): boolean {
  return parseEntry(code)?.parameters.some(({ isKeywordRest }) => isKeywordRest) === true;
}

const PYTHON_RESERVED: ReadonlySet<string> = new Set(
  (
    "self False None True and as assert async await break class continue def del elif else except " +
    "finally for from global if import in is lambda nonlocal not or pass raise return try while " +
    "with yield"
  ).split(" "),
);

/** Whether Python keeps the name for itself, so no parameter can have it. */
export function isReservedInPython(name: string): boolean {
  return PYTHON_RESERVED.has(name);
}
