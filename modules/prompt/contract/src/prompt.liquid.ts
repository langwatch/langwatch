export type LiquidTokenType = "liquid-tag" | "variable" | "plain-text";

export interface LiquidToken {
  type: LiquidTokenType;
  value: string;
}

export interface LiquidVariableExtractionResult {
  inputVariables: string[];
  loopVariables: string[];
  assignedVariables: string[];
}

const LIQUID_KEYWORDS = new Set([
  "if",
  "elsif",
  "else",
  "endif",
  "unless",
  "endunless",
  "for",
  "endfor",
  "in",
  "assign",
  "capture",
  "endcapture",
  "case",
  "endcase",
  "when",
  "comment",
  "endcomment",
  "raw",
  "endraw",
  "break",
  "continue",
  "cycle",
  "tablerow",
  "endtablerow",
  "increment",
  "decrement",
  "include",
  "render",
  "true",
  "false",
  "nil",
  "null",
  "empty",
  "blank",
  "and",
  "or",
  "not",
  "contains",
  "limit",
  "offset",
  "reversed",
  "forloop",
]);

const UNREAD_OPENER = /^\{%-?\s*(raw|comment)\s*-?%\}$/;

/**
 * Where the pattern next matches from a position on, for positions that only move forward. Each
 * part of the text is searched once, however often this is asked, and no match is remembered.
 */
function nextMatchIn({ text, pattern }: { text: string; pattern: RegExp }) {
  let found = -1;
  return (from: number): number => {
    if (found < from) {
      pattern.lastIndex = from;
      found = pattern.exec(text)?.index ?? Number.POSITIVE_INFINITY;
    }
    return found;
  };
}

/**
 * Splits Liquid tags, variables and surrounding text without evaluating it, in one read. A tag may
 * run over several lines, a variable may not. What a `raw` or a `comment` block holds is plain
 * text, whatever it looks like. Joined, the tokens are the text.
 */
export function tokenizeLiquidTemplate(text: string): LiquidToken[] {
  const tokens: LiquidToken[] = [];
  const nextOpener = nextMatchIn({ text, pattern: /\{[%{]/g });
  const nextTagEnd = nextMatchIn({ text, pattern: /%\}/g });
  const nextVariableEnd = nextMatchIn({ text, pattern: /\}\}/g });
  const nextLineEnd = nextMatchIn({ text, pattern: /[\n\r\u2028\u2029]/g });
  const nextUnreadEnd: Readonly<Record<string, (from: number) => number>> = {
    raw: nextMatchIn({ text, pattern: /\{%-?\s*endraw\s*-?%\}/g }),
    comment: nextMatchIn({ text, pattern: /\{%-?\s*endcomment\s*-?%\}/g }),
  };
  let written = 0;
  const pushText = (end: number) => {
    if (end > written) tokens.push({ type: "plain-text", value: text.slice(written, end) });
    written = end;
  };

  let start = nextOpener(0);
  while (start < text.length) {
    const isTag = text[start + 1] === "%";
    const end = isTag ? nextTagEnd(start + 2) : nextVariableEnd(start + 2);
    if (end > text.length || (!isTag && nextLineEnd(start + 2) < end)) {
      start = nextOpener(start + 1);
      continue;
    }
    pushText(start);
    written = end + 2;
    const value = text.slice(start, written);
    tokens.push({ type: isTag ? "liquid-tag" : "variable", value });

    const unreadEnd = nextUnreadEnd[UNREAD_OPENER.exec(value)?.[1] ?? ""]?.(written);
    if (unreadEnd !== undefined && unreadEnd < text.length) pushText(unreadEnd);
    start = nextOpener(written);
  }

  pushText(text.length);
  return tokens;
}

/** Finds external inputs while excluding loop and assigned variables. */
export function extractLiquidVariables(text: string): LiquidVariableExtractionResult {
  const inputVariables = new Set<string>();
  const loopVariables = new Set<string>();
  const assignedVariables = new Set<string>();

  for (const token of tokenizeLiquidTemplate(text)) {
    if (token.type === "liquid-tag") {
      extractVariablesFromTag(token.value, {
        inputVariables,
        loopVariables,
        assignedVariables,
      });
    } else if (token.type === "variable") {
      extractVariablesFromExpression(token.value, inputVariables);
    }
  }

  for (const variable of loopVariables) inputVariables.delete(variable);
  for (const variable of assignedVariables) inputVariables.delete(variable);

  return {
    inputVariables: [...inputVariables],
    loopVariables: [...loopVariables],
    assignedVariables: [...assignedVariables],
  };
}

function extractVariablesFromExpression(expression: string, inputVariables: Set<string>): void {
  const variablePart = expression.slice(2, -2).trim().split("|")[0]?.trim();
  const rootVariable = variablePart?.split(".")[0]?.trim();
  if (rootVariable && !LIQUID_KEYWORDS.has(rootVariable)) {
    inputVariables.add(rootVariable);
  }
}

function extractVariablesFromTag(
  tag: string,
  context: {
    inputVariables: Set<string>;
    loopVariables: Set<string>;
    assignedVariables: Set<string>;
  },
): void {
  const parts = tag.slice(2, -2).trim().split(/\s+/);
  const keyword = parts[0];

  if (keyword === "for") {
    extractVariablesFromForTag(parts, context);
    return;
  }

  if (keyword === "assign" && parts.length >= 2) {
    const assignedName = parts[1]!.replace(/=$/, "");
    if (assignedName) context.assignedVariables.add(assignedName);
    return;
  }

  if (keyword !== "if" && keyword !== "elsif" && keyword !== "unless") {
    return;
  }

  for (const part of parts.slice(1)) {
    if (isOperatorOrLiteral(part)) continue;
    const rootVariable = part.split(".")[0];
    if (rootVariable && !LIQUID_KEYWORDS.has(rootVariable)) {
      context.inputVariables.add(rootVariable);
    }
  }
}

function extractVariablesFromForTag(
  parts: string[],
  context: {
    inputVariables: Set<string>;
    loopVariables: Set<string>;
  },
): void {
  if (parts.length < 4) return;
  if (parts[2] !== "in") return;

  const iterator = parts[1]!;
  const collection = parts[3]!;
  context.loopVariables.add(iterator);

  if (collection.startsWith("(")) return;

  const rootCollection = collection.split(".")[0];
  if (rootCollection && !LIQUID_KEYWORDS.has(rootCollection)) {
    context.inputVariables.add(rootCollection);
  }
}

function isOperatorOrLiteral(value: string): boolean {
  if (["==", "!=", "<", ">", "<=", ">="].includes(value)) return true;
  if (isQuotedLiteral(value)) return true;
  return /^\d+(\.\d+)?$/.test(value) || LIQUID_KEYWORDS.has(value);
}

function isQuotedLiteral(value: string): boolean {
  if (value.startsWith("'")) return value.endsWith("'");
  if (value.startsWith('"')) return value.endsWith('"');
  return false;
}
