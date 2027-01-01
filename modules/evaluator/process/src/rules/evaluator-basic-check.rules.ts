/**
 * The rules of the basic check (BASIC_CHECK_CODE in the evaluator contract) that need no regular
 * expression, in TypeScript. A test judges the same texts with both (ADR-287).
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import {
  type BasicRule,
  basicRuleWordsOf,
  isPlainBasicRule,
  MAX_BASIC_RULES,
  MAX_SEARCH_COST,
  searchCostPerCharacterOf,
} from "@langwatch/evaluator-contract/exact-checks";

type BasicAnswer =
  | Readonly<{
      kind: "answered";
      answer: Readonly<{ passed: boolean; score: number; details?: string }>;
    }>
  | Readonly<{ kind: "left_to_program" }>;

const failed = (details: string): BasicAnswer => ({
  kind: "answered",
  answer: { passed: false, score: 0, details },
});

/** The first rule that fails, in order. One this process cannot judge in its time is left. */
export function basicCheckAnswerOf({
  rules,
  texts,
}: {
  rules: readonly BasicRule[];
  texts: Readonly<Record<BasicRule["field"], string>>;
}): BasicAnswer {
  if (rules.length === 0) return failed("No rules were defined");
  if (rules.length > MAX_BASIC_RULES) return { kind: "left_to_program" };
  let cost = 0;
  for (const rule of rules) {
    const text = texts[rule.field];
    if (!isPlainBasicRule(rule)) return { kind: "left_to_program" };
    const words = basicRuleWordsOf(rule);
    cost += text.length * searchCostPerCharacterOf(words);
    if (cost > MAX_SEARCH_COST) return { kind: "left_to_program" };
    const isFound = words.some((word) => text.includes(word));
    if (isFound !== (rule.rule === "contains" || rule.rule === "matches_regex")) {
      return failed(`Rule ${rule.rule} "${rule.value}" failed for ${rule.field} "${text}"`);
    }
  }
  return { kind: "answered", answer: { passed: true, score: 1 } };
}
