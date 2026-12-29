/**
 * The competitor blocklist (COMPETITOR_BLOCKLIST_CODE in the evaluator contract) in TypeScript, for
 * names and texts both languages compare the same way. A test judges the same texts with both.
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import {
  areComparableNames,
  MAX_SEARCH_COST,
  searchCostPerCharacterOf,
} from "@langwatch/evaluator-contract/exact-checks";

type CompetitorNamesAnswer =
  | Readonly<{
      kind: "answered";
      answer: Readonly<{ passed: boolean; score: number; details?: string }>;
    }>
  | Readonly<{ kind: "left_to_program" }>;

/** Letters only Python reads as the other case of a western one, each with that one. */
const PYTHON_ONLY_CASE: Readonly<Record<string, string>> = {
  "\u0130": "i",
  "\u0131": "i",
  "\u017f": "s",
  "\u1e9e": "\u00df",
  "\u212a": "k",
  "\u212b": "\u00e5",
};
const PYTHON_ONLY_CASE_LETTER = /[\u0130\u0131\u017f\u1e9e\u212a\u212b]/g;
const PATTERN_CHARACTER = /[\\^$.*+?()[\]{}|]/g;

/** What the pattern finds, as the text writes it. The letters swapped are one character each. */
function mentionsIn({ text, pattern }: { text: string; pattern: RegExp }): string[] {
  const compared = text.replace(
    PYTHON_ONLY_CASE_LETTER,
    (letter) => PYTHON_ONLY_CASE[letter] ?? letter,
  );
  return [...compared.matchAll(pattern)].map(({ index, 0: found }) =>
    text.slice(index, index + found.length),
  );
}

/** Each mention of a competitor, in any case and inside a word too, the input's first. */
export function competitorNamesAnswerOf({
  names,
  input,
  output,
}: {
  names: readonly string[];
  input: string;
  output: string;
}): CompetitorNamesAnswer {
  const cost = (input.length + output.length) * searchCostPerCharacterOf(names);
  const isComparable = areComparableNames(names) && cost <= MAX_SEARCH_COST;
  if (!isComparable) return { kind: "left_to_program" };

  const escaped = names.map((name) => name.replace(PATTERN_CHARACTER, String.raw`\$&`));
  const pattern = new RegExp(escaped.join("|"), "gi");
  // The program reads an empty text as one space, which a name of only a space is found in.
  const mentioned = [input || " ", output || " "].flatMap((text) => mentionsIn({ text, pattern }));
  if (mentioned.length === 0) return { kind: "answered", answer: { passed: true, score: 0 } };
  return {
    kind: "answered",
    answer: {
      passed: false,
      score: mentioned.length,
      details: `Competitors mentioned: ${mentioned.join(", ")}`,
    },
  };
}
