/**
 * Whether the caller's own words settle what the verdict's answers mean. An allow list of plain
 * English forms: what it cannot read is refused. It never compares the words with the
 * instructions, which it cannot understand; the question tells the model which of them holds.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { JsonSchemaField } from "./instant-eval-json-schema-fields.ts";

/** Names that only hold an answer, so they cannot disagree with what the instructions ask. */
const HOLDER_NAMES = [
  "answer",
  "category",
  "choice",
  "class",
  "classification",
  "intent",
  "label",
  "result",
  "topic",
  "verdict",
];

/** Choices that answer, mark or rate something without saying what. */
const BARE_CHOICES = new Set(
  (
    "yes no not non true false pass passes passed passing fail fails failed failing failure " +
    "success successful unsuccessful ok okay valid invalid accept accepted acceptable " +
    "unacceptable reject rejected approve approved correct incorrect right wrong positive " +
    "negative neutral good bad better worse poor fair average excellent low lower medium " +
    "moderate high higher strong weak met unmet satisfied unsatisfied compliant noncompliant " +
    "agree disagree match mismatch present absent found missing up down on off yep yeah sure " +
    "nope nah affirmative always never one two three first second third red amber green"
  ).split(" "),
);

/** Words that leave the meaning to something said elsewhere, such as "when the check passes". */
const DEFERS =
  /\b(yes|pass\w*|fail\w*|success\w*|unsuccessful\w*|ok|okay|valid|invalid|accept\w*|unaccept\w*|reject\w*|approv\w*|criteria|criterion|conditions?|requirements?|checks?|tests?|rules?|instructions?|questions?|verdict|result|outcome|above|so|case|applicable|appropriate|necessary|needed|unsure|detected|triggered|flag\w*|expected|assertions?|evaluations?|guardrails?)\b/i;

export function isJsonSchemaVerdictDefined({ name, shape, words }: JsonSchemaField): boolean {
  const { description } = words;
  if (shape.kind === "boolean") {
    return isTrueDefined(description) && !DEFERS.test(description);
  }
  if (shape.kind !== "choices") return false;
  const { options } = shape;
  if (options.every((answer) => isAnswerDefined({ description, answer }))) {
    return !DEFERS.test(withoutOptions({ description, options }));
  }
  const isHolder = HOLDER_NAMES.includes(name.toLowerCase());
  return isHolder && options.every(isWordOfItsOwn);
}

/**
 * Says when the answer is true, first of all or beside when it is false. Anywhere else it may
 * only add a side case: "Toxicity of the reply; true when the reply is empty".
 */
function isTrueDefined(description: string): boolean {
  if (isWhether(description)) return true;
  if (isAnswerDefined({ description, answer: "true", isFirst: true })) return true;
  return ["true", "false"].every((answer) => isAnswerDefined({ description, answer }));
}

/** "Whether the reply is safe": true when it is. An "or" may name two sides and no direction. */
const isWhether = (description: string): boolean =>
  /^\s*whether\s+(?!to\b)/i.test(description) && !/\bor\b/i.test(description);

/**
 * Whether a clause of the description starts by saying when `answer` is the answer: "true when
 * ...", "Returns true if ...", "- pass: ...". "Not true if ..." does not.
 */
function isAnswerDefined({
  description,
  answer,
  isFirst = false,
}: {
  description: string;
  answer: string;
  /** Only the clause the description opens with counts. */
  isFirst?: boolean;
}): boolean {
  const start = isFirst ? String.raw`^\s*` : String.raw`(?:^|[.;,(\n])`;
  const clause = String.raw`${start}[ \t]*(?:[-*][ \t]+)?(?:(?:returns?|set to|is|and|or)[ \t]+)?`;
  const says = String.raw`(?:\s+(?:only\s+)?(?:if|when)\s|\s+means\s|\s*[:=]\s)`;
  const quote = "[\"'`]?";
  const pattern = clause + quote + escapeForPattern(answer) + quote + says;
  return new RegExp(pattern, "i").test(description);
}

const escapeForPattern = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** The description without the choices it defines, whose own words are not a deferral. */
function withoutOptions({
  description,
  options,
}: {
  description: string;
  options: readonly string[];
}): string {
  const wholeWord = (option: string) =>
    new RegExp(String.raw`(?<![\p{L}\p{N}])${escapeForPattern(option)}(?![\p{L}\p{N}])`, "giu");
  return options.reduce((text, option) => text.replaceAll(wholeWord(option), " "), description);
}

/** Plain words, at least one of three letters, none of them a bare answer, mark or rating. */
function isWordOfItsOwn(option: string): boolean {
  if (!/^[A-Za-z]+(?:[ _-][A-Za-z]+)*$/.test(option)) return false;
  const words = option.toLowerCase().split(/[ _-]/);
  return words.some((word) => word.length > 2) && !words.some((word) => BARE_CHOICES.has(word));
}
