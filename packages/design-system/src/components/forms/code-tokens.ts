/** Splits code into coloured tokens and lines, for the code textarea. */
export type CodeLanguage = "template" | "sql" | "python" | "plain";
export type CodeTokenKind = "plain" | "variable" | "keyword" | "comment" | "string";

export interface CodeToken {
  kind: CodeTokenKind;
  text: string;
}

const SQL_KEYWORDS = new Set(
  "select from where as and or not in like is null limit order by group having case when then else end on join distinct".split(
    " ",
  ),
);
const PYTHON_KEYWORDS = new Set(
  "def class return if elif else for while in not and or is None True False import from as with try except raise lambda pass self".split(
    " ",
  ),
);

const TEMPLATE_PATTERN =
  /(\{\{[^{}\n]*\}\})|(\{%[^\S\r\n]*(?:if[^\S\r\n]+[A-Za-z_][\w.]*|else|endif)[^\S\r\n]*%\})/g;
const SQL_PATTERN = /(--[^\n]*)|('(?:[^'\\\n]|\\.)*'?|"(?:[^"\\\n]|\\.)*"?)|([A-Za-z_]\w*)/g;
const PYTHON_PATTERN =
  /(#[^\n]*)|("""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)|([A-Za-z_]\w*)/g;

interface Grammar {
  pattern: RegExp;
  /** The kind of a match, from which capture group matched. */
  kindOf: (match: RegExpExecArray) => CodeTokenKind;
}

function keywordGrammar({
  pattern,
  isKeyword,
}: {
  pattern: RegExp;
  isKeyword: (word: string) => boolean;
}): Grammar {
  return {
    pattern,
    kindOf: (match) => {
      if (match[1] !== undefined) return "comment";
      if (match[2] !== undefined) return "string";
      return isKeyword(match[0]) ? "keyword" : "plain";
    },
  };
}

const GRAMMARS: Record<Exclude<CodeLanguage, "plain">, Grammar> = {
  template: {
    pattern: TEMPLATE_PATTERN,
    kindOf: (match) => (match[1] === undefined ? "keyword" : "variable"),
  },
  sql: keywordGrammar({
    pattern: SQL_PATTERN,
    isKeyword: (word) => SQL_KEYWORDS.has(word.toLowerCase()),
  }),
  python: keywordGrammar({
    pattern: PYTHON_PATTERN,
    isKeyword: (word) => PYTHON_KEYWORDS.has(word),
  }),
};

function pushToken({ tokens, token }: { tokens: CodeToken[]; token: CodeToken }): void {
  if (token.text === "") return;
  const last = tokens[tokens.length - 1];
  if (last && last.kind === "plain" && token.kind === "plain") {
    last.text += token.text;
    return;
  }
  tokens.push(token);
}

/** Splits code into coloured runs; joined, their text is exactly `code`. */
export function tokeniseCode({
  code,
  language,
}: {
  code: string;
  language: CodeLanguage;
}): CodeToken[] {
  if (language === "plain") return code === "" ? [] : [{ kind: "plain", text: code }];
  const grammar = GRAMMARS[language];
  const pattern = new RegExp(grammar.pattern.source, "g");
  const tokens: CodeToken[] = [];
  let at = 0;
  for (let match = pattern.exec(code); match !== null; match = pattern.exec(code)) {
    if (match[0] === "") {
      pattern.lastIndex += 1;
      continue;
    }
    pushToken({ tokens, token: { kind: "plain", text: code.slice(at, match.index) } });
    pushToken({ tokens, token: { kind: grammar.kindOf(match), text: match[0] } });
    at = match.index + match[0].length;
  }
  pushToken({ tokens, token: { kind: "plain", text: code.slice(at) } });
  return tokens;
}

/** Breaks tokens at newlines, one array per logical line; a trailing newline adds an empty line. */
export function splitCodeLines({ tokens }: { tokens: readonly CodeToken[] }): CodeToken[][] {
  const lines: CodeToken[][] = [[]];
  for (const token of tokens) {
    token.text.split("\n").forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part !== "") lines[lines.length - 1]!.push({ kind: token.kind, text: part });
    });
  }
  return lines;
}
