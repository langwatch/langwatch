/**
 * The competitor blocklist (COMPETITOR_BLOCKLIST_CODE in the evaluator contract) in TypeScript, for
 * names and texts both languages compare the same way. A test judges the same texts with both.
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
type CompetitorNamesAnswer =
  | Readonly<{
      kind: "answered";
      answer: Readonly<{ passed: boolean; score: number; details?: string }>;
    }>
  | Readonly<{ kind: "left_to_program" }>;

/** Names times characters: more go to the sandbox, so one check never holds the process long. */
const MAX_SEARCH_COST = 2_000_000;
/** Characters of all the names together: JavaScript refuses a pattern of some tens of thousands. */
const MAX_NAMES_LENGTH = 10_000;
/** Letters of western European languages; the micro sign has a Greek twin only Python matches. */
const COMPARABLE_NAME = /^[\x20-\x7e -´¶-ÿ]+$/;
/** Letters Python reads as the other case of a western one, and JavaScript does not. */
const PYTHON_ONLY_CASE = /[İıſẞKÅ]/;
const PATTERN_CHARACTER = /[\\^$.*+?()[\]{}|]/g;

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
  const isComparable =
    names.length > 0 &&
    names.join("|").length <= MAX_NAMES_LENGTH &&
    names.every((name) => COMPARABLE_NAME.test(name)) &&
    !PYTHON_ONLY_CASE.test(input) &&
    !PYTHON_ONLY_CASE.test(output) &&
    names.length * (input.length + output.length) <= MAX_SEARCH_COST;
  if (!isComparable) return { kind: "left_to_program" };

  const escaped = names.map((name) => name.replace(PATTERN_CHARACTER, String.raw`\$&`));
  const pattern = new RegExp(escaped.join("|"), "gi");
  // The program reads an empty text as one space, which a name of only a space is found in.
  const mentioned = [input || " ", output || " "].flatMap((text) => text.match(pattern) ?? []);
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
