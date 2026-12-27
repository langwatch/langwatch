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

/** More than this goes to the sandbox, so one check never holds the process for long. */
const MAX_SEARCH_COST = 20_000_000;
/** A short name still costs a walk over the text, as slow as this many letters of a name. */
const SHORTEST_SEARCH = 8;
/** Characters of all the names together: JavaScript refuses a pattern of some tens of thousands. */
const MAX_NAMES_LENGTH = 10_000;
/** Letters of western European languages; the micro sign has a Greek twin only Python matches. */
const COMPARABLE_NAME = /^[\x20-\x7e -´¶-ÿ]+$/;
/** Letters Python reads as the other case of a western one, and JavaScript does not. */
const PYTHON_ONLY_CASE = /[İıſẞKÅ]/;
const PATTERN_CHARACTER = /[\\^$.*+?()[\]{}|]/g;

/** The most the search can cost: the texts' length times the length of each name. */
const searchCostOf = ({
  names,
  characters,
}: {
  names: readonly string[];
  characters: number;
}): number => names.reduce((cost, name) => cost + characters * (SHORTEST_SEARCH + name.length), 0);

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
    searchCostOf({ names, characters: input.length + output.length }) <= MAX_SEARCH_COST;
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
