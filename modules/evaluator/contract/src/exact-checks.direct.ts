/**
 * What LangWatch's own process may answer of an exact check without the code sandbox (ADR-287), and
 * so which checks judge a streamed chunk. The others judge the whole answer (ADR-295).
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import { isExactCheckType } from "./code-evaluator.ts";
import { evaluatorsSchema } from "./evaluators.ts";

export type BasicRule = Readonly<{
  field: "input" | "output";
  rule: "contains" | "not_contains" | "matches_regex" | "not_matches_regex";
  value: string;
}>;

/** More rules than this go to the sandbox. */
export const MAX_BASIC_RULES = 200;
/** What the searches of one check may cost together. A unit took at most 1 ns (ADR-287). */
export const MAX_SEARCH_COST = 20_000_000;
/** A short word still costs a walk over the text, as slow as this many characters of a word. */
const SHORTEST_SEARCH = 8;
/** The longest chunk a check has to have time for. Most chunks hold a few words. */
const LONG_CHUNK_CHARACTERS = 5_000;
/** Without one of these a pattern is only words, or words with | between them. */
const PATTERN_SYNTAX = /[.^$*+?{}[\]\\()]/;
/** Half of a character: JavaScript finds it inside a whole one, and Python does not. */
const HALF_CHARACTER = /\p{Cs}/u;
/** Characters of all the names together: JavaScript refuses a pattern of some tens of thousands. */
const MAX_NAMES_LENGTH = 10_000;
/** Letters of western European languages; the micro sign has a Greek twin only Python matches. */
const COMPARABLE_NAME = /^[\x20-\x7e\xa0-\xb4\xb6-\xff]+$/;

/** The most a search for the words can cost for each character of the text. */
export const searchCostPerCharacterOf = (words: readonly string[]): number =>
  words.reduce((cost, word) => cost + SHORTEST_SEARCH + word.length, 0);

const isPattern = ({ rule }: BasicRule): boolean =>
  rule === "matches_regex" || rule === "not_matches_regex";

/** What the rule looks for: its value, or each of a pattern's words. */
export const basicRuleWordsOf = (rule: BasicRule): string[] =>
  isPattern(rule) ? rule.value.split("|") : [rule.value];

/** Whether looking for the rule's value in our process finds what Python finds. */
export const isPlainBasicRule = (rule: BasicRule): boolean =>
  !(isPattern(rule) && PATTERN_SYNTAX.test(rule.value)) && !HALF_CHARACTER.test(rule.value);

/** Whether our process compares every one of the names with a text as Python does. */
export const areComparableNames = (names: readonly string[]): boolean =>
  names.length > 0 &&
  names.join("|").length <= MAX_NAMES_LENGTH &&
  names.every((name) => COMPARABLE_NAME.test(name));

const fitsLongChunk = (words: readonly string[]): boolean =>
  searchCostPerCharacterOf(words) * LONG_CHUNK_CHARACTERS <= MAX_SEARCH_COST;

/**
 * Whether the check judges each chunk of a streamed answer in our process. Its type and settings
 * decide, before the stream starts. A format, a pattern and a list of contexts need the whole.
 */
export function judgesStreamedChunks({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: unknown;
}): boolean {
  if (!isExactCheckType(evaluatorType)) return false;
  const { shape } = evaluatorsSchema;
  if (evaluatorType === "langevals/exact_match") return true;
  if (evaluatorType === "langevals/basic") {
    const parsed = shape[evaluatorType].shape.settings.safeParse(withoutNulls(settings));
    if (!parsed.success) return false;
    const { rules } = parsed.data;
    return (
      rules.length <= MAX_BASIC_RULES &&
      rules.every(isPlainBasicRule) &&
      fitsLongChunk(rules.flatMap(basicRuleWordsOf))
    );
  }
  if (evaluatorType === "langevals/competitor_blocklist") {
    const parsed = shape[evaluatorType].shape.settings.safeParse(withoutNulls(settings));
    if (!parsed.success) return false;
    const { competitors } = parsed.data;
    // Each name is looked for in the input and in the output, and both can be the chunk.
    return areComparableNames(competitors) && fitsLongChunk([...competitors, ...competitors]);
  }
  return false;
}

/** A setting saved as null was left empty in the form, which reads as its default. */
export function withoutNulls(settings: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(settings ?? {}).filter(([, value]: [string, unknown]) => value !== null),
  );
}
