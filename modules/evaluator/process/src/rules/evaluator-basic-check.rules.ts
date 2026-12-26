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

/** What a search may cost: the length of the text times the length of what is looked for. */
const MAX_SEARCH = 50_000_000;
/** Without one of these a pattern is only words, or words with | between them. */
const PATTERN_SYNTAX = /[.^$*+?{}[\]\\()]/;
/** Half of a character: JavaScript finds it inside a whole one, and Python does not. */
const HALF_CHARACTER = /\p{Cs}/u;

const failed = (details: string): BasicAnswer => ({
  kind: "answered",
  answer: { passed: false, score: 0, details },
});

/** Whether this process can look for the rule's value as Python does, within its time. */
function isSearchedHere({ rule, text }: { rule: BasicRule; text: string }): boolean {
  const { value } = rule;
  const isPattern = rule.rule === "matches_regex" || rule.rule === "not_matches_regex";
  if (isPattern && PATTERN_SYNTAX.test(value)) return false;
  return text.length * value.length <= MAX_SEARCH && !HALF_CHARACTER.test(value);
}

function holds({ rule: { rule, value }, text }: { rule: BasicRule; text: string }): boolean {
  if (rule === "contains") return text.includes(value);
  if (rule === "not_contains") return !text.includes(value);
  const isFound = value.split("|").some((words) => text.includes(words));
  return rule === "matches_regex" ? isFound : !isFound;
}

/** The first rule that fails, in order. One this process cannot search leaves it to the program. */
export function basicCheckAnswerOf({
  rules,
  texts,
}: {
  rules: readonly BasicRule[];
  texts: Readonly<Record<BasicRule["field"], string>>;
}): BasicAnswer {
  if (rules.length === 0) return failed("No rules were defined");
  for (const rule of rules) {
    const text = texts[rule.field];
    if (!isSearchedHere({ rule, text })) return { kind: "left_to_program" };
    if (!holds({ rule, text })) {
      return failed(`Rule ${rule.rule} "${rule.value}" failed for ${rule.field} "${text}"`);
    }
  }
  return { kind: "answered", answer: { passed: true, score: 1 } };
}
