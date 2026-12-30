/**
 * What the RAGAS judges that answer with a list ask: which items to list, and when each passes.
 * The score is computed from the list, so no prompt asks for a number.
 * @see modules/evaluator/specs/ragas-judges.feature
 */

/** The headed fields, then the question. */
function promptOf(parts: readonly (string | false)[]): string {
  return parts.filter(Boolean).join("\n\n");
}

const QUESTION = "# Question\n{{input}}";
const CONTEXTS = "# Contexts\n{{contexts}}";

export function faithfulnessPrompt(): string {
  return promptOf([
    "Check whether the answer below says only what the contexts support.",
    `{% if input %}${QUESTION}\n\n{% endif %}${CONTEXTS}`,
    "# Answer\n{{output}}",
    "Break each sentence of the answer into one or more statements that can be understood on their own, with names in place of pronouns. List every statement as an item. An answer that claims nothing has no items.",
    "An item passes when it can be directly inferred from the contexts. It fails when the contexts do not say it, even if it is true.",
  ]);
}

export function contextRecallPrompt(): string {
  return promptOf([
    "Check whether the contexts below hold what the expected answer says.",
    QUESTION,
    CONTEXTS,
    "# Expected answer\n{{expected_output}}",
    "List each sentence of the expected answer as an item.",
    "An item passes when the sentence can be attributed to the contexts. It fails when it cannot.",
  ]);
}

export function contextPrecisionPrompt(): string {
  return promptOf([
    "Check which of the contexts below helped to arrive at the answer.",
    QUESTION,
    CONTEXTS,
    // Either answer may be missing, so neither is named outside a condition.
    "# Answer\n{% if expected_output %}{{expected_output}}{% else %}{% if output %}{{output}}{% endif %}{% endif %}",
    "Give a verdict on every numbered context, each on its own, as if it were the only one.",
    "A context passes when it was useful in arriving at the answer to the question. It fails when it was not.",
  ]);
}

const ATOMICITY = {
  low: "Keep a sentence as one claim, even when it states more than one fact.",
  high: "Split a sentence into one claim for each fact it states.",
} as const;

const COVERAGE = {
  low: "List the main claims only, and leave out side details.",
  high: "List every claim, down to the smallest detail.",
} as const;

export function factualCorrectnessPromptOf({
  mode,
  atomicity,
  coverage,
}: {
  mode: "f1" | "precision" | "recall";
  atomicity: "low" | "high";
  coverage: "low" | "high";
}): string {
  const isOneWay = mode === "precision";
  return promptOf([
    "Compare the facts of the answer with those of the expected answer.",
    "# Expected answer\n{{expected_output}}",
    "# Answer\n{{output}}",
    `Break the ${isOneWay ? "answer" : "answer, then the expected answer,"} into claims that can be understood on their own, with names in place of pronouns. ${ATOMICITY[atomicity]} ${COVERAGE[coverage]}`,
    "A claim of the answer passes when it can be directly inferred from the expected answer.",
    !isOneWay &&
      "A claim of the expected answer passes when it can be directly inferred from the answer.",
  ]);
}

export function summarizationPrompt(): string {
  return promptOf([
    "Check whether the summary below keeps the key information of its source.",
    "# Source\n{{contexts}}",
    "# Summary\n{{output}}",
    "Find the key phrases of the source: people, organisations, places, dates and times, amounts of money and percentages. When it has none of these, take its main subjects. For each, write a question that the source answers with yes, and list it as an item.",
    "An item passes when the summary holds enough to answer the question with yes. It fails when it does not.",
  ]);
}
