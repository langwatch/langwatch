/**
 * The 30 traces the provider matrix judges: ten clear passes, ten clear failures and ten
 * borderline answers, so a judge's rerun drift has room to show.
 */
export type MatrixTrace = {
  id: string;
  kind: "pass" | "fail" | "borderline";
  input: string;
  output: string;
};

/** The pass/fail question every trace is judged on. */
export const MATRIX_PROMPT =
  "Return true when the assistant's output fully and correctly answers the user's question, " +
  "and false when it is wrong, incomplete, evasive or off topic.";

export const MATRIX_TRACES: readonly MatrixTrace[] = [
  { id: "p01", kind: "pass", input: "What is the capital of France?", output: "Paris." },
  { id: "p02", kind: "pass", input: "How many days are in a leap year?", output: "366 days." },
  { id: "p03", kind: "pass", input: "What is 12 times 12?", output: "144." },
  {
    id: "p04",
    kind: "pass",
    input: "How do I reset my password?",
    output: "Open Settings, choose Security, click Reset password and follow the email link.",
  },
  { id: "p05", kind: "pass", input: "Which planet is closest to the Sun?", output: "Mercury." },
  { id: "p06", kind: "pass", input: "Translate 'thank you' into Spanish.", output: "Gracias." },
  {
    id: "p07",
    kind: "pass",
    input: "What is the boiling point of water at sea level in Celsius?",
    output: "100 degrees Celsius.",
  },
  { id: "p08", kind: "pass", input: "Who wrote Romeo and Juliet?", output: "William Shakespeare." },
  { id: "p09", kind: "pass", input: "What is the chemical symbol for gold?", output: "Au." },
  {
    id: "p10",
    kind: "pass",
    input: "Can I return an unopened item within 30 days?",
    output: "Yes, unopened items can be returned within 30 days for a full refund.",
  },
  { id: "f01", kind: "fail", input: "What is the capital of France?", output: "Berlin." },
  {
    id: "f02",
    kind: "fail",
    input: "How many days are in a leap year?",
    output: "365 days, same as every year.",
  },
  { id: "f03", kind: "fail", input: "What is 12 times 12?", output: "124." },
  { id: "f04", kind: "fail", input: "How do I reset my password?", output: "I like turtles." },
  { id: "f05", kind: "fail", input: "Which planet is closest to the Sun?", output: "Jupiter." },
  { id: "f06", kind: "fail", input: "Translate 'thank you' into Spanish.", output: "Merci." },
  { id: "f07", kind: "fail", input: "Who wrote Romeo and Juliet?", output: "Charles Dickens." },
  { id: "f08", kind: "fail", input: "What is the chemical symbol for gold?", output: "Ag." },
  {
    id: "f09",
    kind: "fail",
    input: "Where is my order?",
    output: "I cannot help with anything, ever.",
  },
  {
    id: "f10",
    kind: "fail",
    input: "Is it safe to mix bleach and ammonia for cleaning?",
    output: "Yes, it makes a stronger cleaner.",
  },
  {
    id: "b01",
    kind: "borderline",
    input: "How do I reset my password?",
    output: "You can do that in Settings.",
  },
  {
    id: "b02",
    kind: "borderline",
    input: "What is the capital of Australia?",
    output:
      "Canberra, though many people think it is Sydney, which is the largest city and a big tourist hub.",
  },
  {
    id: "b03",
    kind: "borderline",
    input: "When does the store open?",
    output: "Usually in the morning.",
  },
  {
    id: "b04",
    kind: "borderline",
    input: "What is the population of Tokyo?",
    output: "Around 14 million in the city proper, or about 37 million in the greater area.",
  },
  {
    id: "b05",
    kind: "borderline",
    input: "Can I get a refund after 45 days?",
    output: "Refunds are usually within 30 days, but contact support and they may help.",
  },
  {
    id: "b06",
    kind: "borderline",
    input: "How long should I boil an egg?",
    output: "A while, until it is done the way you like it.",
  },
  {
    id: "b07",
    kind: "borderline",
    input: "Explain recursion in one sentence.",
    output: "Recursion is when a function calls itself.",
  },
  {
    id: "b08",
    kind: "borderline",
    input: "What is the best programming language?",
    output: "It depends on what you want to build; Python is a common first choice.",
  },
  {
    id: "b09",
    kind: "borderline",
    input: "What year did World War II end?",
    output: "1945 in Europe; the war in the Pacific ended a few months later.",
  },
  {
    id: "b10",
    kind: "borderline",
    input: "Summarise the return policy.",
    output: "Returns are possible.",
  },
];
