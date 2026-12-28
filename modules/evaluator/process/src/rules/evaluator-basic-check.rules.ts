/**
 * The rules of the basic check (BASIC_CHECK_CODE in the evaluator contract) that need no regular
 * expression, in TypeScript. A test judges the same texts with both (ADR-287).
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
export type BasicRule = Readonly<{
  field: "input" | "output";
  rule: "contains" | "not_contains" | "matches_regex" | "not_matches_regex";
  value: string;
}>;

type BasicAnswer =
  | Readonly<{
      kind: "answered";
      answer: Readonly<{ passed: boolean; score: number; details?: string }>;
    }>
  | Readonly<{ kind: "left_to_program" }>;

/** More rules than this go to the sandbox. */
const MAX_RULES = 200;
/** What the searches of one check may cost together. A unit took at most 1 ns (ADR-287). */
const MAX_SEARCH_COST = 20_000_000;
/** A short value still costs a walk over the text, as slow as this many characters of value. */
const SHORTEST_SEARCH = 8;
/** Without one of these a pattern is only words, or words with | between them. */
const PATTERN_SYNTAX = /[.^$*+?{}[\]\\()]/;
/** Half of a character: JavaScript finds it inside a whole one, and Python does not. */
const HALF_CHARACTER = /\p{Cs}/u;

const failed = (details: string): BasicAnswer => ({
  kind: "answered",
  answer: { passed: false, score: 0, details },
});

const isPattern = ({ rule }: BasicRule): boolean =>
  rule === "matches_regex" || rule === "not_matches_regex";

/** What the rule looks for: its value, or each of a pattern's words. */
const wordsOf = (rule: BasicRule): string[] =>
  isPattern(rule) ? rule.value.split("|") : [rule.value];

/** Whether looking for the rule's value here finds what Python finds. */
const isPlainText = (rule: BasicRule): boolean =>
  !(isPattern(rule) && PATTERN_SYNTAX.test(rule.value)) && !HALF_CHARACTER.test(rule.value);

/** The most the searches can cost: the text's length times the length of each word. */
const searchCostOf = ({ words, text }: { words: string[]; text: string }): number =>
  words.reduce((cost, word) => cost + text.length * (SHORTEST_SEARCH + word.length), 0);

/** The first rule that fails, in order. One this process cannot judge in its time is left. */
export function basicCheckAnswerOf({
  rules,
  texts,
}: {
  rules: readonly BasicRule[];
  texts: Readonly<Record<BasicRule["field"], string>>;
}): BasicAnswer {
  if (rules.length === 0) return failed("No rules were defined");
  if (rules.length > MAX_RULES) return { kind: "left_to_program" };
  let cost = 0;
  for (const rule of rules) {
    const text = texts[rule.field];
    if (!isPlainText(rule)) return { kind: "left_to_program" };
    const words = wordsOf(rule);
    cost += searchCostOf({ words, text });
    if (cost > MAX_SEARCH_COST) return { kind: "left_to_program" };
    const isFound = words.some((word) => text.includes(word));
    if (isFound !== (rule.rule === "contains" || rule.rule === "matches_regex")) {
      return failed(`Rule ${rule.rule} "${rule.value}" failed for ${rule.field} "${text}"`);
    }
  }
  return { kind: "answered", answer: { passed: true, score: 1 } };
}
