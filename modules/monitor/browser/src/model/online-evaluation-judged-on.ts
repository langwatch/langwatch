/**
 * What How to judge runs on, in the words Langy is asked with: a prompt, code, a
 * check's choices, the kinds of personal data, or the query. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */

import {
  EXACT_CHECK_LABELS,
  EXACT_MATCH_CHOICES,
  type ExactCheckKind,
  type ExactChecks,
  isExactCheck,
  type JudgeDraft,
  judgePromptText,
  PII_ENTITY_CHOICES,
  type PiiJudge,
  TEXT_RULE_FIELDS,
  TEXT_RULE_KINDS,
} from "@langwatch/monitor-contract/draft";
export type JudgedOn = Readonly<{
  /** The line over `text` in the question. */
  heading: string;
  text: string;
  /** What Langy is asked to change. */
  change: string;
}>;

function piiWordsOf(pii: PiiJudge): string {
  const kinds = PII_ENTITY_CHOICES.filter(({ key }) => pii.entities.includes(key));
  const names = kinds.map(({ label }) => label).join(", ") || "none";
  return `Kinds of personal data: ${names}\nLowest confidence: ${pii.minThreshold}`;
}

/** The check in words: what Exact match overlooks, or each rule on a line. */
export function exactWordsOf({
  check,
  checks,
}: {
  check: ExactCheckKind;
  checks: ExactChecks;
}): string {
  if (check === "exact_match") {
    const choices = EXACT_MATCH_CHOICES.map(
      ({ key, label }) => `${label}: ${checks.match[key] ? "yes" : "no"}`,
    );
    return choices.join("\n");
  }
  const labelOf = (choices: readonly { value: string; label: string }[], value: string) =>
    choices.find((choice) => choice.value === value)?.label ?? value;
  return checks.rules
    .map(
      ({ field, rule, value }) =>
        `${labelOf(TEXT_RULE_FIELDS, field)} ${labelOf(TEXT_RULE_KINDS, rule)} "${value}"`,
    )
    .join("\n");
}

/** What the engine picked reads its verdict from; the query for one with no words of its own. */
export function judgedOnOf({
  judge,
  statement,
}: {
  judge: JudgeDraft;
  statement: string;
}): JudgedOn {
  if (judge.engine === "llm_judge" || judge.engine === "decision") {
    return { heading: "The judge's prompt:", text: judgePromptText(judge), change: "the prompt" };
  }
  if (judge.engine === "code") {
    return { heading: "The judge's code:", text: judge.code, change: "the code" };
  }
  if (isExactCheck(judge.engine)) {
    const name = EXACT_CHECK_LABELS[judge.engine];
    return {
      heading: `${name} checks:`,
      text: exactWordsOf({ check: judge.engine, checks: judge.exact }),
      change: `what ${name} checks`,
    };
  }
  if (judge.engine === "pii") {
    return {
      heading: "PII detection looks for:",
      text: piiWordsOf(judge.pii),
      change: "what PII detection looks for",
    };
  }
  return { heading: "The query it reads:", text: statement, change: "the query" };
}
