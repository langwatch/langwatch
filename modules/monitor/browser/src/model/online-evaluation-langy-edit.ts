/**
 * What Langy changed in a statement: the conditions, variables and lines to light, whether the
 * sentence can say them, and how many items match now. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-edit-with-langy.feature
 */
import {
  conditionWords,
  type EditorLevel,
  type QueryParts,
  type QueryVariable,
} from "./online-evaluation-query-words.ts";

/** The parts of the sentence to light: conditions by their text, variables by their name. */
export type LitParts = Readonly<{
  conditions: ReadonlySet<string>;
  variables: ReadonlySet<string>;
}>;

export const NOTHING_LIT: LitParts = { conditions: new Set(), variables: new Set() };

function isKept({ variable, before }: { variable: QueryVariable; before: QueryParts }): boolean {
  return before.variables.some(
    ({ name, expression }) => name === variable.name && expression === variable.expression,
  );
}

/** The parts the new statement has and the member's did not. */
export function litPartsOf({ before, after }: { before: QueryParts; after: QueryParts }): LitParts {
  const had = new Set(before.conditions.map(({ text }) => text));
  return {
    conditions: new Set(after.conditions.map(({ text }) => text).filter((text) => !had.has(text))),
    variables: new Set(
      after.variables
        .filter((variable) => !isKept({ variable, before }))
        .map((variable) => variable.name),
    ),
  };
}

/** Whether the sentence says every lit condition in words, rather than as custom SQL. */
export function saysInWords({ parts, lit }: { parts: QueryParts; lit: LitParts }): boolean {
  return parts.conditions
    .filter(({ text }) => lit.conditions.has(text))
    .every((condition) => conditionWords(condition) !== undefined);
}

/** A line for comparing: a comma after it, or being the first condition, does not change it. */
function comparableLine(line: string): string {
  return line
    .trim()
    .replace(/,$/, "")
    .replace(/^(WHERE|AND)\s+/i, "");
}

/** The 1-based numbers of the lines the member's statement did not have. */
export function litLinesOf({
  before,
  after,
}: {
  /** The member's statement, as written and as sent. */
  before: readonly string[];
  after: string;
}): number[] {
  const had = new Set(before.flatMap((statement) => statement.split("\n")).map(comparableLine));
  return after.split("\n").flatMap((line, index) => {
    const text = comparableLine(line);
    return text === "" || had.has(text) ? [] : [index + 1];
  });
}

/** How many items match a day; "counting" while they are counted. */
export type MatchedItems = Readonly<{ perDay: number; isAtLeast: boolean }> | "counting";

const COUNT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** "120 conversations a day" and "match", or what to say while there is no count. */
export function matchedWordsOf({
  matched,
  level,
}: {
  matched: MatchedItems | undefined;
  level: EditorLevel;
}): Readonly<{ amount?: string; rest: string }> {
  if (matched === undefined) return { rest: "Langy changed the query" };
  if (matched === "counting") return { rest: `Counting ${level}s` };
  const { perDay, isAtLeast } = matched;
  if (perDay === 0) return { amount: `No ${level}s`, rest: "match" };
  if (perDay < 1) return { amount: `Under 1 ${level} a day`, rest: "matches" };
  const count = COUNT.format(perDay);
  const isOne = count === "1";
  const amount = `${isAtLeast ? "At least " : ""}${count} ${level}${isOne ? "" : "s"} a day`;
  return { amount, rest: isOne ? "matches" : "match" };
}
